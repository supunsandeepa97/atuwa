import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from './db.ts';
import type { Ctx } from './context.ts';
import { isDataError } from './errors.ts';
import { getSession, removeWindow, saveTabs, saveWindow } from './session.ts';
import type { WindowState } from './types.ts';

function setup() {
  const db = openDatabase(':memory:');
  const ctx: Ctx = { db, now: () => new Date('2026-11-29T10:00:00.000Z'), dataDir: null };
  return { db, ctx };
}

const win = (id: string, position: number, extra: Partial<WindowState> = {}): WindowState => ({
  id,
  bounds: { x: 10, y: 20, width: 1000, height: 700 },
  sidebarWidth: 240,
  sidebarCollapsed: false,
  position,
  ...extra,
});

const tab = (id: string, position: number, pageId: string | null, extra: object = {}) => ({
  id, pageId, position, isActive: false, scrollTop: 0, history: [] as string[], ...extra,
});

test('empty session', () => {
  const { ctx } = setup();
  assert.deepEqual(getSession(ctx), { windows: [], tabs: [] });
});

test('saveWindow upserts; windows come back by position', () => {
  const { ctx } = setup();
  saveWindow(ctx, win('w2', 2));
  saveWindow(ctx, win('w1', 1, { bounds: { x: 0, y: 0, width: 800, height: 600, maximized: true }, sidebarCollapsed: true, sidebarWidth: 300 }));
  let s = getSession(ctx);
  assert.deepEqual(s.windows.map((w) => w.id), ['w1', 'w2']);
  assert.deepEqual(s.windows[0], win('w1', 1, { bounds: { x: 0, y: 0, width: 800, height: 600, maximized: true }, sidebarCollapsed: true, sidebarWidth: 300 }));

  saveWindow(ctx, win('w2', 0, { sidebarWidth: 999 }));
  s = getSession(ctx);
  assert.equal(s.windows.length, 2, 'update, not a second row');
  assert.deepEqual(s.windows.map((w) => w.id), ['w2', 'w1']);
  assert.equal(s.windows[0].sidebarWidth, 600, 'too wide is clamped to the table limit');
});

test('saveTabs replaces all tabs of that window only; history round-trips', () => {
  const { db, ctx } = setup();
  db.prepare("insert into pages (id, title, position, created_at, updated_at) values ('p1', 'One', 'a0', 'x', 'x')").run();
  db.prepare("insert into pages (id, title, position, created_at, updated_at) values ('p2', 'Two', 'a0', 'x', 'x')").run();
  saveWindow(ctx, win('w1', 1));
  saveWindow(ctx, win('w2', 2));
  saveTabs(ctx, { windowId: 'w1', tabs: [tab('t1', 0, 'p1', { isActive: true, scrollTop: 120, history: ['p2', 'p1'] }), tab('t2', 1, null)] });
  saveTabs(ctx, { windowId: 'w2', tabs: [tab('t9', 0, 'p2')] });

  let s = getSession(ctx);
  assert.deepEqual(s.tabs.map((t) => t.id), ['t1', 't2', 't9']);
  assert.deepEqual(s.tabs[0], { id: 't1', windowId: 'w1', pageId: 'p1', position: 0, isActive: true, scrollTop: 120, history: ['p2', 'p1'] });
  assert.equal(s.tabs[1].pageId, null);

  saveTabs(ctx, { windowId: 'w1', tabs: [tab('t3', 0, 'p2'), tab('t0', 1, 'p1')] });
  s = getSession(ctx);
  assert.deepEqual(s.tabs.filter((t) => t.windowId === 'w1').map((t) => t.id), ['t3', 't0']);
  assert.equal(s.tabs.filter((t) => t.windowId === 'w2').length, 1);

  saveTabs(ctx, { windowId: 'w1', tabs: [] });
  assert.equal(getSession(ctx).tabs.filter((t) => t.windowId === 'w1').length, 0);
});

test('saveTabs is all or nothing, and refuses an unknown window', () => {
  const { ctx } = setup();
  saveWindow(ctx, win('w1', 1));
  saveTabs(ctx, { windowId: 'w1', tabs: [tab('a', 0, null)] });
  // duplicate tab id inside one save: the whole save is rolled back
  assert.throws(() => saveTabs(ctx, { windowId: 'w1', tabs: [tab('b', 0, null), tab('b', 1, null)] }));
  assert.deepEqual(getSession(ctx).tabs.map((t) => t.id), ['a']);
  assert.throws(() => saveTabs(ctx, { windowId: 'nope', tabs: [] }), (e) => isDataError(e, 'not_found'));
});

test('removeWindow deletes its tabs; a deleted page leaves the tab with pageId null', () => {
  const { db, ctx } = setup();
  db.prepare("insert into pages (id, title, position, created_at, updated_at) values ('p1', 'One', 'a0', 'x', 'x')").run();
  saveWindow(ctx, win('w1', 1));
  saveWindow(ctx, win('w2', 2));
  saveTabs(ctx, { windowId: 'w1', tabs: [tab('t1', 0, 'p1')] });
  saveTabs(ctx, { windowId: 'w2', tabs: [tab('t2', 0, 'p1')] });
  db.prepare("delete from pages where id = 'p1'").run();
  assert.deepEqual(getSession(ctx).tabs.map((t) => [t.id, t.pageId]), [['t1', null], ['t2', null]]);
  removeWindow(ctx, 'w1');
  const s = getSession(ctx);
  assert.deepEqual(s.windows.map((w) => w.id), ['w2']);
  assert.deepEqual(s.tabs.map((t) => t.id), ['t2']);
  removeWindow(ctx, 'never-existed'); // no error
});

test('saveTabs with a page that no longer exists stores null instead of failing', () => {
  const { ctx } = setup();
  saveWindow(ctx, win('w1', 1));
  saveTabs(ctx, { windowId: 'w1', tabs: [tab('t1', 0, 'ghost-page')] });
  assert.equal(getSession(ctx).tabs[0].pageId, null);
});
