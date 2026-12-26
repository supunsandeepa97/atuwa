import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from './db.ts';
import { uuidv7 } from './ids.ts';
import { isDataError } from './errors.ts';
import type { Ctx } from './context.ts';
import type { BlockInput, InlineNode } from './types.ts';
import { listBlocks, saveBlocks, moveBlocksToPage } from './blocks.ts';

const T0 = '2026-11-29T10:00:00.000Z';
const T1 = '2026-11-29T11:00:00.000Z';

function setup() {
  const db = openDatabase(':memory:');
  let clock = new Date(T0);
  const ctx: Ctx = { db, now: () => clock, dataDir: null };
  return { db, ctx, setClock: (iso: string) => { clock = new Date(iso); } };
}

function addPage(ctx: Ctx, opts: { id?: string; parentId?: string | null; trashed?: boolean; locked?: boolean; title?: string } = {}): string {
  const id = opts.id ?? uuidv7();
  ctx.db
    .prepare(
      `insert into pages (id, parent_id, title, position, is_locked, trashed_at, trashed_root_id, created_at, updated_at)
       values (?, ?, ?, 'a0', ?, ?, ?, ?, ?)`,
    )
    .run(id, opts.parentId ?? null, opts.title ?? '', opts.locked ? 1 : 0, opts.trashed ? T0 : null, opts.trashed ? id : null, T0, T0);
  return id;
}

function addFile(ctx: Ctx): string {
  const id = uuidv7();
  ctx.db
    .prepare("insert into files (id, original_name, mime, size_bytes, sha256, rel_path, created_at) values (?, 'a.png', 'image/png', 1, ?, ?, ?)")
    .run(id, 'h' + id, id + '.png', T0);
  return id;
}

const t = (text: string): InlineNode => ({ type: 'text', text });

function blk(over: Partial<BlockInput> & { position: string }): BlockInput {
  return { id: uuidv7(), parentBlockId: null, type: 'paragraph', props: {}, content: [t('x')], ...over };
}

function revision(ctx: Ctx, pageId: string): number {
  return ctx.db.prepare('select revision from pages where id = ?').get<{ revision: number }>(pageId)!.revision;
}

function save(ctx: Ctx, pageId: string, upserts: BlockInput[], deletes: string[] = []) {
  return saveBlocks(ctx, { pageId, baseRevision: revision(ctx, pageId), upserts, deletes });
}

function refused(code: string, fn: () => unknown) {
  assert.throws(fn, (e: unknown) => isDataError(e, code as any), `expected ${code}`);
}

function ftsHits(ctx: Ctx, word: string): number {
  return ctx.db.prepare('select count(*) as c from blocks_fts where blocks_fts match ?').get<{ c: number }>(word)!.c;
}

function addChildPageBlock(ctx: Ctx, pageId: string, refId: string, position = 'a0'): string {
  const id = uuidv7();
  ctx.db
    .prepare(
      `insert into blocks (id, page_id, type, ref_page_id, position, created_at, updated_at)
       values (?, ?, 'child_page', ?, ?, ?, ?)`,
    )
    .run(id, pageId, refId, position, T0, T0);
  return id;
}

test('round trip: insert, update, delete', () => {
  const { ctx, setClock } = setup();
  const page = addPage(ctx);
  const a = blk({ position: 'a0', content: [t('first')] });
  const b = blk({ position: 'a1', type: 'heading', props: { level: 1 }, content: [t('second')] });
  const r1 = save(ctx, page, [a, b]);
  assert.equal(r1.revision, 1);
  assert.deepEqual(r1.trashRequested, []);
  assert.deepEqual(r1.restoreRequested, []);
  assert.deepEqual(r1.changes.bodies, [{ pageId: page, revision: 1, blockIds: [a.id, b.id] }]);
  assert.equal(r1.changes.trash, false);

  let list = listBlocks(ctx, page);
  assert.deepEqual(list.map((x) => x.id), [a.id, b.id]);
  assert.deepEqual(list[1].props, { level: 1 });
  assert.deepEqual(list[1].content, [t('second')]);
  assert.equal(list[0].createdAt, T0);
  assert.equal(list[0].pageId, page);
  assert.equal(list[0].refPageId, null);
  assert.equal(list[0].parentBlockId, null);

  setClock(T1);
  const r2 = save(ctx, page, [{ ...a, content: [t('changed')], type: 'quote' }]);
  assert.equal(r2.revision, 2);
  list = listBlocks(ctx, page);
  assert.equal(list[0].type, 'quote');
  assert.deepEqual(list[0].content, [t('changed')]);
  assert.equal(list[0].createdAt, T0, 'created_at is kept');
  assert.equal(list[0].updatedAt, T1);
  assert.equal(list[1].updatedAt, T0, 'untouched block keeps updated_at');
  const p = ctx.db.prepare('select revision, updated_at from pages where id = ?').get<{ revision: number; updated_at: string }>(page)!;
  assert.deepEqual(p, { revision: 2, updated_at: T1 });

  const r3 = save(ctx, page, [], [b.id]);
  assert.equal(r3.revision, 3);
  assert.deepEqual(r3.changes.bodies[0].blockIds, [b.id]);
  assert.deepEqual(listBlocks(ctx, page).map((x) => x.id), [a.id]);
});

test('empty save returns the current revision and changes nothing', () => {
  const { ctx } = setup();
  const page = addPage(ctx);
  const r = saveBlocks(ctx, { pageId: page, baseRevision: 0, upserts: [], deletes: [] });
  assert.equal(r.revision, 0);
  assert.deepEqual(r.changes, { pages: [], bodies: [], trash: false });
  assert.equal(revision(ctx, page), 0);
  // deletes of unknown ids are ignored and change nothing
  const r2 = saveBlocks(ctx, { pageId: page, baseRevision: 0, upserts: [], deletes: [uuidv7()] });
  assert.equal(r2.revision, 0);
  assert.equal(revision(ctx, page), 0);
});

test('nested order: parents before children, siblings by position then id', () => {
  const { ctx } = setup();
  const page = addPage(ctx);
  const top2 = blk({ position: 'a1' });
  const top1 = blk({ position: 'a0' });
  const kid2 = blk({ position: 'a1', parentBlockId: top1.id });
  const kid1 = blk({ position: 'a0', parentBlockId: top1.id });
  const grand = blk({ position: 'a0', parentBlockId: kid1.id });
  // children listed before their parents on purpose; ids chosen to test the tie-break
  const tieB = blk({ position: 'a2', id: '01930000-0000-7000-8000-00000000000b' });
  const tieA = blk({ position: 'a2', id: '01930000-0000-7000-8000-00000000000a' });
  save(ctx, page, [grand, kid2, top2, tieB, kid1, tieA, top1]);
  assert.deepEqual(
    listBlocks(ctx, page).map((x) => x.id),
    [top1.id, kid1.id, grand.id, kid2.id, top2.id, tieA.id, tieB.id],
  );
});

test('order uses plain < comparison (upper case before lower case)', () => {
  const { ctx } = setup();
  const page = addPage(ctx);
  const lower = blk({ position: 'a0a' });
  const upper = blk({ position: 'a0B' });
  save(ctx, page, [lower, upper]);
  assert.deepEqual(listBlocks(ctx, page).map((x) => x.id), [upper.id, lower.id]);
});

test('listBlocks on a missing page is not_found', () => {
  const { ctx } = setup();
  refused('not_found', () => listBlocks(ctx, uuidv7()));
});

test('stale revision is refused with the current revision', () => {
  const { ctx } = setup();
  const page = addPage(ctx);
  save(ctx, page, [blk({ position: 'a0' })]);
  assert.throws(
    () => saveBlocks(ctx, { pageId: page, baseRevision: 0, upserts: [blk({ position: 'a1' })], deletes: [] }),
    (e: unknown) => isDataError(e, 'stale') && (e as any).detail.currentRevision === 1,
  );
  refused('stale', () => saveBlocks(ctx, { pageId: page, baseRevision: 5, upserts: [], deletes: [] }));
  assert.equal(listBlocks(ctx, page).length, 1);
});

test('missing, trashed and locked pages are refused', () => {
  const { ctx } = setup();
  refused('not_found', () => saveBlocks(ctx, { pageId: uuidv7(), baseRevision: 0, upserts: [], deletes: [] }));
  const trashed = addPage(ctx, { trashed: true });
  refused('in_trash', () => saveBlocks(ctx, { pageId: trashed, baseRevision: 0, upserts: [blk({ position: 'a0' })], deletes: [] }));
  const locked = addPage(ctx, { locked: true });
  refused('locked', () => saveBlocks(ctx, { pageId: locked, baseRevision: 0, upserts: [blk({ position: 'a0' })], deletes: [] }));
  assert.equal(listBlocks(ctx, locked).length, 0);
});

test('invalid input is refused before anything is written', () => {
  const { ctx } = setup();
  const page = addPage(ctx);
  const other = addPage(ctx);
  const foreign = blk({ position: 'a0' });
  save(ctx, other, [foreign]);
  const good = blk({ position: 'a0' });
  const exists = blk({ position: 'a0' });
  save(ctx, page, [exists]);
  const before = revision(ctx, page);

  const cases: Record<string, BlockInput[]> = {
    'bad id': [{ ...good, id: 'nope' }],
    'bad type': [{ ...good, type: 'hologram' as any }],
    'bad position': [{ ...good, position: 'a' }],
    'empty position': [{ ...good, position: '' }],
    'props array': [{ ...good, props: [] as any }],
    'props null': [{ ...good, props: null as any }],
    'bad content': [{ ...good, content: [{ type: 'text' }] as any }],
    'content string': [{ ...good, content: 'x' as any }],
    'block of another page': [{ ...foreign, content: [t('hijack')] }],
    'parent missing': [{ ...good, parentBlockId: uuidv7() }],
    'parent bad id': [{ ...good, parentBlockId: 'zzz' }],
    'parent on another page': [{ ...good, parentBlockId: foreign.id }],
    'own parent': [{ ...good, parentBlockId: good.id }],
    'bad ref id': [{ ...good, refPageId: 'nope' }],
    'duplicate ids': [good, { ...good, position: 'a1' }],
    'new child_page': [{ ...good, type: 'child_page', refPageId: other }],
  };
  for (const [name, upserts] of Object.entries(cases)) {
    // a valid block first, to prove nothing of the save survives the refusal
    const all = [blk({ position: 'a5', content: [t('survivor')] }), ...upserts];
    assert.throws(
      () => saveBlocks(ctx, { pageId: page, baseRevision: before, upserts: all, deletes: [] }),
      (e: unknown) => isDataError(e, 'invalid'),
      name,
    );
  }
  assert.equal(revision(ctx, page), before);
  assert.deepEqual(listBlocks(ctx, page).map((x) => x.id), [exists.id]);
  assert.equal(ftsHits(ctx, 'survivor'), 0);
});

test('invalid: cycles and parents that do not survive the save', () => {
  const { ctx } = setup();
  const page = addPage(ctx);
  const a = blk({ position: 'a0' });
  const b = blk({ position: 'a0', parentBlockId: a.id });
  const c = blk({ position: 'a0', parentBlockId: b.id });
  save(ctx, page, [a, b, c]);
  const rev = revision(ctx, page);
  const attempt = (upserts: BlockInput[], deletes: string[] = []) =>
    refused('invalid', () => saveBlocks(ctx, { pageId: page, baseRevision: rev, upserts, deletes }));

  attempt([{ ...a, parentBlockId: c.id }]); // a under its own grandchild
  attempt([{ ...a, parentBlockId: b.id }]);
  // two new blocks that are each other's parent
  const x = blk({ position: 'a2' });
  const y = blk({ position: 'a2' });
  attempt([{ ...x, parentBlockId: y.id }, { ...y, parentBlockId: x.id }]);
  // parent deleted in the same save
  attempt([blk({ position: 'a3', parentBlockId: a.id })], [a.id]);
  // parent is a descendant of a deleted block (goes with it by cascade)
  attempt([blk({ position: 'a3', parentBlockId: c.id })], [a.id]);
  // saved and deleted at once
  attempt([a], [a.id]);
  assert.equal(revision(ctx, page), rev);
  assert.equal(listBlocks(ctx, page).length, 3);
});

test('a new parent and child can arrive in the same save, and a block can move to a new parent', () => {
  const { ctx } = setup();
  const page = addPage(ctx);
  const p = blk({ position: 'a0' });
  const q = blk({ position: 'a1' });
  const k = blk({ position: 'a0', parentBlockId: p.id });
  save(ctx, page, [k, p, q]);
  save(ctx, page, [{ ...k, parentBlockId: q.id }]);
  const list = listBlocks(ctx, page);
  assert.deepEqual(list.map((x) => x.id), [p.id, q.id, k.id]);
  assert.equal(list[2].parentBlockId, q.id);
  // move it back to the top level
  save(ctx, page, [{ ...k, parentBlockId: null, position: 'a2' }]);
  assert.equal(listBlocks(ctx, page)[2].parentBlockId, null);
});

test('deleting a block removes its children by cascade; ignored deletes do not matter', () => {
  const { ctx } = setup();
  const page = addPage(ctx);
  const other = addPage(ctx);
  const foreign = blk({ position: 'a0' });
  save(ctx, other, [foreign]);
  const a = blk({ position: 'a0' });
  const b = blk({ position: 'a0', parentBlockId: a.id });
  const keep = blk({ position: 'a1' });
  save(ctx, page, [a, b, keep]);
  const r = save(ctx, page, [], [a.id, uuidv7(), foreign.id]);
  assert.deepEqual(listBlocks(ctx, page).map((x) => x.id), [keep.id]);
  assert.deepEqual(r.changes.bodies[0].blockIds.sort(), [a.id, b.id].sort());
  assert.equal(listBlocks(ctx, other).length, 1, 'a block of another page is not deleted');
});

test('search text is stored and kept up to date', () => {
  const { ctx } = setup();
  const page = addPage(ctx);
  const a = blk({ position: 'a0', content: [t('alpha '), { type: 'link', href: 'u', content: [t('beta')] }, { type: 'date', date: '2026-02-03' }] });
  const tbl = blk({ position: 'a1', type: 'table', content: { type: 'table', rows: [[[t('gamma')], [t('delta')]], [[t('epsilon')]]] } });
  save(ctx, page, [a, tbl]);
  const text = (id: string) => ctx.db.prepare('select plain_text from blocks where id = ?').get<{ plain_text: string }>(id)!.plain_text;
  assert.equal(text(a.id), 'alpha beta2026-02-03');
  assert.equal(text(tbl.id), 'gamma delta\nepsilon');
  assert.equal(ftsHits(ctx, 'alpha'), 1);
  assert.equal(ftsHits(ctx, 'epsilon'), 1);

  save(ctx, page, [{ ...a, content: [t('omega')] }]);
  assert.equal(ftsHits(ctx, 'alpha'), 0);
  assert.equal(ftsHits(ctx, 'omega'), 1);

  save(ctx, page, [], [tbl.id]);
  assert.equal(ftsHits(ctx, 'gamma'), 0);
});

test('links: mentions, page links, link_to_page; missing targets skipped; removed when edited out', () => {
  const { ctx } = setup();
  const page = addPage(ctx);
  const t1 = addPage(ctx);
  const t2 = addPage(ctx);
  const t3 = addPage(ctx);
  const ghost = uuidv7();
  const links = (blockId: string) =>
    ctx.db
      .prepare('select target_page_id as target, kind, source_page_id as src from page_links where source_block_id = ? order by kind, target_page_id')
      .all<{ target: string; kind: string; src: string }>(blockId);

  const a = blk({
    position: 'a0',
    content: [
      { type: 'mention', pageId: t1 },
      { type: 'mention', pageId: t1 },
      { type: 'mention', pageId: ghost },
      { type: 'link', href: `notesapp://page/${t2}`, content: [t('see')] },
    ],
  });
  const l = blk({ position: 'a1', type: 'link_to_page', refPageId: t3, content: [] });
  const dead = blk({ position: 'a2', type: 'link_to_page', refPageId: ghost, content: [] });
  save(ctx, page, [a, l, dead]);
  assert.deepEqual(links(a.id), [
    { target: t1, kind: 'mention', src: page },
    { target: t2, kind: 'text_link', src: page },
  ].sort((x, y) => (x.kind < y.kind ? -1 : x.kind > y.kind ? 1 : x.target < y.target ? -1 : 1)));
  assert.deepEqual(links(l.id), [{ target: t3, kind: 'link_to_page', src: page }]);
  assert.deepEqual(links(dead.id), []);
  assert.equal(listBlocks(ctx, page).find((x) => x.id === l.id)!.refPageId, t3);
  assert.equal(listBlocks(ctx, page).find((x) => x.id === dead.id)!.refPageId, null);

  // edit the mention out: its row goes, the text link stays
  save(ctx, page, [{ ...a, content: [{ type: 'link', href: `notesapp://page/${t2}`, content: [t('see')] }] }]);
  assert.deepEqual(links(a.id), [{ target: t2, kind: 'text_link', src: page }]);
  // plain text: all links gone
  save(ctx, page, [{ ...a, content: [t('none')] }, { ...l, type: 'paragraph', refPageId: null }]);
  assert.deepEqual(links(a.id), []);
  assert.deepEqual(links(l.id), []);
});

test('links disappear with a deleted block', () => {
  const { ctx } = setup();
  const page = addPage(ctx);
  const target = addPage(ctx);
  const a = blk({ position: 'a0', content: [{ type: 'mention', pageId: target }] });
  save(ctx, page, [a]);
  assert.equal(ctx.db.prepare('select count(*) as c from page_links').get<{ c: number }>()!.c, 1);
  save(ctx, page, [], [a.id]);
  assert.equal(ctx.db.prepare('select count(*) as c from page_links').get<{ c: number }>()!.c, 0);
});

test('files: block_files follows props.fileId; unknown or non-string ids are skipped', () => {
  const { ctx } = setup();
  const page = addPage(ctx);
  const f1 = addFile(ctx);
  const f2 = addFile(ctx);
  const files = (id: string) =>
    ctx.db.prepare('select file_id from block_files where block_id = ?').all<{ file_id: string }>(id).map((r) => r.file_id);

  const img = blk({ position: 'a0', type: 'image', props: { fileId: f1 }, content: [] });
  const ghost = blk({ position: 'a1', type: 'image', props: { fileId: uuidv7() }, content: [] });
  const num = blk({ position: 'a2', type: 'image', props: { fileId: 5 }, content: [] });
  save(ctx, page, [img, ghost, num]);
  assert.deepEqual(files(img.id), [f1]);
  assert.deepEqual(files(ghost.id), []);
  assert.deepEqual(files(num.id), []);

  save(ctx, page, [{ ...img, props: { fileId: f2 } }]);
  assert.deepEqual(files(img.id), [f2]);
  save(ctx, page, [{ ...img, props: {} }]);
  assert.deepEqual(files(img.id), []);
  save(ctx, page, [{ ...img, props: { fileId: f1 } }]);
  save(ctx, page, [], [img.id]);
  assert.equal(ctx.db.prepare('select count(*) as c from block_files').get<{ c: number }>()!.c, 0);
});

test('sub-page seam: deleting a child_page block is not applied and is reported', () => {
  const { ctx } = setup();
  const page = addPage(ctx);
  const sub = addPage(ctx, { parentId: page });
  const cp = addChildPageBlock(ctx, page, sub);
  const para = blk({ position: 'a1' });
  save(ctx, page, [para]);
  const r = save(ctx, page, [], [cp, para.id]);
  assert.deepEqual(r.trashRequested, [sub]);
  assert.deepEqual(r.restoreRequested, []);
  assert.deepEqual(listBlocks(ctx, page).map((x) => x.id), [cp], 'the paragraph went, the sub-page block stayed');
  assert.equal(ctx.db.prepare('select trashed_at from pages where id = ?').get<{ trashed_at: string | null }>(sub)!.trashed_at, null, 'nothing was trashed here');
  assert.deepEqual(r.changes.bodies[0].blockIds, [para.id]);

  // only the child_page delete: nothing changed, no revision bump, request still reported
  const rev = revision(ctx, page);
  const r2 = save(ctx, page, [], [cp]);
  assert.deepEqual(r2.trashRequested, [sub]);
  assert.equal(r2.revision, rev);
  assert.equal(revision(ctx, page), rev);
  assert.deepEqual(r2.changes.bodies, []);
});

test('sub-page seam: a child_page block under a deleted block survives and is reported', () => {
  const { ctx } = setup();
  const page = addPage(ctx);
  const sub = addPage(ctx, { parentId: page });
  const toggle = blk({ position: 'a0', type: 'toggle' });
  save(ctx, page, [toggle]);
  const cp = addChildPageBlock(ctx, page, sub);
  ctx.db.prepare('update blocks set parent_block_id = ? where id = ?').run(toggle.id, cp);
  const r = save(ctx, page, [], [toggle.id]);
  assert.deepEqual(r.trashRequested, [sub]);
  const left = ctx.db.prepare('select id, parent_block_id from blocks where page_id = ?').all<{ id: string; parent_block_id: string | null }>(page);
  assert.deepEqual(left, [{ id: cp, parent_block_id: null }]);
});

test('sub-page seam: upserting a child_page block only moves it; restore is requested for a trashed page', () => {
  const { ctx } = setup();
  const page = addPage(ctx);
  const sub = addPage(ctx, { parentId: page });
  const cp = addChildPageBlock(ctx, page, sub, 'a0');
  const para = blk({ position: 'a1' });
  save(ctx, page, [para]);

  // moving it (position and parent) is fine
  const r = save(ctx, page, [{ id: cp, parentBlockId: para.id, type: 'child_page', props: {}, content: [], refPageId: sub, position: 'a5' }]);
  assert.deepEqual(r.restoreRequested, []);
  const row = ctx.db.prepare('select parent_block_id, position, ref_page_id from blocks where id = ?').get<{ parent_block_id: string | null; position: string; ref_page_id: string | null }>(cp)!;
  assert.deepEqual(row, { parent_block_id: para.id, position: 'a5', ref_page_id: sub });

  // another page, or none, is refused
  const other = addPage(ctx);
  const same = { id: cp, parentBlockId: null, type: 'child_page' as const, props: {}, content: [], position: 'a5' };
  refused('invalid', () => save(ctx, page, [{ ...same, refPageId: other }]));
  refused('invalid', () => save(ctx, page, [{ ...same, refPageId: null }]));
  refused('invalid', () => save(ctx, page, [{ ...same }]));
  // turning it into a paragraph (or a paragraph into a sub-page) is refused
  refused('invalid', () => save(ctx, page, [{ ...same, type: 'paragraph', refPageId: sub }]));
  refused('invalid', () => save(ctx, page, [{ ...blk({ position: 'a9' }), id: para.id, type: 'child_page', refPageId: sub }]));

  // trashed sub-page: restore requested, nothing restored here
  ctx.db.prepare("update pages set trashed_at = ?, trashed_root_id = id where id = ?").run(T0, sub);
  const r2 = save(ctx, page, [{ ...same, refPageId: sub, position: 'a6' }]);
  assert.deepEqual(r2.restoreRequested, [sub]);
  assert.deepEqual(r2.trashRequested, []);
  assert.equal(ctx.db.prepare('select trashed_at from pages where id = ?').get<{ trashed_at: string | null }>(sub)!.trashed_at, T0);
});

test('hidden child_page blocks are not listed and not deleted by a save that does not mention them', () => {
  const { ctx } = setup();
  const page = addPage(ctx);
  const sub = addPage(ctx, { parentId: page });
  const cp = addChildPageBlock(ctx, page, sub, 'a1');
  const nullRef = uuidv7();
  ctx.db.prepare("insert into blocks (id, page_id, type, ref_page_id, position, created_at, updated_at) values (?, ?, 'child_page', null, 'a2', ?, ?)").run(nullRef, page, T0, T0);
  const para = blk({ position: 'a0' });
  save(ctx, page, [para]);
  assert.deepEqual(listBlocks(ctx, page).map((x) => x.id), [para.id, cp], 'visible while the sub-page is live; null ref hidden');

  ctx.db.prepare("update pages set trashed_at = ?, trashed_root_id = id where id = ?").run(T0, sub);
  assert.deepEqual(listBlocks(ctx, page).map((x) => x.id), [para.id], 'hidden while trashed');

  // the editor never saw the hidden block, so a save of the other blocks leaves it alone
  save(ctx, page, [{ ...para, content: [t('edited')] }], []);
  const ids = ctx.db.prepare('select id from blocks where page_id = ?').all<{ id: string }>(page).map((r) => r.id);
  assert.ok(ids.includes(cp) && ids.includes(nullRef));

  ctx.db.prepare('update pages set trashed_at = null, trashed_root_id = null where id = ?').run(sub);
  assert.deepEqual(listBlocks(ctx, page).map((x) => x.id), [para.id, cp], 'back after restore');
});

test('moveBlocksToPage: nested blocks go along, top level at the end of the target in order', () => {
  const { ctx, setClock } = setup();
  const src = addPage(ctx);
  const dst = addPage(ctx);
  const target = addPage(ctx);
  const mention = blk({ position: 'a0', content: [{ type: 'mention', pageId: target }] });
  const a = blk({ position: 'a1' });
  const a1 = blk({ position: 'a0', parentBlockId: a.id });
  const a11 = blk({ position: 'a0', parentBlockId: a1.id });
  const b = blk({ position: 'a2', content: [t('movedtext')] });
  const stay = blk({ position: 'a3' });
  save(ctx, src, [mention, a, a1, a11, b, stay]);
  const d1 = blk({ position: 'a0' });
  const d2 = blk({ position: 'a1' });
  save(ctx, dst, [d1, d2]);
  const srcRev = revision(ctx, src);
  const dstRev = revision(ctx, dst);

  setClock(T1);
  // b listed before a; a11 listed along with its ancestor a; b listed twice
  const r = moveBlocksToPage(ctx, { blockIds: [b.id, a.id, a11.id, mention.id, b.id], targetPageId: dst });
  assert.equal(revision(ctx, src), srcRev + 1);
  assert.equal(revision(ctx, dst), dstRev + 1);
  assert.equal(r.changes.bodies.length, 2);
  const [bs, bd] = r.changes.bodies;
  assert.equal(bs.pageId, src);
  assert.equal(bs.revision, srcRev + 1);
  assert.equal(bd.pageId, dst);
  assert.equal(bd.revision, dstRev + 1);
  const all = [mention.id, a.id, a1.id, a11.id, b.id].sort();
  assert.deepEqual([...bs.blockIds].sort(), all);
  assert.deepEqual([...bd.blockIds].sort(), all);

  assert.deepEqual(listBlocks(ctx, src).map((x) => x.id), [stay.id]);
  const moved = listBlocks(ctx, dst);
  assert.deepEqual(moved.map((x) => x.id), [d1.id, d2.id, b.id, a.id, a1.id, a11.id, mention.id]);
  for (const x of moved) assert.equal(x.pageId, dst);
  assert.equal(moved.find((x) => x.id === a1.id)!.parentBlockId, a.id);
  assert.equal(moved.find((x) => x.id === a11.id)!.parentBlockId, a1.id);
  assert.equal(moved.find((x) => x.id === b.id)!.parentBlockId, null);
  assert.equal(moved.find((x) => x.id === mention.id)!.parentBlockId, null);
  assert.equal(moved.find((x) => x.id === a.id)!.updatedAt, T1);

  const link = ctx.db.prepare('select source_page_id from page_links where source_block_id = ?').get<{ source_page_id: string }>(mention.id)!;
  assert.equal(link.source_page_id, dst);
  assert.equal(ftsHits(ctx, 'movedtext'), 1, 'search text still there');
});

test('moveBlocksToPage into an empty page, and refusals', () => {
  const { ctx } = setup();
  const src = addPage(ctx);
  const dst = addPage(ctx);
  const other = addPage(ctx);
  const a = blk({ position: 'a0' });
  const o = blk({ position: 'a0' });
  save(ctx, src, [a]);
  save(ctx, other, [o]);

  refused('invalid', () => moveBlocksToPage(ctx, { blockIds: [a.id, o.id], targetPageId: dst }));
  refused('not_found', () => moveBlocksToPage(ctx, { blockIds: [uuidv7()], targetPageId: dst }));
  refused('not_found', () => moveBlocksToPage(ctx, { blockIds: [a.id], targetPageId: uuidv7() }));
  refused('invalid', () => moveBlocksToPage(ctx, { blockIds: [a.id], targetPageId: src }));
  const trashed = addPage(ctx, { trashed: true });
  refused('target_trashed', () => moveBlocksToPage(ctx, { blockIds: [a.id], targetPageId: trashed }));
  const locked = addPage(ctx, { locked: true });
  refused('locked', () => moveBlocksToPage(ctx, { blockIds: [a.id], targetPageId: locked }));
  assert.deepEqual(listBlocks(ctx, src).map((x) => x.id), [a.id], 'nothing moved after refusals');
  assert.equal(revision(ctx, src), 1);

  assert.deepEqual(moveBlocksToPage(ctx, { blockIds: [], targetPageId: dst }).changes.bodies, []);
  moveBlocksToPage(ctx, { blockIds: [a.id], targetPageId: dst });
  assert.deepEqual(listBlocks(ctx, dst).map((x) => x.id), [a.id]);
  assert.equal(listBlocks(ctx, dst)[0].position, 'a0');
});

test('moveBlocksToPage refuses source pages that are locked or trashed', () => {
  const { ctx } = setup();
  const dst = addPage(ctx);
  const src = addPage(ctx);
  const a = blk({ position: 'a0' });
  save(ctx, src, [a]);
  ctx.db.prepare('update pages set is_locked = 1 where id = ?').run(src);
  refused('locked', () => moveBlocksToPage(ctx, { blockIds: [a.id], targetPageId: dst }));
  ctx.db.prepare("update pages set is_locked = 0, trashed_at = ?, trashed_root_id = id where id = ?").run(T0, src);
  refused('in_trash', () => moveBlocksToPage(ctx, { blockIds: [a.id], targetPageId: dst }));
});

test('moveBlocksToPage refuses a child_page block at any depth', () => {
  const { ctx } = setup();
  const src = addPage(ctx);
  const dst = addPage(ctx);
  const sub = addPage(ctx, { parentId: src });
  const holder = blk({ position: 'a0', type: 'toggle' });
  const plain = blk({ position: 'a1' });
  save(ctx, src, [holder, plain]);
  const cp = addChildPageBlock(ctx, src, sub);
  refused('invalid', () => moveBlocksToPage(ctx, { blockIds: [cp], targetPageId: dst }));
  refused('invalid', () => moveBlocksToPage(ctx, { blockIds: [plain.id, cp], targetPageId: dst }));
  ctx.db.prepare('update blocks set parent_block_id = ? where id = ?').run(holder.id, cp);
  refused('invalid', () => moveBlocksToPage(ctx, { blockIds: [holder.id], targetPageId: dst }));
  assert.equal(listBlocks(ctx, dst).length, 0);
  assert.equal(revision(ctx, dst), 0);
});
