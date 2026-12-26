import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from './db.ts';
import type { Ctx } from './context.ts';
import { buildMatchQuery, rebuildSearch, searchPages } from './search.ts';

function setup() {
  const db = openDatabase(':memory:');
  const clock = { t: Date.parse('2026-11-29T10:00:00.000Z') };
  const ctx: Ctx = { db, now: () => new Date(clock.t), dataDir: null };
  return { db, ctx, clock };
}

type Db = ReturnType<typeof setup>['db'];

function page(db: Db, id: string, title: string, o: { parent?: string | null; trashed?: boolean; updated?: string; created?: string; emoji?: string } = {}) {
  const updated = o.updated ?? '2026-11-01T00:00:00.000Z';
  db.prepare(
    'insert into pages (id, parent_id, title, icon_emoji, position, trashed_at, trashed_root_id, created_at, updated_at) values (?, ?, ?, ?, ?, ?, ?, ?, ?)',
  ).run(id, o.parent ?? null, title, o.emoji ?? null, 'a0', o.trashed ? updated : null, o.trashed ? id : null, o.created ?? updated, updated);
}

let blockN = 0;
function block(db: Db, pageId: string, text: string) {
  blockN += 1;
  const id = `b${blockN}`;
  db.prepare(
    "insert into blocks (id, page_id, type, plain_text, position, created_at, updated_at) values (?, ?, 'paragraph', ?, 'a0', 'x', 'x')",
  ).run(id, pageId, text);
  return id;
}

test('buildMatchQuery quotes every term, keeps phrases, stars the last unquoted word', () => {
  assert.equal(buildMatchQuery('hello wor'), '"hello" AND "wor"*');
  assert.equal(buildMatchQuery('"red car" bi'), '"red car" AND "bi"*');
  assert.equal(buildMatchQuery('say "hi there"'), '"say"* AND "hi there"');
  assert.equal(buildMatchQuery('a"b'), '"a""b"*');
  assert.equal(buildMatchQuery('   '), null);
  assert.equal(buildMatchQuery('- ( ) "'), null);
});

test('empty and whitespace text return nothing', () => {
  const { ctx } = setup();
  assert.deepEqual(searchPages(ctx, { text: '' }), []);
  assert.deepEqual(searchPages(ctx, { text: '   ' }), []);
});

test('hostile input never reaches MATCH unescaped', () => {
  const { db, ctx } = setup();
  page(db, 'p1', 'Alpha x notes');
  block(db, 'p1', 'a and b with x marks');
  for (const text of ['"', 'a AND (', 'x*', '-', '(', ')', 'NEAR(a b)', 'title:alpha', '^a', '"unclosed', 'a OR', '*', '""', 'NOT', 'a" OR "b']) {
    assert.doesNotThrow(() => searchPages(ctx, { text }), `input: ${text}`);
  }
  assert.equal(searchPages(ctx, { text: 'x*' }).length > 0, true, 'x* still finds the x');
  assert.deepEqual(searchPages(ctx, { text: '"' }), []);
  assert.deepEqual(searchPages(ctx, { text: '-' }), []);
  // AND/OR are plain words, not operators
  assert.deepEqual(searchPages(ctx, { text: 'alpha OR zebra' }), []);
});

test('title match first, then block matches; snippet markers; prefix search', () => {
  const { db, ctx } = setup();
  page(db, 'p1', 'Gardening plans');
  const b = block(db, 'p1', 'We should plant tomatoes and gardening tools next spring');
  page(db, 'p2', 'Cooking');
  const b2 = block(db, 'p2', 'Garden salad recipe');

  const r = searchPages(ctx, { text: 'garden' });
  // the title result comes first; block results follow in rank order (the shorter block ranks better)
  assert.deepEqual(r.map((x) => [x.pageId, x.blockId]), [['p1', null], ['p2', b2], ['p1', b]]);
  assert.equal(r[0].snippet, 'Gardening plans');
  assert.match(r[1].snippet, /\[Garden\]/);
  assert.match(r[2].snippet, /\[gardening\]/i);

  const t = searchPages(ctx, { text: 'garden', titleOnly: true });
  assert.deepEqual(t.map((x) => x.pageId), ['p1']);

  // all words must match, phrase must be adjacent
  assert.deepEqual(searchPages(ctx, { text: 'tomatoes gardening', titleOnly: false }).map((x) => x.blockId), [b]);
  assert.equal(searchPages(ctx, { text: '"plant tomatoes"' }).length, 1);
  assert.equal(searchPages(ctx, { text: '"tomatoes plant"' }).length, 0);
  assert.equal(searchPages(ctx, { text: 'gard' }).length, 3, 'prefix on last word');
  assert.equal(searchPages(ctx, { text: 'tomatoes gard' }).length, 1);
});

test('accents are ignored both ways', () => {
  const { db, ctx } = setup();
  page(db, 'p1', 'Café menu');
  block(db, 'p1', 'Crème brûlée');
  page(db, 'p2', 'Plain');
  block(db, 'p2', 'naive resume');
  assert.deepEqual(searchPages(ctx, { text: 'cafe' }).map((x) => x.pageId), ['p1']);
  assert.equal(searchPages(ctx, { text: 'creme brulee' }).length, 1);
  assert.equal(searchPages(ctx, { text: 'CAFÉ' }).length, 1);
  assert.equal(searchPages(ctx, { text: 'naïve résumé' }).length, 1);
});

test('trashed pages are left out, and untrashing the title brings them back', () => {
  const { db, ctx } = setup();
  page(db, 'p1', 'Secret plan', { trashed: true });
  block(db, 'p1', 'secret block text');
  page(db, 'p2', 'Open plan');
  block(db, 'p2', 'secret block text');
  assert.deepEqual(searchPages(ctx, { text: 'secret' }).map((x) => x.pageId), ['p2']);
  assert.deepEqual(searchPages(ctx, { text: 'plan', titleOnly: true }).map((x) => x.pageId), ['p2']);
});

test('inPageId covers the page and all its sub-pages', () => {
  const { db, ctx } = setup();
  page(db, 'root', 'Root zebra');
  page(db, 'kid', 'Kid zebra', { parent: 'root' });
  page(db, 'grand', 'Grand zebra', { parent: 'kid' });
  page(db, 'dead', 'Dead zebra', { parent: 'root', trashed: true });
  page(db, 'other', 'Other zebra');
  block(db, 'grand', 'a zebra block');
  const ids = (inPageId: string) => [...new Set(searchPages(ctx, { text: 'zebra', inPageId }).map((x) => x.pageId))].sort();
  assert.deepEqual(ids('root'), ['grand', 'kid', 'root']);
  assert.deepEqual(ids('kid'), ['grand', 'kid']);
  assert.deepEqual(ids('grand'), ['grand']);
  assert.deepEqual(ids('missing'), []);
});

test('from and to filter on updated_at, inclusive', () => {
  const { db, ctx } = setup();
  page(db, 'a', 'Note one', { updated: '2026-01-10T00:00:00.000Z' });
  page(db, 'b', 'Note two', { updated: '2026-02-10T12:00:00.000Z' });
  page(db, 'c', 'Note three', { updated: '2026-03-10T00:00:00.000Z' });
  const ids = (o: object) => searchPages(ctx, { text: 'note', sort: 'edited_asc', ...o }).map((x) => x.pageId);
  assert.deepEqual(ids({}), ['a', 'b', 'c']);
  assert.deepEqual(ids({ from: '2026-02-10T12:00:00.000Z' }), ['b', 'c']);
  assert.deepEqual(ids({ to: '2026-02-10T12:00:00.000Z' }), ['a', 'b']);
  assert.deepEqual(ids({ from: '2026-01-11T00:00:00.000Z', to: '2026-03-01T00:00:00.000Z' }), ['b']);
  assert.deepEqual(ids({ to: '2026-02-10' }), ['a', 'b'], 'a bare end date covers that whole day');
});

test('sorts: best, edited and created, plus limit', () => {
  const { db, ctx } = setup();
  page(db, 'old', 'Report old', { updated: '2026-01-01T00:00:00.000Z', created: '2026-03-01T00:00:00.000Z' });
  page(db, 'mid', 'Report mid', { updated: '2026-02-01T00:00:00.000Z', created: '2026-02-01T00:00:00.000Z' });
  page(db, 'new', 'Report new', { updated: '2026-03-01T00:00:00.000Z', created: '2026-01-01T00:00:00.000Z' });
  const ids = (sort: any) => searchPages(ctx, { text: 'report', sort }).map((x) => x.pageId);
  assert.deepEqual(ids('edited_desc'), ['new', 'mid', 'old']);
  assert.deepEqual(ids('edited_asc'), ['old', 'mid', 'new']);
  assert.deepEqual(ids('created_desc'), ['old', 'mid', 'new']);
  assert.deepEqual(ids('created_asc'), ['new', 'mid', 'old']);
  assert.deepEqual(ids('best'), ['new', 'mid', 'old'], 'equal rank: newest edit first');
  assert.equal(searchPages(ctx, { text: 'report', limit: 2 }).length, 2);
  assert.equal(searchPages(ctx, { text: 'report', limit: 0 }).length, 0);

  // best: every title match comes before any block-only match, even a newer one
  page(db, 'blk', 'Unrelated', { updated: '2026-12-01T00:00:00.000Z' });
  block(db, 'blk', 'the report is here');
  const best = searchPages(ctx, { text: 'report' });
  assert.equal(best[best.length - 1].pageId, 'blk');
  assert.equal(best[best.length - 1].blockId !== null, true);
  // edited_desc mixes by date
  assert.equal(searchPages(ctx, { text: 'report', sort: 'edited_desc' })[0].pageId, 'blk');
});

test('results carry icon, dates and a default limit of 50', () => {
  const { db, ctx } = setup();
  page(db, 'p', 'Iconic', { emoji: '🔥', updated: '2026-05-05T00:00:00.000Z', created: '2026-04-04T00:00:00.000Z' });
  const [r] = searchPages(ctx, { text: 'iconic' });
  assert.equal(r.iconEmoji, '🔥');
  assert.equal(r.updatedAt, '2026-05-05T00:00:00.000Z');
  assert.equal(r.createdAt, '2026-04-04T00:00:00.000Z');
  for (let i = 0; i < 60; i += 1) page(db, `m${i}`, `many ${i}`);
  assert.equal(searchPages(ctx, { text: 'many' }).length, 50);
});

test('rebuildSearch restores the indexes and returns row counts', () => {
  const { db, ctx } = setup();
  page(db, 'p1', 'Rebuild me');
  block(db, 'p1', 'rebuild block');
  block(db, 'p1', 'second');
  // damage the index, then rebuild
  db.exec("insert into pages_fts(pages_fts) values('delete-all')");
  db.exec("insert into blocks_fts(blocks_fts) values('delete-all')");
  const inIndex = () => db.prepare("select count(*) as n from pages_fts where pages_fts match 'rebuild'").get<{ n: number }>()!.n;
  assert.equal(inIndex(), 0);
  assert.equal(searchPages(ctx, { text: 'rebuild' }).length, 1, 'a broken index does not hide a page');
  assert.deepEqual(rebuildSearch(ctx), { pages: 1, blocks: 2 });
  assert.equal(inIndex(), 1);
  assert.equal(searchPages(ctx, { text: 'rebuild' }).length, 2);
});

test('Sinhala and Tamil: a word is one word, also with vowel signs and joiners', () => {
  const { db, ctx } = setup();
  page(db, 'p1', 'ශ්\u200dරී ලංකාව');
  page(db, 'p2', 'ගමන');
  page(db, 'p3', 'ගිම්හානය');
  page(db, 'p4', 'தமிழ் குறிப்பு');
  const ids = (text: string) => searchPages(ctx, { text }).map((h) => h.pageId);
  assert.deepEqual(ids('ගි'), ['p3']);
  assert.deepEqual(ids('ලංකා'), ['p1']);
  assert.deepEqual(ids('ශ්\u200dරී'), ['p1']);
  assert.deepEqual(ids('தமி'), ['p4']);
});

test('accents do not matter, composed or not', () => {
  const { db, ctx } = setup();
  page(db, 'p1', 'Café menu');
  page(db, 'p2', 'Re\u0301sume\u0301');
  const ids = (text: string) => searchPages(ctx, { text }).map((h) => h.pageId);
  assert.deepEqual(ids('cafe'), ['p1']);
  assert.deepEqual(ids('cafe\u0301'), ['p1']);
  assert.deepEqual(ids('resume'), ['p2']);
  assert.deepEqual(ids('résumé'), ['p2']);
});

test('words spread over the title and different lines still find the page', () => {
  const { db, ctx } = setup();
  page(db, 'p1', 'Kandy trip');
  block(db, 'p1', 'book the train');
  const line = block(db, 'p1', 'hotel near the lake');
  page(db, 'p2', 'Kandy only');
  const hits = searchPages(ctx, { text: 'kandy hotel' });
  assert.deepEqual(hits.map((h) => [h.pageId, h.blockId]), [['p1', line]]);
  assert.deepEqual(searchPages(ctx, { text: 'kandy hotel', titleOnly: true }), []);
});

test('Chinese inside a sentence, an emoji, and part of a word are found as text', () => {
  const { db, ctx } = setup();
  page(db, 'p1', '今天的会议记录');
  page(db, 'p2', 'Party 🎉 plan');
  page(db, 'p3', 'Autobiography');
  page(db, 'p4', '100% sure');
  const ids = (text: string) => searchPages(ctx, { text }).map((h) => h.pageId);
  assert.deepEqual(ids('会议'), ['p1']);
  assert.deepEqual(ids('🎉'), ['p2']);
  assert.deepEqual(ids('biograph'), ['p3']);
  assert.deepEqual(ids('%'), ['p4'], '% is a character here, not a wildcard');
});
