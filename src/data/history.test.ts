import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCommands } from './commands.ts';
import type { Ctx } from './context.ts';
import { openDatabase } from './db.ts';
import { isDataError } from './errors.ts';
import { filePath, importFile, sweepUnusedFiles } from './files.ts';
import { uuidv7 } from './ids.ts';
import { keysBetween } from './order.ts';
import type { BlockInput, BlockType } from './types.ts';

const MIN = 60_000;
const DAY = 86_400_000;

function setup(dataDir: string | null = null) {
  const db = openDatabase(':memory:');
  const clock = { t: Date.parse('2026-11-29T10:00:00.000Z') };
  const ctx: Ctx = { db, now: () => new Date(clock.t), dataDir };
  const cmd = createCommands(ctx);
  const page = (title: string, parentId: string | null = null) => cmd['page.create']({ parentId, title }).page.id;
  const texts = (id: string) => cmd['page.get']({ pageId: id }).blocks.map((b) => (Array.isArray(b.content) ? b.content.map((n) => (n.type === 'text' ? n.text : `<${n.type}>`)).join('') : 'table'));
  /** Makes the page's ordinary blocks these lines (the ids of lines that stay are kept). */
  const write = (id: string, lines: string[]) => {
    const { blocks, revision } = cmd['page.get']({ pageId: id });
    const old = blocks.filter((b) => b.type === 'paragraph');
    const keys = keysBetween(null, null, lines.length);
    const upserts: BlockInput[] = lines.map((text, i) => ({ id: old[i]?.id ?? uuidv7(), parentBlockId: null, type: 'paragraph', props: {}, content: [{ type: 'text', text }], position: keys[i] }));
    cmd['blocks.save']({ pageId: id, baseRevision: revision, upserts, deletes: old.slice(lines.length).map((b) => b.id) });
  };
  const add = (id: string, block: Partial<BlockInput> & { type: BlockType }) => {
    const { revision } = cmd['page.get']({ pageId: id });
    const b: BlockInput = { id: uuidv7(), parentBlockId: null, props: {}, content: [], position: 'a8', ...block };
    cmd['blocks.save']({ pageId: id, baseRevision: revision, upserts: [b], deletes: [] });
    return b.id;
  };
  const versions = (id: string) => cmd['history.list']({ pageId: id });
  const versionText = (versionId: string) => cmd['history.get']({ versionId }).blocks.map((b) => (Array.isArray(b.content) ? b.content.map((n) => (n.type === 'text' ? n.text : '')).join('') : ''));
  return { db, ctx, clock, cmd, page, write, add, texts, versions, versionText };
}

const refused = (code: string, fn: () => unknown) => assert.throws(fn, (e: unknown) => isDataError(e, code as never), `expected ${code}`);

test('a version is the page before a change: at the first change after a pause, then every ten minutes', () => {
  const s = setup();
  const id = s.page('Diary');
  s.write(id, ['one']);
  assert.equal(s.versions(id).length, 0, 'an empty page is not worth a version');
  s.clock.t += MIN;
  s.write(id, ['one two']);
  assert.deepEqual(s.versions(id).map((v) => s.versionText(v.id)), [['one']]);
  for (let i = 0; i < 9; i += 1) {
    s.clock.t += MIN - 1000;
    s.write(id, [`one two ${i}`]);
  }
  assert.equal(s.versions(id).length, 1, 'not one per save');
  s.clock.t += 2 * MIN;
  s.write(id, ['later']);
  const list = s.versions(id);
  assert.deepEqual(list.map((v) => s.versionText(v.id)), [['one two 8'], ['one']]);
  assert.equal(list[0].title, 'Diary');
  assert.ok(list[0].savedAt < new Date(s.clock.t).toISOString(), 'it carries the time of its own last change');
});

test('losing a lot of text in one save always keeps the page as it was', () => {
  const s = setup();
  const id = s.page('Essay');
  s.write(id, ['short']);
  s.write(id, ['short', 'x'.repeat(150), 'y'.repeat(150)]);
  s.write(id, ['short', 'x'.repeat(150), 'y'.repeat(151)]);
  assert.equal(s.versions(id).length, 1);
  s.write(id, ['short']); // select, delete, a minute after the last version
  assert.equal(s.versions(id).length, 2);
  assert.equal(s.versionText(s.versions(id)[0].id)[2].length, 151);
});

test('a refused save keeps no version', () => {
  const s = setup();
  const id = s.page('P');
  s.write(id, ['text']);
  refused('stale', () => s.cmd['blocks.save']({ pageId: id, baseRevision: 0, upserts: [], deletes: [uuidv7()] }));
  assert.equal(s.versions(id).length, 0);
});

test('restore puts the text back, keeps the title, and can be undone by the version it leaves', () => {
  const s = setup();
  const id = s.page('Old name');
  s.write(id, ['a', 'b', 'c']);
  s.clock.t += 20 * MIN;
  s.write(id, ['changed']);
  s.cmd['page.update']({ pageId: id, title: 'New name' });
  s.clock.t += MIN;
  const old = s.versions(id)[0];
  const before = s.cmd['page.get']({ pageId: id }).revision;
  const res = s.cmd['history.restore']({ pageId: id, versionId: old.id });
  assert.equal(res.revision, before + 1);
  assert.equal(res.changes.bodies[0].pageId, id);
  assert.deepEqual(s.texts(id), ['a', 'b', 'c']);
  assert.equal(s.cmd['page.get']({ pageId: id }).page.title, 'New name');
  const [undo] = s.versions(id);
  assert.equal(undo.reason, 'restore');
  s.cmd['history.restore']({ pageId: id, versionId: undo.id });
  assert.deepEqual(s.texts(id), ['changed']);
  assert.equal(s.cmd['search.query']({ text: 'changed' }).length, 1, 'search follows the restored text');
});

test('restore keeps nesting, tables, columns and settings of blocks', () => {
  const s = setup();
  const id = s.page('Rich');
  const top = s.add(id, { type: 'toggle', content: [{ type: 'text', text: 'open' }] });
  s.add(id, { type: 'to_do', parentBlockId: top, props: { checked: true }, content: [{ type: 'text', text: 'in' }] });
  s.add(id, { type: 'table', props: { headerRows: 1 }, content: { type: 'table', rows: [[[{ type: 'text', text: 'A' }], []]] }, position: 'a81' });
  const list = s.add(id, { type: 'column_list', position: 'a82' });
  const col = s.add(id, { type: 'column', parentBlockId: list });
  s.add(id, { type: 'code', parentBlockId: col, props: { language: 'python' }, content: [{ type: 'text', text: 'x' }] });
  const shape = () => s.cmd['page.get']({ pageId: id }).blocks.map((b) => [b.id, b.parentBlockId, b.type, b.props, b.content]);
  const good = shape();
  s.clock.t += 20 * MIN;
  s.cmd['blocks.save']({ pageId: id, baseRevision: s.cmd['page.get']({ pageId: id }).revision, upserts: [], deletes: [top, list] });
  assert.equal(shape().length, 1);
  s.cmd['history.restore']({ pageId: id, versionId: s.versions(id)[0].id });
  assert.deepEqual(shape(), good);
});

test('restore never trashes, brings back or loses a sub-page', () => {
  const s = setup();
  const id = s.page('Parent');
  s.write(id, ['start']);
  const stays = s.page('Stays', id);
  const trashed = s.page('Trashed', id);
  const moved = s.page('Moved', id);
  const gone = s.page('Gone', id);
  s.clock.t += 20 * MIN;
  s.write(id, ['start again']);
  const old = s.versions(id)[0];
  s.cmd['page.trash']({ pageId: trashed });
  s.cmd['page.move']({ pageId: moved, newParentId: null });
  s.cmd['page.trash']({ pageId: gone });
  s.cmd['page.deleteForever']({ pageId: gone });
  const added = s.page('Added later', id);
  s.cmd['history.restore']({ pageId: id, versionId: old.id });

  assert.deepEqual(s.cmd['page.children']({ parentId: id }).map((p) => p.id), [stays, added]);
  assert.notEqual(s.cmd['page.get']({ pageId: trashed }).page.trashedAt, null);
  assert.equal(s.cmd['page.get']({ pageId: moved }).page.parentId, null);
  const blocks = s.cmd['page.get']({ pageId: id }).blocks;
  assert.deepEqual(blocks.filter((b) => b.type === 'child_page').map((b) => b.refPageId), [stays, added]);
  assert.deepEqual(blocks.flatMap((b) => (Array.isArray(b.content) ? b.content : [])).flatMap((n) => (n.type === 'mention' ? [n.pageId] : [])), [trashed, moved]);
  // and the trashed one still comes back to its place
  s.cmd['page.restore']({ pageId: trashed });
  assert.equal(s.cmd['page.get']({ pageId: id }).blocks.filter((b) => b.refPageId === trashed && b.type === 'child_page').length, 1);
});

test('a sub-page inside a block that the old version does not have survives the restore', () => {
  const s = setup();
  const id = s.page('Parent');
  s.write(id, ['only line']);
  s.clock.t += 20 * MIN;
  s.write(id, ['only line!']);
  const old = s.versions(id)[0];
  const toggle = s.add(id, { type: 'toggle' });
  const inner = s.add(id, { type: 'paragraph', parentBlockId: toggle });
  const sub = s.cmd['page.create']({ parentId: id, title: 'Inside', afterBlockId: inner }).page.id;
  s.cmd['history.restore']({ pageId: id, versionId: old.id });
  assert.deepEqual(s.texts(id), ['only line', '']);
  assert.equal(s.cmd['page.get']({ pageId: sub }).page.trashedAt, null);
});

test('a block that moved to another page stays there and comes back as a new block', () => {
  const s = setup();
  const id = s.page('From');
  const other = s.page('To');
  s.write(id, ['stay', 'travel']);
  s.clock.t += 20 * MIN;
  const travel = s.cmd['page.get']({ pageId: id }).blocks[1].id;
  s.cmd['blocks.moveToPage']({ blockIds: [travel], targetPageId: other });
  s.cmd['history.restore']({ pageId: id, versionId: s.versions(id)[0].id });
  assert.deepEqual(s.texts(id), ['stay', 'travel']);
  assert.deepEqual(s.texts(other), ['travel']);
});

test('restore is refused for a locked or trashed page and for another page’s version', () => {
  const s = setup();
  const id = s.page('A');
  const b = s.page('B');
  s.write(id, ['1']);
  s.clock.t += 20 * MIN;
  s.write(id, ['2']);
  const v = s.versions(id)[0].id;
  refused('invalid', () => s.cmd['history.restore']({ pageId: b, versionId: v }));
  refused('not_found', () => s.cmd['history.restore']({ pageId: id, versionId: uuidv7() }));
  s.cmd['page.update']({ pageId: id, isLocked: true });
  refused('locked', () => s.cmd['history.restore']({ pageId: id, versionId: v }));
  s.cmd['page.update']({ pageId: id, isLocked: false });
  s.cmd['page.trash']({ pageId: id });
  refused('in_trash', () => s.cmd['history.restore']({ pageId: id, versionId: v }));
  assert.equal(s.versions(id).length, 1, 'a refused restore leaves nothing behind');
});

test('looking at a version gives new ids and shows a sub-page as a link', () => {
  const s = setup();
  const id = s.page('P');
  s.write(id, ['text']);
  const sub = s.page('Sub', id);
  s.clock.t += 20 * MIN;
  s.write(id, ['text 2']);
  const seen = s.cmd['history.get']({ versionId: s.versions(id)[0].id });
  assert.deepEqual(seen.blocks.map((b) => [b.type, b.refPageId]), [['paragraph', null], ['link_to_page', sub]]);
  const live = new Set(s.cmd['page.get']({ pageId: id }).blocks.map((b) => b.id));
  assert.ok(seen.blocks.every((b) => !live.has(b.id)));
});

test('old versions are thinned out: all of two days, then one a day, never more than a hundred', () => {
  const s = setup();
  const id = s.page('Busy');
  for (let day = 0; day < 100; day += 1) {
    for (let i = 0; i < 3; i += 1) {
      s.write(id, [`day ${day} time ${i}`]);
      s.clock.t += 15 * MIN;
    }
    s.clock.t += DAY - 45 * MIN;
  }
  const list = s.versions(id);
  assert.ok(list.length > 85 && list.length <= 100, `${list.length} kept`);
  const oldest = list.at(-1)!;
  assert.ok(s.clock.t - Date.parse(oldest.savedAt) <= 92 * DAY);
  const days = list.slice(8).map((v) => v.savedAt.slice(0, 10));
  assert.equal(new Set(days).size, days.length, 'one a day for older days');
});

test('the text of a page last changed long ago is kept from the day it was replaced', () => {
  const s = setup();
  const id = s.page('Old');
  s.write(id, ['a long good text']);
  s.clock.t += 200 * DAY;
  s.write(id, ['x']);
  s.clock.t += 11 * MIN;
  s.write(id, ['xy']);
  assert.ok(s.versions(id).some((v) => s.versionText(v.id)[0] === 'a long good text'));
});

test('versions go with the page when it is deleted for good, and are not copied with it', () => {
  const s = setup();
  const id = s.page('P');
  s.write(id, ['a']);
  s.clock.t += 20 * MIN;
  s.write(id, ['b secretword']);
  s.clock.t += 20 * MIN;
  s.write(id, ['c']);
  assert.equal(s.versions(s.cmd['page.duplicate']({ pageId: id }).page.id).length, 0);
  assert.equal(s.cmd['search.query']({ text: 'secretword' }).length, 0, 'search does not look in old versions');
  s.cmd['page.trash']({ pageId: id });
  assert.equal(s.versions(id).length, 2);
  s.cmd['page.deleteForever']({ pageId: id });
  assert.equal(s.db.prepare('select count(*) as c from page_versions').get<{ c: number }>()!.c, 0);
});

test('history.clear forgets the versions of one page only', () => {
  const s = setup();
  const [a, b] = [s.page('A'), s.page('B')];
  for (const id of [a, b]) s.write(id, ['1']);
  s.clock.t += 20 * MIN;
  for (const id of [a, b]) s.write(id, ['2']);
  assert.equal(s.cmd['history.clear']({ pageId: a }).count, 1);
  assert.equal(s.versions(a).length, 0);
  assert.equal(s.versions(b).length, 1);
  assert.deepEqual(s.texts(a), ['2']);
});

test('a picture only an old version shows is not swept, and is once the version is gone', () => {
  const dir = mkdtempSync(join(tmpdir(), 'atuwa-history-'));
  try {
    const s = setup(dir);
    const file = importFile(s.ctx, { bytes: new TextEncoder().encode('picture'), name: 'a.png', mime: 'image/png' });
    const id = s.page('P');
    const img = s.add(id, { type: 'image', props: { fileId: file.id } });
    s.write(id, ['text']);
    s.clock.t += 20 * MIN;
    s.cmd['blocks.save']({ pageId: id, baseRevision: s.cmd['page.get']({ pageId: id }).revision, upserts: [], deletes: [img] });
    s.clock.t += 40 * DAY;
    assert.deepEqual(sweepUnusedFiles(s.ctx), { moved: 0, deleted: 0 });
    assert.ok(existsSync(filePath(s.ctx, file.id)));
    s.cmd['history.restore']({ pageId: id, versionId: s.versions(id).find((v) => v.reason === 'edit')!.id });
    assert.equal(s.db.prepare('select count(*) as c from block_files where file_id = ?').get<{ c: number }>(file.id)!.c, 1);
    s.cmd['page.trash']({ pageId: id });
    s.cmd['page.deleteForever']({ pageId: id });
    assert.equal(sweepUnusedFiles(s.ctx).moved, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('keeping a version of a very long page is quick', () => {
  const s = setup();
  const id = s.page('Long');
  s.write(id, Array.from({ length: 5000 }, (_, i) => `line ${i} with some ordinary words in it`));
  s.clock.t += 20 * MIN;
  const { blocks, revision } = s.cmd['page.get']({ pageId: id });
  const t = performance.now();
  s.cmd['blocks.save']({ pageId: id, baseRevision: revision, upserts: [{ id: blocks[0].id, parentBlockId: null, type: 'paragraph', props: {}, content: [{ type: 'text', text: 'changed' }], position: blocks[0].position }], deletes: [] });
  const ms = performance.now() - t;
  assert.equal(s.versions(id).length, 1);
  assert.ok(ms < 1500, `${Math.round(ms)} ms`);
});
