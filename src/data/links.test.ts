import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from './db.ts';
import type { Ctx } from './context.ts';
import { listBacklinks, pageLabel, suggestPages } from './links.ts';

function setup() {
  const db = openDatabase(':memory:');
  const ctx: Ctx = { db, now: () => new Date('2026-11-29T10:00:00.000Z'), dataDir: null };
  return { db, ctx };
}
type Db = ReturnType<typeof setup>['db'];

function page(db: Db, id: string, title: string, o: { parent?: string | null; trashed?: boolean; opened?: string | null; updated?: string } = {}) {
  const updated = o.updated ?? '2026-11-01T00:00:00.000Z';
  db.prepare(
    'insert into pages (id, parent_id, title, position, trashed_at, trashed_root_id, last_opened_at, created_at, updated_at) values (?, ?, ?, ?, ?, ?, ?, ?, ?)',
  ).run(id, o.parent ?? null, title, 'a0', o.trashed ? updated : null, o.trashed ? id : null, o.opened ?? null, updated, updated);
}

test('suggestPages: starts-with first, then contains, most recently opened first', () => {
  const { db, ctx } = setup();
  page(db, 'a', 'Budget plan', { opened: '2026-11-10T00:00:00.000Z' });
  page(db, 'b', 'My plan B', { opened: '2026-11-28T00:00:00.000Z' });
  page(db, 'c', 'Plan zero', { opened: '2026-11-05T00:00:00.000Z' });
  page(db, 'd', 'PLAN one', { opened: '2026-11-20T00:00:00.000Z' });
  page(db, 'e', 'Unrelated', { opened: '2026-11-29T00:00:00.000Z' });
  page(db, 'f', 'Plan trashed', { trashed: true, opened: '2026-11-29T00:00:00.000Z' });
  assert.deepEqual(suggestPages(ctx, { text: 'plan' }).map((p) => p.id), ['d', 'c', 'b', 'a']);
  assert.deepEqual(suggestPages(ctx, { text: '  PLAN ' }).map((p) => p.id), ['d', 'c', 'b', 'a']);
  assert.deepEqual(suggestPages(ctx, { text: 'plan', limit: 2 }).map((p) => p.id), ['d', 'c']);
  assert.deepEqual(suggestPages(ctx, { text: 'zzz' }), []);
});

test('suggestPages: empty text = recently opened, never-opened last; limit 10 by default', () => {
  const { db, ctx } = setup();
  page(db, 'never', 'Never opened');
  page(db, 'old', 'Old', { opened: '2026-10-01T00:00:00.000Z' });
  page(db, 'new', 'New', { opened: '2026-11-01T00:00:00.000Z' });
  page(db, 'gone', 'Gone', { trashed: true, opened: '2026-11-28T00:00:00.000Z' });
  assert.deepEqual(suggestPages(ctx, { text: '' }).map((p) => p.id), ['new', 'old', 'never']);
  for (let i = 0; i < 15; i += 1) page(db, `x${i}`, `Extra ${i}`);
  assert.equal(suggestPages(ctx, { text: '' }).length, 10);
});

test('suggestPages: non-ASCII case-insensitive; summary fields; hasChildren ignores trashed sub-pages', () => {
  const { db, ctx } = setup();
  page(db, 'p', 'Éclair', {});
  db.prepare("update pages set icon_emoji = '🍰', is_favourite = 1, favourite_position = 'a0' where id = 'p'").run();
  page(db, 'kid', 'Kid', { parent: 'p', trashed: true });
  page(db, 'q', 'Parent', {});
  page(db, 'qk', 'Live kid', { parent: 'q' });
  const [e] = suggestPages(ctx, { text: 'éCL' });
  assert.deepEqual(e, { id: 'p', parentId: null, title: 'Éclair', iconEmoji: '🍰', iconFileId: null, position: 'a0', isFavourite: true, hasChildren: false, kind: 'page', isRow: false });
  assert.equal(suggestPages(ctx, { text: 'parent' })[0].hasChildren, true);
  const kid = suggestPages(ctx, { text: 'live' })[0];
  assert.equal(kid.parentId, 'q');
});

test('listBacklinks: newest source page first, trashed sources left out, all kinds', () => {
  const { db, ctx } = setup();
  page(db, 'target', 'Target');
  page(db, 's1', 'Older source', { updated: '2026-11-01T00:00:00.000Z' });
  page(db, 's2', 'Newer source', { updated: '2026-11-20T00:00:00.000Z' });
  page(db, 's3', 'Trashed source', { trashed: true, updated: '2026-11-25T00:00:00.000Z' });
  page(db, 'other', 'Other target');
  let n = 0;
  const link = (src: string, target: string, kind: string) => {
    n += 1;
    const bid = `blk${n}`;
    db.prepare("insert into blocks (id, page_id, type, position, created_at, updated_at) values (?, ?, 'paragraph', 'a0', 'x', 'x')").run(bid, src);
    db.prepare('insert into page_links (source_block_id, source_page_id, target_page_id, kind) values (?, ?, ?, ?)').run(bid, src, target, kind);
    return bid;
  };
  const b1 = link('s1', 'target', 'mention');
  const b2 = link('s2', 'target', 'link_to_page');
  link('s3', 'target', 'text_link');
  link('s1', 'other', 'mention');
  assert.deepEqual(listBacklinks(ctx, 'target'), [
    { pageId: 's2', title: 'Newer source', blockId: b2, kind: 'link_to_page' },
    { pageId: 's1', title: 'Older source', blockId: b1, kind: 'mention' },
  ]);
  assert.deepEqual(listBacklinks(ctx, 'nobody'), []);
});

test('pageLabel: title, icon and trash state; null for a page that is gone; never stamps last_opened_at', () => {
  const { db, ctx } = setup();
  page(db, 'live', 'Live page');
  page(db, 'bin', 'Binned page', { trashed: true });
  assert.deepEqual(pageLabel(ctx, 'live'), { id: 'live', title: 'Live page', iconEmoji: null, trashed: false, isDatabase: false });
  assert.deepEqual(pageLabel(ctx, 'bin'), { id: 'bin', title: 'Binned page', iconEmoji: null, trashed: true, isDatabase: false });
  assert.equal(pageLabel(ctx, 'nope'), null);
  const opened = db.prepare('select last_opened_at as o from pages where id = ?').get<{ o: string | null }>('live');
  assert.equal(opened?.o ?? null, null);
});
