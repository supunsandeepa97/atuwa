import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from './db.ts';
import type { Ctx } from './context.ts';
import { isDataError } from './errors.ts';
import { createPage, getPage, listChildren, setFavourite, movePage } from './pages.ts';
import { trashPage, listTrash, restorePage, deleteForever, purgeTrash } from './trash.ts';

interface Clock {
  t: number;
  ctx: Ctx;
}

function setup(): Clock {
  const clock: Clock = { t: Date.parse('2026-11-01T09:00:00.000Z'), ctx: undefined as unknown as Ctx };
  clock.ctx = { db: openDatabase(':memory:'), now: () => new Date(clock.t), dataDir: null };
  return clock;
}

const DAY = 86_400_000;

function throwsCode(fn: () => unknown, code: string): void {
  assert.throws(fn, (e: unknown) => isDataError(e, code as any), `expected ${code}`);
}

type Row = Record<string, any>;

function count(c: Clock, sql: string, ...p: any[]): number {
  return c.ctx.db.prepare(sql).get<{ n: number }>(...p)!.n;
}

function mk(c: Clock, parentId: string | null, title: string): string {
  return createPage(c.ctx, { parentId, title }).page.id;
}

test('trashPage: stamps the page and sub-pages, bumps the parent, hides the sub-page', () => {
  const c = setup();
  const top = mk(c, null, 'Top');
  const a = mk(c, top, 'A');
  const a1 = mk(c, a, 'A1');
  const a2 = mk(c, a1, 'A2');
  const b = mk(c, top, 'B');
  setFavourite(c.ctx, { pageId: a, on: true });
  c.t += 5000;
  const r = trashPage(c.ctx, a);
  assert.equal(r.count, 3);
  assert.equal(r.changes.trash, true);
  assert.deepEqual([...r.changes.pages].sort(), [a, a1, a2].sort());
  for (const id of [a, a1, a2]) {
    const p = getPage(c.ctx, id);
    assert.equal(p.trashedAt, '2026-11-01T09:00:05.000Z');
    assert.equal(p.trashedRootId, a);
  }
  assert.equal(getPage(c.ctx, b).trashedAt, null);
  assert.equal(getPage(c.ctx, a).isFavourite, true, 'favourite flag kept');
  // parent's revision: 2 sub-pages created = 2, trash = 3
  const parent = getPage(c.ctx, top);
  assert.equal(parent.revision, 3);
  assert.equal(parent.updatedAt, '2026-11-01T09:00:05.000Z');
  assert.equal(r.changes.bodies.length, 1);
  assert.equal(r.changes.bodies[0].pageId, top);
  assert.equal(r.changes.bodies[0].revision, 3);
  assert.equal(r.changes.bodies[0].blockIds.length, 1);
  assert.deepEqual(listChildren(c.ctx, top).map((p) => p.title), ['B']);
  // the sub-page's own block row stays (hidden by the block list, restored with the page)
  assert.equal(count(c, "select count(*) as n from blocks where type = 'child_page' and ref_page_id = ?", a), 1);
});

test('trashPage: top-level page has no parent body; trashing twice or a missing page fails', () => {
  const c = setup();
  const p = mk(c, null, 'P');
  const r = trashPage(c.ctx, p);
  assert.equal(r.count, 1);
  assert.deepEqual(r.changes.bodies, []);
  throwsCode(() => trashPage(c.ctx, p), 'in_trash');
  throwsCode(() => trashPage(c.ctx, 'nope'), 'not_found');
});

test('trashing a parent does not restamp a sub-page trashed earlier; restoring the parent leaves it in the trash', () => {
  const c = setup();
  const parent = mk(c, null, 'Parent');
  const early = mk(c, parent, 'Early');
  const earlyKid = mk(c, early, 'EarlyKid');
  const live = mk(c, parent, 'Live');
  c.t += DAY;
  trashPage(c.ctx, early);
  const earlyStamp = getPage(c.ctx, early).trashedAt;
  c.t += DAY;
  const r = trashPage(c.ctx, parent);
  assert.equal(r.count, 2, 'Parent and Live; Early and EarlyKid were already trashed');
  assert.equal(getPage(c.ctx, early).trashedAt, earlyStamp);
  assert.equal(getPage(c.ctx, early).trashedRootId, early);
  assert.equal(getPage(c.ctx, earlyKid).trashedRootId, early);
  assert.equal(getPage(c.ctx, live).trashedRootId, parent);
  assert.deepEqual(listTrash(c.ctx, {}).map((p) => p.id), [parent, early], 'only roots, newest first');

  const back = restorePage(c.ctx, parent);
  assert.equal(back.movedToTopLevel, false);
  assert.equal(back.page.trashedAt, null);
  assert.equal(getPage(c.ctx, live).trashedAt, null);
  assert.notEqual(getPage(c.ctx, early).trashedAt, null, 'stays in the trash');
  assert.notEqual(getPage(c.ctx, earlyKid).trashedAt, null);
  assert.deepEqual(listChildren(c.ctx, parent).map((p) => p.title), ['Live']);
  assert.deepEqual(listTrash(c.ctx, {}).map((p) => p.id), [early]);
  assert.deepEqual([...back.changes.pages].sort(), [parent, live].sort());
});

test('restorePage: parent untrashed gets its revision bumped and the block shows again', () => {
  const c = setup();
  const top = mk(c, null, 'Top');
  const a = mk(c, top, 'A');
  trashPage(c.ctx, a);
  assert.equal(getPage(c.ctx, top).revision, 2);
  const r = restorePage(c.ctx, a);
  assert.equal(r.movedToTopLevel, false);
  assert.equal(r.page.parentId, top);
  assert.equal(getPage(c.ctx, top).revision, 3);
  assert.deepEqual(r.changes.bodies.map((b) => [b.pageId, b.revision]), [[top, 3]]);
  assert.equal(r.changes.trash, true);
  assert.deepEqual(listChildren(c.ctx, top).map((p) => p.title), ['A']);
});

test('restorePage under a still-trashed parent goes to the top level', () => {
  const c = setup();
  const other = mk(c, null, 'Other');
  const top = mk(c, null, 'Top');
  const a = mk(c, top, 'A');
  const a1 = mk(c, a, 'A1');
  c.t += 1000;
  trashPage(c.ctx, a);
  c.t += 1000;
  trashPage(c.ctx, top);
  const topRev = getPage(c.ctx, top).revision;
  const r = restorePage(c.ctx, a);
  assert.equal(r.movedToTopLevel, true);
  assert.equal(r.page.parentId, null);
  assert.equal(r.page.trashedAt, null);
  assert.equal(getPage(c.ctx, a1).trashedAt, null, 'its own sub-pages come back with it');
  assert.equal(getPage(c.ctx, a1).parentId, a);
  assert.equal(count(c, "select count(*) as n from blocks where type = 'child_page' and ref_page_id = ?", a), 0, 'old block removed');
  assert.equal(getPage(c.ctx, top).revision, topRev);
  assert.equal(count(c, "select count(*) as n from blocks where type = 'child_page' and ref_page_id = ?", a1), 1);
  const tops = listChildren(c.ctx, null);
  assert.deepEqual(tops.map((p) => p.title), ['Other', 'A'], 'at the end of the top level');
  assert.ok(tops[1].position > tops[0].position);
  assert.notEqual(getPage(c.ctx, top).trashedAt, null);
  void other;
});

test('restorePage refuses pages that are not trash roots', () => {
  const c = setup();
  const top = mk(c, null, 'Top');
  const a = mk(c, top, 'A');
  throwsCode(() => restorePage(c.ctx, top), 'not_in_trash');
  trashPage(c.ctx, top);
  throwsCode(() => restorePage(c.ctx, a), 'not_in_trash'); // trashed with its parent, not directly
  throwsCode(() => restorePage(c.ctx, 'nope'), 'not_found');
});

test('listTrash: text filter, formerParentId filter, newest first, roots only', () => {
  const c = setup();
  const p = mk(c, null, 'Projects');
  const q = mk(c, null, 'Quotes');
  const alpha = mk(c, p, 'Alpha Plan');
  const beta = mk(c, p, 'beta plan');
  const gamma = mk(c, q, 'Gamma');
  const kid = mk(c, alpha, 'Kid');
  for (const id of [alpha, beta, gamma]) {
    c.t += 1000;
    trashPage(c.ctx, id);
  }
  const all = listTrash(c.ctx, {});
  assert.deepEqual(all.map((x) => x.title), ['Gamma', 'beta plan', 'Alpha Plan']);
  assert.ok(!all.some((x) => x.id === kid));
  assert.equal(all[0].trashedAt, '2026-11-01T09:00:03.000Z');
  assert.equal(all[0].parentId, q);
  assert.equal(all[2].hasChildren, false, 'its sub-page is trashed too');
  assert.deepEqual(listTrash(c.ctx, { text: 'PLAN' }).map((x) => x.title), ['beta plan', 'Alpha Plan']);
  assert.deepEqual(listTrash(c.ctx, { text: 'zzz' }), []);
  assert.deepEqual(listTrash(c.ctx, { formerParentId: p }).map((x) => x.title), ['beta plan', 'Alpha Plan']);
  assert.deepEqual(listTrash(c.ctx, { formerParentId: p, text: 'alpha' }).map((x) => x.title), ['Alpha Plan']);
  assert.deepEqual(listTrash(c.ctx, { formerParentId: 'nope' }), []);
});

test('deleteForever cascades: sub-pages, blocks, links, favourites', () => {
  const c = setup();
  const db = c.ctx.db;
  const keep = mk(c, null, 'Keep');
  const top = mk(c, null, 'Top');
  const a = mk(c, top, 'A');
  const a1 = mk(c, a, 'A1');
  db.prepare("insert into blocks (id, page_id, type, plain_text, position, created_at, updated_at) values ('b1', ?, 'paragraph', 'hi', 'a0', 'x', 'x')").run(a1);
  db.prepare("insert into blocks (id, page_id, type, plain_text, position, created_at, updated_at) values ('b2', ?, 'paragraph', 'hi', 'a0', 'x', 'x')").run(keep);
  db.prepare("insert into page_links values ('b2', ?, ?, 'mention')").run(keep, a1);
  throwsCode(() => deleteForever(c.ctx, a), 'not_in_trash');
  throwsCode(() => deleteForever(c.ctx, 'nope'), 'not_found');
  trashPage(c.ctx, a);
  const r = deleteForever(c.ctx, a);
  assert.equal(r.count, 2);
  assert.equal(r.changes.trash, true);
  assert.deepEqual([...r.changes.pages].sort(), [a, a1].sort());
  assert.equal(count(c, 'select count(*) as n from pages where id in (?, ?)', a, a1), 0);
  assert.equal(count(c, "select count(*) as n from blocks where id = 'b1'"), 0, 'blocks of deleted pages go');
  assert.equal(count(c, "select count(*) as n from blocks where type = 'child_page' and ref_page_id in (?, ?)", a, a1), 0, 'sub-page blocks go');
  assert.equal(count(c, 'select count(*) as n from page_links'), 0, 'links to deleted pages go');
  assert.equal(count(c, "select count(*) as n from blocks where id = 'b2'"), 1);
  assert.equal(count(c, 'select count(*) as n from pages'), 2);
  throwsCode(() => getPage(c.ctx, a1), 'not_found');
});

test('deleteForever of a sub-page that was trashed with its parent works too', () => {
  const c = setup();
  const top = mk(c, null, 'Top');
  const a = mk(c, top, 'A');
  trashPage(c.ctx, top);
  assert.equal(deleteForever(c.ctx, a).count, 1);
  assert.equal(count(c, 'select count(*) as n from pages'), 1);
});

test('purgeTrash: 29 days stays, 31 days goes (with sub-pages), default is 30', () => {
  const c = setup();
  const keepLive = mk(c, null, 'Live');
  const p = mk(c, null, 'P');
  const p1 = mk(c, p, 'P1');
  trashPage(c.ctx, p);
  c.t += 29 * DAY;
  assert.equal(purgeTrash(c.ctx).count, 0, 'at 29 days nothing goes');
  assert.equal(purgeTrash(c.ctx).changes.trash, false);
  assert.equal(count(c, 'select count(*) as n from pages'), 3);
  c.t += 2 * DAY; // 31 days
  const r = purgeTrash(c.ctx);
  assert.equal(r.count, 2);
  assert.equal(r.changes.trash, true);
  assert.deepEqual([...r.changes.pages].sort(), [p, p1].sort());
  assert.equal(count(c, 'select count(*) as n from pages'), 1);
  assert.equal(getPage(c.ctx, keepLive).title, 'Live');
});

test('purgeTrash: custom days, and a nested older root purges alone while its parent stays', () => {
  const c = setup();
  const parent = mk(c, null, 'Parent');
  const kid = mk(c, parent, 'Kid');
  trashPage(c.ctx, kid); // old
  c.t += 40 * DAY;
  trashPage(c.ctx, parent); // new
  assert.equal(purgeTrash(c.ctx).count, 1);
  assert.equal(count(c, 'select count(*) as n from pages'), 1);
  assert.equal(getPage(c.ctx, parent).trashedRootId, parent);
  c.t += 3 * DAY;
  assert.equal(purgeTrash(c.ctx, 5).count, 0);
  assert.equal(purgeTrash(c.ctx, 2).count, 1);
  assert.equal(count(c, 'select count(*) as n from pages'), 0);
});

test('restore after moving a page: trashed page keeps nothing stale; move refuses trashed target after restore cycle', () => {
  const c = setup();
  const p1 = mk(c, null, 'P1');
  const p2 = mk(c, null, 'P2');
  const s = mk(c, p1, 'S');
  movePage(c.ctx, { pageId: s, newParentId: p2 });
  trashPage(c.ctx, s);
  restorePage(c.ctx, s);
  assert.equal(getPage(c.ctx, s).parentId, p2);
  assert.deepEqual(listChildren(c.ctx, p2).map((p) => p.title), ['S']);
  assert.equal(count(c, "select count(*) as n from blocks where type = 'child_page' and ref_page_id = ? and page_id = ?", s, p2), 1);
});

test('deleting a page for good spares a sub-page that was put in the trash on its own before it', () => {
  const c = setup();
  const top = mk(c, null, 'Top');
  const mid = mk(c, top, 'Mid');
  const own = mk(c, mid, 'Trashed on its own');
  const below = mk(c, own, 'Below it');
  trashPage(c.ctx, own);
  trashPage(c.ctx, top);
  deleteForever(c.ctx, top);
  throwsCode(() => getPage(c.ctx, mid), 'not_found');
  assert.deepEqual(listTrash(c.ctx, {}).map((p) => p.id), [own]);
  restorePage(c.ctx, own);
  assert.deepEqual(listChildren(c.ctx, null).map((p) => p.id), [own]);
  assert.deepEqual(listChildren(c.ctx, own).map((p) => p.id), [below]);
});
