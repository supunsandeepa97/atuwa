import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from './db.ts';
import type { Ctx } from './context.ts';
import { isDataError } from './errors.ts';
import {
  createPage,
  getPage,
  markOpened,
  updatePage,
  listChildren,
  movePage,
  duplicatePage,
  setFavourite,
  listFavourites,
  listRecent,
  pagePath,
} from './pages.ts';
import { trashPage } from './trash.ts';

interface Clock {
  t: number;
  ctx: Ctx;
}

function setup(): Clock {
  const clock: Clock = { t: Date.parse('2026-11-01T09:00:00.000Z'), ctx: undefined as unknown as Ctx };
  clock.ctx = { db: openDatabase(':memory:'), now: () => new Date(clock.t), dataDir: null };
  return clock;
}

function tick(c: Clock, ms = 1000): void {
  c.t += ms;
}

function throwsCode(fn: () => unknown, code: string): void {
  assert.throws(fn, (e: unknown) => isDataError(e, code as any), `expected ${code}`);
}

type Row = Record<string, any>;

function childBlocks(c: Clock, pageId: string): Row[] {
  return c.ctx.db
    .prepare("select * from blocks where page_id = ? and type = 'child_page' order by position, id")
    .all<Row>(pageId);
}

function addBlock(c: Clock, pageId: string, o: { id: string; type?: string; parent?: string | null; text?: string; position: string; ref?: string | null }): void {
  c.ctx.db
    .prepare(
      `insert into blocks (id, page_id, parent_block_id, type, props, content, plain_text, ref_page_id, position, created_at, updated_at)
       values (?, ?, ?, ?, '{}', '[]', ?, ?, ?, 'x', 'x')`,
    )
    .run(o.id, pageId, o.parent ?? null, o.type ?? 'paragraph', o.text ?? '', o.ref ?? null, o.position);
}

test('createPage: top level, default order, explicit position, bad position', () => {
  const c = setup();
  const a = createPage(c.ctx, { parentId: null, title: 'A' });
  const b = createPage(c.ctx, { parentId: null, title: 'B' });
  assert.equal(a.page.title, 'A');
  assert.equal(a.page.revision, 0);
  assert.equal(a.page.isFavourite, false);
  assert.equal(a.page.font, 'default');
  assert.equal(a.page.createdAt, '2026-11-01T09:00:00.000Z');
  assert.ok(a.page.position < b.page.position);
  assert.deepEqual(a.changes, { pages: [a.page.id], bodies: [], trash: false });
  const first = createPage(c.ctx, { parentId: null, title: 'First', position: 'Zz' });
  assert.deepEqual(listChildren(c.ctx, null).map((p) => p.title), ['First', 'A', 'B']);
  assert.equal(first.page.position, 'Zz');
  throwsCode(() => createPage(c.ctx, { parentId: null, position: 'a' }), 'invalid');
  throwsCode(() => createPage(c.ctx, { parentId: null, position: '' }), 'invalid');
  assert.equal(createPage(c.ctx, { parentId: null }).page.title, '');
});

test('createPage under a parent adds the sub-page block and bumps the revision', () => {
  const c = setup();
  const parent = createPage(c.ctx, { parentId: null, title: 'P' }).page;
  tick(c);
  const r1 = createPage(c.ctx, { parentId: parent.id, title: 'S1' });
  assert.equal(r1.changes.bodies.length, 1);
  assert.equal(r1.changes.bodies[0].pageId, parent.id);
  assert.equal(r1.changes.bodies[0].revision, 1);
  const blocks = childBlocks(c, parent.id);
  assert.equal(blocks.length, 1);
  assert.deepEqual(r1.changes.bodies[0].blockIds, [blocks[0].id]);
  assert.equal(blocks[0].ref_page_id, r1.page.id);
  assert.equal(blocks[0].parent_block_id, null);
  assert.equal(blocks[0].props, '{}');
  assert.equal(blocks[0].content, '[]');
  assert.equal(blocks[0].plain_text, '');
  const r2 = createPage(c.ctx, { parentId: parent.id, title: 'S2' });
  assert.equal(r2.changes.bodies[0].revision, 2);
  const after = getPage(c.ctx, parent.id);
  assert.equal(after.revision, 2);
  assert.equal(after.updatedAt, '2026-11-01T09:00:01.000Z');
  const bl = childBlocks(c, parent.id);
  assert.ok(bl[0].position < bl[1].position);
  assert.equal(bl[1].ref_page_id, r2.page.id);
  // the block goes after existing ordinary blocks too
  addBlock(c, parent.id, { id: 'zzz-para', position: 'b00' });
  createPage(c.ctx, { parentId: parent.id, title: 'S3' });
  const last = childBlocks(c, parent.id).at(-1)!;
  assert.ok(last.position > 'b00');
});

test('createPage refuses a missing or trashed parent', () => {
  const c = setup();
  throwsCode(() => createPage(c.ctx, { parentId: 'nope' }), 'not_found');
  const p = createPage(c.ctx, { parentId: null }).page;
  trashPage(c.ctx, p.id);
  throwsCode(() => createPage(c.ctx, { parentId: p.id }), 'target_trashed');
});

test('getPage, markOpened', () => {
  const c = setup();
  const p = createPage(c.ctx, { parentId: null, title: 'X' }).page;
  throwsCode(() => getPage(c.ctx, 'nope'), 'not_found');
  assert.equal(getPage(c.ctx, p.id).lastOpenedAt, null, 'getPage does not stamp');
  tick(c);
  markOpened(c.ctx, p.id);
  assert.equal(getPage(c.ctx, p.id).lastOpenedAt, '2026-11-01T09:00:01.000Z');
  throwsCode(() => markOpened(c.ctx, 'nope'), 'not_found');
});

test('updatePage: fields, icon exclusivity, trashed refusal, bad input', () => {
  const c = setup();
  const p = createPage(c.ctx, { parentId: null, title: 'X' }).page;
  c.ctx.db.prepare("insert into files (id, original_name, mime, size_bytes, sha256, rel_path, created_at) values ('f1','a.png','image/png',1,'h','a/f1.png','x')").run();
  c.ctx.db.prepare("insert into files (id, original_name, mime, size_bytes, sha256, rel_path, created_at) values ('f2','b.png','image/png',1,'h2','b/f2.png','x')").run();
  tick(c);
  const r = updatePage(c.ctx, { pageId: p.id, title: 'Y', font: 'serif', smallText: true, fullWidth: true, isLocked: true, iconEmoji: '😀', coverFileId: 'f2' });
  assert.equal(r.page.title, 'Y');
  assert.equal(r.page.font, 'serif');
  assert.equal(r.page.smallText, true);
  assert.equal(r.page.fullWidth, true);
  assert.equal(r.page.isLocked, true);
  assert.equal(r.page.iconEmoji, '😀');
  assert.equal(r.page.coverFileId, 'f2');
  assert.equal(r.page.updatedAt, '2026-11-01T09:00:01.000Z');
  assert.equal(r.page.revision, 0, 'revision belongs to the body');
  assert.deepEqual(r.changes.pages, [p.id]);

  const withFile = updatePage(c.ctx, { pageId: p.id, iconFileId: 'f1' }).page;
  assert.equal(withFile.iconFileId, 'f1');
  assert.equal(withFile.iconEmoji, null, 'a picture icon clears the emoji');
  const withEmoji = updatePage(c.ctx, { pageId: p.id, iconEmoji: '🔥' }).page;
  assert.equal(withEmoji.iconEmoji, '🔥');
  assert.equal(withEmoji.iconFileId, null, 'an emoji clears the picture icon');
  const cleared = updatePage(c.ctx, { pageId: p.id, iconEmoji: null, coverFileId: null }).page;
  assert.equal(cleared.iconEmoji, null);
  assert.equal(cleared.coverFileId, null);
  throwsCode(() => updatePage(c.ctx, { pageId: p.id, iconEmoji: 'a', iconFileId: 'f1' }), 'invalid');
  throwsCode(() => updatePage(c.ctx, { pageId: p.id, iconFileId: 'missing' }), 'invalid');
  throwsCode(() => updatePage(c.ctx, { pageId: p.id, font: 'comic' as any }), 'invalid');
  throwsCode(() => updatePage(c.ctx, { pageId: 'nope', title: 'z' }), 'not_found');
  assert.deepEqual(updatePage(c.ctx, { pageId: p.id }).changes.pages, [], 'nothing to change, nothing reported');

  trashPage(c.ctx, p.id);
  throwsCode(() => updatePage(c.ctx, { pageId: p.id, title: 'no' }), 'in_trash');
});

test('listChildren: ordered, leaves out trashed, hasChildren counts only live sub-pages', () => {
  const c = setup();
  const p = createPage(c.ctx, { parentId: null, title: 'P' }).page;
  const a = createPage(c.ctx, { parentId: p.id, title: 'A' }).page;
  const b = createPage(c.ctx, { parentId: p.id, title: 'B' }).page;
  const a1 = createPage(c.ctx, { parentId: a.id, title: 'A1' }).page;
  let kids = listChildren(c.ctx, p.id);
  assert.deepEqual(kids.map((k) => [k.title, k.hasChildren]), [['A', true], ['B', false]]);
  assert.equal(kids[0].parentId, p.id);
  trashPage(c.ctx, a1.id);
  kids = listChildren(c.ctx, p.id);
  assert.equal(kids[0].hasChildren, false, 'the only sub-page is in the trash');
  trashPage(c.ctx, b.id);
  assert.deepEqual(listChildren(c.ctx, p.id).map((k) => k.title), ['A']);
  assert.deepEqual(listChildren(c.ctx, null).map((k) => k.title), ['P']);
  assert.deepEqual(listChildren(c.ctx, a1.id), []);
});

test('listChildren sorts by (position, id) when positions tie', () => {
  const c = setup();
  const x = createPage(c.ctx, { parentId: null, title: 'x', position: 'a5' }).page;
  const y = createPage(c.ctx, { parentId: null, title: 'y', position: 'a5' }).page;
  assert.ok(x.id < y.id);
  assert.deepEqual(listChildren(c.ctx, null).map((k) => k.title), ['x', 'y']);
});

test('movePage: to another parent moves the block and bumps both revisions', () => {
  const c = setup();
  const p1 = createPage(c.ctx, { parentId: null, title: 'P1' }).page;
  const p2 = createPage(c.ctx, { parentId: null, title: 'P2' }).page;
  const s = createPage(c.ctx, { parentId: p1.id, title: 'S' }).page;
  const oldBlock = childBlocks(c, p1.id)[0];
  tick(c);
  const r = movePage(c.ctx, { pageId: s.id, newParentId: p2.id });
  assert.equal(r.page.parentId, p2.id);
  assert.equal(childBlocks(c, p1.id).length, 0);
  const nb = childBlocks(c, p2.id);
  assert.equal(nb.length, 1);
  assert.equal(nb[0].ref_page_id, s.id);
  assert.equal(getPage(c.ctx, p1.id).revision, 2);
  assert.equal(getPage(c.ctx, p2.id).revision, 1);
  assert.equal(getPage(c.ctx, p2.id).updatedAt, '2026-11-01T09:00:01.000Z');
  const bodies = Object.fromEntries(r.changes.bodies.map((b) => [b.pageId, b]));
  assert.equal(bodies[p1.id].revision, 2);
  assert.equal(bodies[p2.id].revision, 1);
  assert.deepEqual(bodies[p1.id].blockIds, [oldBlock.id]);
  assert.deepEqual(bodies[p2.id].blockIds, [nb[0].id]);
  assert.deepEqual(r.changes.pages, [s.id]);
});

test('movePage: to the top level removes the block; from the top level adds one', () => {
  const c = setup();
  const p = createPage(c.ctx, { parentId: null, title: 'P' }).page;
  const s = createPage(c.ctx, { parentId: p.id, title: 'S' }).page;
  const up = movePage(c.ctx, { pageId: s.id, newParentId: null });
  assert.equal(up.page.parentId, null);
  assert.equal(childBlocks(c, p.id).length, 0);
  assert.equal(getPage(c.ctx, p.id).revision, 2);
  assert.deepEqual(up.changes.bodies.map((b) => b.pageId), [p.id]);
  assert.ok(up.page.position > getPage(c.ctx, p.id).position, 'default position is the end');

  const down = movePage(c.ctx, { pageId: s.id, newParentId: p.id });
  assert.equal(childBlocks(c, p.id).length, 1);
  assert.equal(childBlocks(c, p.id)[0].ref_page_id, s.id);
  assert.equal(getPage(c.ctx, p.id).revision, 3);
  assert.deepEqual(down.changes.bodies.map((b) => b.pageId), [p.id]);
});

test('movePage: reorder inside the same parent leaves the block and revision alone', () => {
  const c = setup();
  const p = createPage(c.ctx, { parentId: null, title: 'P' }).page;
  const a = createPage(c.ctx, { parentId: p.id, title: 'A' }).page;
  createPage(c.ctx, { parentId: p.id, title: 'B' });
  const before = childBlocks(c, p.id).map((b) => ({ ...b }));
  const rev = getPage(c.ctx, p.id).revision;
  const r = movePage(c.ctx, { pageId: a.id, newParentId: p.id, position: 'Zz' });
  assert.equal(r.page.position, 'Zz');
  assert.deepEqual(r.changes.bodies, []);
  assert.equal(getPage(c.ctx, p.id).revision, rev);
  assert.deepEqual(childBlocks(c, p.id), before);
  assert.deepEqual(listChildren(c.ctx, p.id).map((k) => k.title), ['A', 'B']);
  // no position given: moves to the end
  movePage(c.ctx, { pageId: a.id, newParentId: p.id });
  assert.deepEqual(listChildren(c.ctx, p.id).map((k) => k.title), ['B', 'A']);
  throwsCode(() => movePage(c.ctx, { pageId: a.id, newParentId: p.id, position: 'bad!' }), 'invalid');
});

test('movePage: inside_itself, target_trashed, in_trash, not_found', () => {
  const c = setup();
  const a = createPage(c.ctx, { parentId: null, title: 'A' }).page;
  const b = createPage(c.ctx, { parentId: a.id, title: 'B' }).page;
  const d = createPage(c.ctx, { parentId: b.id, title: 'D' }).page;
  throwsCode(() => movePage(c.ctx, { pageId: a.id, newParentId: a.id }), 'inside_itself');
  throwsCode(() => movePage(c.ctx, { pageId: a.id, newParentId: b.id }), 'inside_itself');
  throwsCode(() => movePage(c.ctx, { pageId: a.id, newParentId: d.id }), 'inside_itself');
  // nothing changed
  assert.equal(getPage(c.ctx, a.id).parentId, null);
  assert.equal(getPage(c.ctx, d.id).revision, 0);

  const other = createPage(c.ctx, { parentId: null, title: 'O' }).page;
  trashPage(c.ctx, other.id);
  throwsCode(() => movePage(c.ctx, { pageId: b.id, newParentId: other.id }), 'target_trashed');
  trashPage(c.ctx, d.id);
  throwsCode(() => movePage(c.ctx, { pageId: d.id, newParentId: null }), 'in_trash');
  throwsCode(() => movePage(c.ctx, { pageId: 'nope', newParentId: null }), 'not_found');
  throwsCode(() => movePage(c.ctx, { pageId: b.id, newParentId: 'nope' }), 'not_found');
});

test('duplicatePage: nested sub-pages, remapped blocks, links, files, trashed sub-page skipped', () => {
  const c = setup();
  const db = c.ctx.db;
  const root = createPage(c.ctx, { parentId: null, title: 'Root' }).page;
  const other = createPage(c.ctx, { parentId: null, title: 'Other' }).page;
  const sub = createPage(c.ctx, { parentId: root.id, title: 'Sub' }).page;
  const deep = createPage(c.ctx, { parentId: sub.id, title: 'Deep' }).page;
  const gone = createPage(c.ctx, { parentId: root.id, title: 'Gone' }).page;
  trashPage(c.ctx, gone.id);
  const tail = createPage(c.ctx, { parentId: null, title: 'Tail' }).page;
  updatePage(c.ctx, { pageId: root.id, iconEmoji: '📘', font: 'mono' });
  setFavourite(c.ctx, { pageId: root.id, on: true });
  db.prepare("insert into files (id, original_name, mime, size_bytes, sha256, rel_path, created_at) values ('f1','a.png','image/png',1,'h','a/f1.png','x')").run();

  // a toggle with a nested paragraph, a mention of Other and of Deep, an image with a file
  addBlock(c, root.id, { id: 'tog', type: 'toggle', text: 'T', position: 'a0' });
  addBlock(c, root.id, { id: 'par', type: 'paragraph', parent: 'tog', text: 'inside', position: 'a0' });
  addBlock(c, root.id, { id: 'img', type: 'image', position: 'a1' });
  addBlock(c, sub.id, { id: 'subpar', text: 'in sub', position: 'a5' });
  db.prepare("insert into page_links values ('par', ?, ?, 'mention')").run(root.id, other.id);
  db.prepare("insert into page_links values ('par', ?, ?, 'mention')").run(root.id, deep.id);
  db.prepare("insert into page_links values ('subpar', ?, ?, 'text_link')").run(sub.id, root.id);
  db.prepare("insert into block_files values ('img', 'f1')").run();

  const origBlocks = db.prepare('select count(*) as n from blocks').get<{ n: number }>()!.n;
  tick(c);
  const r = duplicatePage(c.ctx, root.id);
  const copy = r.page;
  assert.equal(copy.title, 'Root (copy)');
  assert.equal(copy.parentId, null);
  assert.equal(copy.isFavourite, false);
  assert.equal(copy.favouritePosition, null);
  assert.equal(copy.revision, 0);
  assert.equal(copy.trashedAt, null);
  assert.equal(copy.iconEmoji, '📘');
  assert.equal(copy.font, 'mono');
  assert.equal(copy.createdAt, '2026-11-01T09:00:01.000Z');
  assert.ok(copy.position > root.position && copy.position < other.position);
  // right after the original, before the next top-level sibling
  const order = listChildren(c.ctx, null).map((p) => p.title);
  assert.deepEqual(order, ['Root', 'Root (copy)', 'Other', 'Tail']);
  assert.equal(r.changes.pages.length, 3, 'copy, copy of Sub, copy of Deep');

  // sub-pages copied, trashed one skipped
  const subCopy = listChildren(c.ctx, copy.id);
  assert.deepEqual(subCopy.map((p) => p.title), ['Sub']);
  assert.notEqual(subCopy[0].id, sub.id);
  const deepCopy = listChildren(c.ctx, subCopy[0].id);
  assert.deepEqual(deepCopy.map((p) => p.title), ['Deep']);
  assert.ok(![root.id, sub.id, deep.id, gone.id].includes(deepCopy[0].id));
  assert.equal(db.prepare("select count(*) as n from pages where title = 'Gone'").get<{ n: number }>()!.n, 1);

  // child_page blocks point at the copies; none for the trashed page
  const cb = childBlocks(c, copy.id);
  assert.equal(cb.length, 1);
  assert.equal(cb[0].ref_page_id, subCopy[0].id);
  assert.equal(childBlocks(c, subCopy[0].id)[0].ref_page_id, deepCopy[0].id);
  assert.equal(childBlocks(c, deepCopy[0].id).length, 0);

  // ordinary blocks: ids new, positions kept, parent remapped
  const copied = db.prepare("select * from blocks where page_id = ? and type <> 'child_page' order by position, seq").all<Row>(copy.id);
  assert.deepEqual(copied.map((b) => [b.type, b.position, b.plain_text]), [['toggle', 'a0', 'T'], ['paragraph', 'a0', 'inside'], ['image', 'a1', '']]);
  const tg = copied.find((b) => b.type === 'toggle')!;
  const pp = copied.find((b) => b.type === 'paragraph')!;
  assert.notEqual(tg.id, 'tog');
  assert.equal(pp.parent_block_id, tg.id);
  const subBlocks = db.prepare("select * from blocks where page_id = ? and type = 'paragraph'").all<Row>(subCopy[0].id);
  assert.deepEqual(subBlocks.map((b) => b.plain_text), ['in sub']);

  // links: new source block and page; same targets, even into the copied subtree
  const links = db.prepare('select * from page_links where source_block_id = ? order by target_page_id').all<Row>(pp.id);
  assert.deepEqual(links.map((l) => [l.source_page_id, l.target_page_id, l.kind]).sort(), [[copy.id, deep.id, 'mention'], [copy.id, other.id, 'mention']].sort());
  const subLink = db.prepare('select * from page_links where source_block_id = ?').all<Row>(subBlocks[0].id);
  assert.deepEqual(subLink.map((l) => [l.source_page_id, l.target_page_id]), [[subCopy[0].id, root.id]]);
  const img = copied.find((b) => b.type === 'image')!;
  assert.deepEqual(db.prepare('select file_id from block_files where block_id = ?').all<Row>(img.id).map((f) => f.file_id), ['f1']);

  // originals untouched; block count grew by the copied blocks + 2 sub-page blocks
  assert.equal(getPage(c.ctx, root.id).isFavourite, true);
  assert.equal(db.prepare('select count(*) as n from blocks').get<{ n: number }>()!.n, origBlocks + 3 + 1 + 2);
  assert.equal(db.prepare("select count(*) as n from page_links where source_block_id = 'par'").get<{ n: number }>()!.n, 2);
  void tail;
});

test('duplicatePage of a sub-page: block lands right after the original and the parent revision goes up', () => {
  const c = setup();
  const p = createPage(c.ctx, { parentId: null, title: 'P' }).page;
  const a = createPage(c.ctx, { parentId: p.id, title: 'A' }).page;
  createPage(c.ctx, { parentId: p.id, title: 'B' });
  const rev = getPage(c.ctx, p.id).revision;
  const r = duplicatePage(c.ctx, a.id);
  assert.equal(r.page.parentId, p.id);
  assert.deepEqual(listChildren(c.ctx, p.id).map((k) => k.title), ['A', 'A (copy)', 'B']);
  const blocks = childBlocks(c, p.id);
  assert.deepEqual(blocks.map((b) => b.ref_page_id), [a.id, r.page.id, blocks[2].ref_page_id]);
  assert.equal(blocks[2].ref_page_id, listChildren(c.ctx, p.id)[2].id);
  assert.equal(getPage(c.ctx, p.id).revision, rev + 1);
  assert.equal(r.changes.bodies.length, 1);
  assert.equal(r.changes.bodies[0].pageId, p.id);
  assert.deepEqual(r.changes.bodies[0].blockIds, [blocks[1].id]);
  trashPage(c.ctx, a.id);
  throwsCode(() => duplicatePage(c.ctx, a.id), 'in_trash');
  throwsCode(() => duplicatePage(c.ctx, 'nope'), 'not_found');
});

test('favourites: add, order, reorder, remove, trashed pages hidden but keep the flag', () => {
  const c = setup();
  const a = createPage(c.ctx, { parentId: null, title: 'A' }).page;
  const b = createPage(c.ctx, { parentId: null, title: 'B' }).page;
  const d = createPage(c.ctx, { parentId: null, title: 'D' }).page;
  const ra = setFavourite(c.ctx, { pageId: a.id, on: true });
  assert.equal(ra.page.isFavourite, true);
  assert.ok(ra.page.favouritePosition);
  assert.deepEqual(ra.changes.pages, [a.id]);
  setFavourite(c.ctx, { pageId: b.id, on: true });
  setFavourite(c.ctx, { pageId: d.id, on: true });
  assert.deepEqual(listFavourites(c.ctx).map((p) => p.title), ['A', 'B', 'D']);
  assert.equal(listFavourites(c.ctx)[0].isFavourite, true);
  setFavourite(c.ctx, { pageId: d.id, on: true, position: 'Zz' });
  assert.deepEqual(listFavourites(c.ctx).map((p) => p.title), ['D', 'A', 'B']);
  const keep = getPage(c.ctx, a.id).favouritePosition;
  assert.equal(setFavourite(c.ctx, { pageId: a.id, on: true }).page.favouritePosition, keep, 'turning on again keeps the place');
  const off = setFavourite(c.ctx, { pageId: a.id, on: false }).page;
  assert.equal(off.isFavourite, false);
  assert.equal(off.favouritePosition, null);
  trashPage(c.ctx, b.id);
  assert.deepEqual(listFavourites(c.ctx).map((p) => p.title), ['D']);
  assert.equal(getPage(c.ctx, b.id).isFavourite, true);
  throwsCode(() => setFavourite(c.ctx, { pageId: b.id, on: false }), 'in_trash');
  throwsCode(() => setFavourite(c.ctx, { pageId: 'nope', on: true }), 'not_found');
  throwsCode(() => setFavourite(c.ctx, { pageId: a.id, on: true, position: '!' }), 'invalid');
});

test('listRecent: newest first, limit, trashed and never-opened left out', () => {
  const c = setup();
  const ids = ['A', 'B', 'C', 'D'].map((t) => createPage(c.ctx, { parentId: null, title: t }).page.id);
  for (const id of [ids[0], ids[2], ids[1]]) {
    tick(c);
    markOpened(c.ctx, id);
  }
  assert.deepEqual(listRecent(c.ctx, 10).map((p) => p.title), ['B', 'C', 'A']);
  assert.deepEqual(listRecent(c.ctx, 2).map((p) => p.title), ['B', 'C']);
  assert.deepEqual(listRecent(c.ctx, 0), []);
  trashPage(c.ctx, ids[1]);
  assert.deepEqual(listRecent(c.ctx, 10).map((p) => p.title), ['C', 'A']);
});

test('pagePath: top to the page, works for a trashed page, not_found', () => {
  const c = setup();
  const a = createPage(c.ctx, { parentId: null, title: 'A' }).page;
  const b = createPage(c.ctx, { parentId: a.id, title: 'B' }).page;
  const d = createPage(c.ctx, { parentId: b.id, title: 'D' }).page;
  assert.deepEqual(pagePath(c.ctx, d.id).map((p) => p.title), ['A', 'B', 'D']);
  assert.deepEqual(pagePath(c.ctx, a.id).map((p) => p.title), ['A']);
  assert.equal(pagePath(c.ctx, d.id)[0].hasChildren, true);
  trashPage(c.ctx, b.id);
  assert.deepEqual(pagePath(c.ctx, d.id).map((p) => p.title), ['A', 'B', 'D'], 'trashed pages still have a path');
  assert.equal(pagePath(c.ctx, a.id)[0].hasChildren, false, 'but hasChildren ignores trashed sub-pages');
  throwsCode(() => pagePath(c.ctx, 'nope'), 'not_found');
});
