// Cross-module tests: the rules that no single module owns.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase } from './db.ts';
import { uuidv7 } from './ids.ts';
import { keyBetween } from './order.ts';
import { isDataError } from './errors.ts';
import { createCommands, mergeChanges, runDailyJobs } from './commands.ts';
import type { Ctx } from './context.ts';
import type { BlockInput } from './types.ts';

const TEST_ROOT = join(tmpdir(), 'notesapp-tests');

function setup(dataDir: string | null = null, file = ':memory:') {
  let t = new Date('2026-11-29T08:00:00.000Z').getTime();
  const ctx: Ctx = { db: openDatabase(file), now: () => new Date(t), dataDir };
  const cmd = createCommands(ctx);
  return { ctx, cmd, tick: (ms = 1000) => { t += ms; }, days: (n: number) => { t += n * 86_400_000; } };
}

let last: string | null = null;
function para(text: string, extra: Partial<BlockInput> = {}): BlockInput {
  last = keyBetween(last, null);
  return { id: uuidv7(), parentBlockId: null, type: 'paragraph', props: {}, content: [{ type: 'text', text }], position: last, ...extra };
}

const code = (fn: () => unknown): string | null => {
  try { fn(); return null; } catch (e) { return isDataError(e) ? e.code : 'other: ' + (e as Error).message; }
};

test('slice: create a page, type, reopen, find it by search', () => {
  const { cmd } = setup();
  const { page } = cmd['page.create']({ parentId: null, title: 'Fuel reconciliation' });
  const b1 = para('Compare pump readings with invoices');
  const b2 = para('Check the café receipts', { type: 'to_do', props: { checked: false } });
  const saved = cmd['blocks.save']({ pageId: page.id, baseRevision: page.revision, upserts: [b1, b2], deletes: [] });
  assert.equal(saved.revision, page.revision + 1);

  const opened = cmd['page.get']({ pageId: page.id });
  assert.equal(opened.revision, saved.revision);
  assert.deepEqual(opened.blocks.map((b) => b.id), [b1.id, b2.id]);
  assert.deepEqual(opened.blocks[1].props, { checked: false });

  assert.equal(cmd['search.query']({ text: 'fuel' })[0].pageId, page.id);
  const hit = cmd['search.query']({ text: 'cafe rec' });
  assert.equal(hit.length, 1);
  assert.equal(hit[0].blockId, b2.id);
  assert.equal(cmd['page.recent']({ limit: 5 })[0].id, page.id, 'opening a page makes it recent');
});

test('saving with an old revision is refused as stale, and nothing is written', () => {
  const { cmd } = setup();
  const { page } = cmd['page.create']({ parentId: null, title: 'A' });
  const first = cmd['blocks.save']({ pageId: page.id, baseRevision: 0, upserts: [para('one')], deletes: [] });
  assert.equal(code(() => cmd['blocks.save']({ pageId: page.id, baseRevision: 0, upserts: [para('two')], deletes: [] })), 'stale');
  assert.equal(cmd['page.get']({ pageId: page.id }).blocks.length, 1);
  assert.equal(cmd['page.get']({ pageId: page.id }).revision, first.revision);
});

test('adding a sub-page from the sidebar changes the open parent: its revision moves and the change is reported', () => {
  const { cmd } = setup();
  const parent = cmd['page.create']({ parentId: null, title: 'Parent' }).page;
  const before = cmd['page.get']({ pageId: parent.id });
  const made = cmd['page.create']({ parentId: parent.id, title: 'Child' });
  const body = made.changes.bodies.find((b) => b.pageId === parent.id);
  assert.ok(body, 'the parent body change is reported so an event can be raised');
  assert.equal(body!.revision, before.revision + 1);
  const after = cmd['page.get']({ pageId: parent.id });
  assert.equal(after.blocks.length, 1);
  assert.equal(after.blocks[0].type, 'child_page');
  assert.equal(after.blocks[0].refPageId, made.page.id);
  // an editor still holding the old revision is told, not silently overwritten
  assert.equal(code(() => cmd['blocks.save']({ pageId: parent.id, baseRevision: before.revision, upserts: [para('typed meanwhile')], deletes: [] })), 'stale');
  // after taking the new revision the same text saves, and the sub-page block is still there
  cmd['blocks.save']({ pageId: parent.id, baseRevision: after.revision, upserts: [para('typed meanwhile')], deletes: [] });
  assert.equal(cmd['page.get']({ pageId: parent.id }).blocks.length, 2);
});

test('deleting a sub-page block in the editor trashes the sub-page; putting it back restores it in place', () => {
  const { cmd } = setup();
  const parent = cmd['page.create']({ parentId: null, title: 'Parent' }).page;
  const child = cmd['page.create']({ parentId: parent.id, title: 'Child' }).page;
  let open = cmd['page.get']({ pageId: parent.id });
  const sub = open.blocks[0];

  const del = cmd['blocks.save']({ pageId: parent.id, baseRevision: open.revision, upserts: [], deletes: [sub.id] });
  assert.equal(del.changes.trash, true);
  assert.ok(cmd['page.get']({ pageId: child.id }).page.trashedAt, 'the sub-page is in the trash');
  open = cmd['page.get']({ pageId: parent.id });
  assert.equal(open.revision, del.revision, 'the revision handed back is the page revision after everything');
  assert.equal(open.blocks.length, 0, 'the block is hidden');
  assert.deepEqual(cmd['page.children']({ parentId: parent.id }), []);
  assert.equal(cmd['trash.list']({})[0].id, child.id);

  // undo in the editor re-sends the same block
  const undo = cmd['blocks.save']({
    pageId: parent.id, baseRevision: open.revision, deletes: [],
    upserts: [{ id: sub.id, parentBlockId: null, type: 'child_page', props: {}, content: [], refPageId: child.id, position: sub.position }],
  });
  assert.equal(cmd['page.get']({ pageId: child.id }).page.trashedAt, null);
  open = cmd['page.get']({ pageId: parent.id });
  assert.equal(open.revision, undo.revision);
  assert.deepEqual(open.blocks.map((b) => b.id), [sub.id], 'same block, same place');
});

test('trashing a parent does not restamp a sub-page trashed earlier; restoring the parent leaves it in the trash', () => {
  const { cmd, tick } = setup();
  const parent = cmd['page.create']({ parentId: null, title: 'Parent' }).page;
  const early = cmd['page.create']({ parentId: parent.id, title: 'Trashed first' }).page;
  const other = cmd['page.create']({ parentId: parent.id, title: 'Sibling' }).page;
  cmd['page.trash']({ pageId: early.id });
  const earlyStamp = cmd['page.get']({ pageId: early.id }).page.trashedAt;
  tick(60_000);
  assert.equal(cmd['page.trash']({ pageId: parent.id }).count, 2, 'parent and the untrashed sibling only');
  assert.equal(cmd['page.get']({ pageId: early.id }).page.trashedAt, earlyStamp);
  assert.equal(cmd['page.get']({ pageId: early.id }).page.trashedRootId, early.id);

  cmd['page.restore']({ pageId: parent.id });
  assert.equal(cmd['page.get']({ pageId: other.id }).page.trashedAt, null);
  assert.ok(cmd['page.get']({ pageId: early.id }).page.trashedAt, 'still in the trash');
  assert.deepEqual(cmd['page.children']({ parentId: parent.id }).map((p) => p.id), [other.id]);
  assert.deepEqual(cmd['page.get']({ pageId: parent.id }).blocks.map((b) => b.refPageId), [other.id]);
});

test('nothing live can be put under a trashed page', () => {
  const { cmd } = setup();
  const bin = cmd['page.create']({ parentId: null, title: 'Old' }).page;
  const live = cmd['page.create']({ parentId: null, title: 'Live' }).page;
  const saved = cmd['blocks.save']({ pageId: live.id, baseRevision: 0, upserts: [para('move me')], deletes: [] });
  const blockId = cmd['page.get']({ pageId: live.id }).blocks[0].id;
  cmd['page.trash']({ pageId: bin.id });
  assert.equal(code(() => cmd['page.create']({ parentId: bin.id })), 'target_trashed');
  assert.equal(code(() => cmd['page.move']({ pageId: live.id, newParentId: bin.id })), 'target_trashed');
  assert.equal(code(() => cmd['blocks.moveToPage']({ blockIds: [blockId], targetPageId: bin.id })), 'target_trashed');
  assert.equal(code(() => cmd['blocks.save']({ pageId: bin.id, baseRevision: 0, upserts: [para('x')], deletes: [] })), 'in_trash');
  assert.equal(cmd['page.get']({ pageId: live.id }).revision, saved.revision, 'refused calls changed nothing');
});

test('restoring a page whose parent is still in the trash puts it at the top level', () => {
  const { cmd } = setup();
  const parent = cmd['page.create']({ parentId: null, title: 'Parent' }).page;
  const child = cmd['page.create']({ parentId: parent.id, title: 'Child' }).page;
  cmd['page.trash']({ pageId: child.id });
  cmd['page.trash']({ pageId: parent.id });
  const back = cmd['page.restore']({ pageId: child.id });
  assert.equal(back.movedToTopLevel, true);
  assert.equal(back.page.parentId, null);
  assert.ok(cmd['page.children']({ parentId: null }).some((p) => p.id === child.id));
});

test('daily jobs purge trash after 30 days, and the purged pages leave search', () => {
  const { ctx, cmd, days } = setup();
  const parent = cmd['page.create']({ parentId: null, title: 'Quarterly zebra' }).page;
  const child = cmd['page.create']({ parentId: parent.id, title: 'Zebra detail' }).page;
  cmd['blocks.save']({ pageId: child.id, baseRevision: 0, upserts: [para('zebra figures')], deletes: [] });
  const keep = cmd['page.create']({ parentId: null, title: 'Keep me' }).page;
  cmd['page.trash']({ pageId: parent.id });
  assert.deepEqual(cmd['search.query']({ text: 'zebra' }), [], 'trashed pages are not found');

  days(29);
  assert.equal(runDailyJobs(ctx).purged, 0);
  days(2);
  const run = runDailyJobs(ctx);
  assert.equal(run.purged, 2);
  assert.equal(run.changes.trash, true);
  assert.equal(code(() => cmd['page.get']({ pageId: child.id })), 'not_found');
  assert.equal(cmd['page.get']({ pageId: keep.id }).page.title, 'Keep me');
  assert.equal(ctx.db.prepare("select count(*) as c from blocks_fts where blocks_fts match 'zebra'").get<{ c: number }>()!.c, 0);
});

test('mentions saved from the editor show up as backlinks; a trashed source drops out', () => {
  const { cmd } = setup();
  const target = cmd['page.create']({ parentId: null, title: 'Target' }).page;
  const source = cmd['page.create']({ parentId: null, title: 'Source' }).page;
  const b = para('see ', { content: [{ type: 'text', text: 'see ' }, { type: 'mention', pageId: target.id }] });
  const saved = cmd['blocks.save']({ pageId: source.id, baseRevision: 0, upserts: [b], deletes: [] });
  const backlinks = cmd['links.backlinks']({ pageId: target.id });
  assert.equal(backlinks.length, 1);
  assert.equal(backlinks[0].pageId, source.id);
  assert.equal(backlinks[0].blockId, b.id);
  assert.equal(cmd['page.suggest']({ text: 'tar' })[0].id, target.id);

  // editing the mention out removes the backlink
  cmd['blocks.save']({ pageId: source.id, baseRevision: saved.revision, upserts: [{ ...b, content: [{ type: 'text', text: 'see nothing' }] }], deletes: [] });
  assert.deepEqual(cmd['links.backlinks']({ pageId: target.id }), []);
});

test('a moved page cannot go inside itself, and a duplicate is a separate copy', () => {
  const { cmd } = setup();
  const a = cmd['page.create']({ parentId: null, title: 'A' }).page;
  const b = cmd['page.create']({ parentId: a.id, title: 'B' }).page;
  assert.equal(code(() => cmd['page.move']({ pageId: a.id, newParentId: b.id })), 'inside_itself');
  cmd['blocks.save']({ pageId: b.id, baseRevision: 0, upserts: [para('giraffe')], deletes: [] });

  const copy = cmd['page.duplicate']({ pageId: a.id }).page;
  assert.notEqual(copy.id, a.id);
  const copiedChildren = cmd['page.children']({ parentId: copy.id });
  assert.equal(copiedChildren.length, 1);
  assert.notEqual(copiedChildren[0].id, b.id);
  assert.equal(cmd['search.query']({ text: 'giraffe' }).length, 2, 'the copy has its own searchable blocks');
  // changing the copy leaves the original alone
  const cb = cmd['page.get']({ pageId: copiedChildren[0].id });
  cmd['blocks.save']({ pageId: cb.page.id, baseRevision: cb.revision, upserts: [], deletes: [cb.blocks[0].id] });
  assert.equal(cmd['page.get']({ pageId: b.id }).blocks.length, 1);
});

test('on disk: an uploaded file, a daily backup, and reopening the database', () => {
  mkdirSync(TEST_ROOT, { recursive: true });
  const dir = mkdtempSync(join(TEST_ROOT, 'commands-'));
  const first = setup(dir, join(dir, 'notes.db'));
  const page = first.cmd['page.create']({ parentId: null, title: 'With a picture' }).page;
  const file = first.cmd['file.import']({ bytes: new Uint8Array([1, 2, 3, 4]), name: 'Photo.PNG', mime: 'image/png' });
  first.cmd['blocks.save']({ pageId: page.id, baseRevision: 0, upserts: [para('', { type: 'image', props: { fileId: file.id }, content: [] })], deletes: [] });

  const run = runDailyJobs(first.ctx, { atStartup: true });
  assert.ok(run.backupPath && existsSync(run.backupPath), 'a backup file was written');
  assert.equal(runDailyJobs(first.ctx).backupPath, null, 'only one backup a day');
  assert.deepEqual(run.swept, { moved: 0, deleted: 0 }, 'a file in use is not swept');
  assert.equal(runDailyJobs(first.ctx).swept, null, 'no sweep while the app is open');
  first.ctx.db.close();

  const again = setup(dir, join(dir, 'notes.db'));
  const reopened = again.cmd['page.get']({ pageId: page.id });
  assert.equal(reopened.blocks[0].props.fileId, file.id);
  const backupDb = openDatabase(run.backupPath!);
  assert.equal(backupDb.prepare('select title from pages where id = ?').get<{ title: string }>(page.id)!.title, 'With a picture');
  backupDb.close();
  again.ctx.db.close();
});

test('review fix: a pasted image is not swept before its block is saved', () => {
  mkdirSync(TEST_ROOT, { recursive: true });
  const dir = mkdtempSync(join(TEST_ROOT, 'sweep-'));
  const { ctx, cmd, days } = setup(dir, join(dir, 'notes.db'));
  const page = cmd['page.create']({ parentId: null, title: 'Paste' }).page;
  const file = cmd['file.import']({ bytes: new Uint8Array([9, 8, 7]), name: 'pasted.png', mime: 'image/png' });
  // the weekly sweep fires between the import and the autosave
  assert.deepEqual(runDailyJobs(ctx, { atStartup: true }).swept, { moved: 0, deleted: 0 });
  cmd['blocks.save']({ pageId: page.id, baseRevision: 0, upserts: [para('', { type: 'image', props: { fileId: file.id }, content: [] })], deletes: [] });
  assert.equal(ctx.db.prepare('select count(*) as c from block_files where file_id = ?').get<{ c: number }>(file.id)!.c, 1);

  // a file nobody uses is swept once it is older than a day, at the next weekly startup sweep
  const lost = cmd['file.import']({ bytes: new Uint8Array([1, 1, 1]), name: 'never-used.png', mime: 'image/png' });
  days(8);
  assert.deepEqual(runDailyJobs(ctx, { atStartup: true }).swept, { moved: 1, deleted: 0 });
  assert.equal(ctx.db.prepare('select count(*) as c from files where id = ?').get<{ c: number }>(lost.id)!.c, 0);
  assert.equal(ctx.db.prepare('select count(*) as c from files where id = ?').get<{ c: number }>(file.id)!.c, 1);
  ctx.db.close();
});

test('review fix: the backup of the day is taken before the purge, so it still holds the purged pages', () => {
  mkdirSync(TEST_ROOT, { recursive: true });
  const dir = mkdtempSync(join(TEST_ROOT, 'purge-'));
  const { ctx, cmd, days } = setup(dir, join(dir, 'notes.db'));
  const old = cmd['page.create']({ parentId: null, title: 'Old page' }).page;
  cmd['page.trash']({ pageId: old.id });
  days(31);
  const run = runDailyJobs(ctx);
  assert.equal(run.purged, 1);
  assert.equal(code(() => cmd['page.get']({ pageId: old.id })), 'not_found');
  const backupDb = openDatabase(run.backupPath!);
  assert.equal(backupDb.prepare('select count(*) as c from pages where id = ?').get<{ c: number }>(old.id)!.c, 1);
  backupDb.close();
  ctx.db.close();
});

test('review fix: odd search input and limits never crash', () => {
  const { cmd } = setup();
  const page = cmd['page.create']({ parentId: null, title: 'Alpha beta' }).page;
  for (const text of ['\u0000a', 'a\u0000b', 'alpha\u0000', '\t\n', '"', 'a AND (', '-', '*']) {
    assert.doesNotThrow(() => cmd['search.query']({ text }), JSON.stringify(text));
  }
  assert.equal(cmd['search.query']({ text: 'alpha\u0000beta' })[0].pageId, page.id);
  assert.equal(cmd['search.query']({ text: 'alpha', limit: Number.NaN }).length, 1);
  assert.equal(cmd['search.query']({ text: 'alpha', limit: -5 }).length, 0);
});

test('review fix: nothing can be nested inside a sub-page block', () => {
  const { cmd } = setup();
  const parent = cmd['page.create']({ parentId: null, title: 'Parent' }).page;
  cmd['page.create']({ parentId: parent.id, title: 'Child' });
  const open = cmd['page.get']({ pageId: parent.id });
  const sub = open.blocks[0];
  assert.equal(code(() => cmd['blocks.save']({ pageId: parent.id, baseRevision: open.revision, upserts: [para('hidden?', { parentBlockId: sub.id })], deletes: [] })), 'invalid');
  assert.equal(cmd['page.get']({ pageId: parent.id }).blocks.length, 1);
});

test('mergeChanges keeps the highest revision per page', () => {
  const merged = mergeChanges(
    { pages: ['p1'], bodies: [{ pageId: 'p1', revision: 2, blockIds: ['a'] }], trash: false },
    undefined,
    { pages: ['p1', 'p2'], bodies: [{ pageId: 'p1', revision: 3, blockIds: ['b'] }], trash: true },
  );
  assert.deepEqual(merged, { pages: ['p1', 'p2'], bodies: [{ pageId: 'p1', revision: 3, blockIds: ['a', 'b'] }], trash: true, databases: [] });
});
