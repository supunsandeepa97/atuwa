import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase, migrate, tx } from './db.ts';
import { uuidv7, isId } from './ids.ts';
import { keyBetween, keysBetween, isOrderKey } from './order.ts';
import { DataError, fail, isDataError } from './errors.ts';
import { iso, isoDaysAgo } from './context.ts';
import { BLOCK_TYPES } from './types.ts';

test('database opens, migrates once, and has foreign keys on', () => {
  const db = openDatabase(':memory:');
  assert.deepEqual(db.prepare('select version from schema_migrations').all(), [{ version: 1 }, { version: 2 }, { version: 3 }, { version: 4 }]);
  assert.deepEqual(migrate(db), [], 'a second migrate does nothing');
  assert.equal(db.prepare('pragma foreign_keys').get<{ foreign_keys: number }>()!.foreign_keys, 1);
  const tables = db.prepare("select name from sqlite_master where type = 'table' and name not like '%_fts%' and name not like 'sqlite_%' order by name").all<{ name: string }>().map((r) => r.name);
  assert.deepEqual(tables, ['block_files', 'blocks', 'data_sources', 'databases', 'files', 'page_links', 'page_versions', 'pages', 'properties', 'property_values', 'schema_migrations', 'settings', 'tabs', 'version_files', 'views', 'windows']);
  db.close();
});

test('tx commits, rolls back, and nests', () => {
  const db = openDatabase(':memory:');
  const put = (k: string) => db.prepare("insert into settings (key, value, updated_at) values (?, '1', 'now')").run(k);
  const count = () => db.prepare('select count(*) as c from settings').get<{ c: number }>()!.c;

  tx(db, () => put('a'));
  assert.equal(count(), 1);

  assert.throws(() => tx(db, () => { put('b'); throw new Error('boom'); }), /boom/);
  assert.equal(count(), 1, 'outer rollback undoes the insert');

  tx(db, () => {
    put('c');
    assert.throws(() => tx(db, () => { put('d'); throw new Error('inner'); }), /inner/);
    put('e');
  });
  const keys = db.prepare('select key from settings order by key').all<{ key: string }>().map((r) => r.key);
  assert.deepEqual(keys, ['a', 'c', 'e'], 'inner rollback undoes only the inner work');

  assert.equal(tx(db, () => tx(db, () => 7)), 7);
  db.close();
});

test('uuidv7 ids are valid, unique and sort in the order they were made', () => {
  const ids: string[] = [];
  for (let i = 0; i < 20000; i += 1) ids.push(uuidv7());
  assert.ok(ids.every(isId));
  assert.equal(new Set(ids).size, ids.length);
  assert.deepEqual([...ids].sort(), ids, 'made order equals sorted order, even within one millisecond');
  assert.equal(ids[0][14], '7');
  const sameMs = [uuidv7(5_000_000_000_000), uuidv7(5_000_000_000_000), uuidv7(5_000_000_000_000)];
  assert.deepEqual([...sameMs].sort(), sameMs);
  assert.ok(uuidv7(1) > sameMs[2], 'the clock going backwards does not break ordering');
});

test('order keys: appending 10,000 times keeps keys short and sorted', () => {
  const keys = keysBetween(null, null, 10000);
  assert.equal(keys[0], 'a0');
  assert.deepEqual([...keys].sort(), keys);
  assert.ok(keys.every(isOrderKey));
  assert.ok(Math.max(...keys.map((k) => k.length)) <= 4, 'longest key: ' + Math.max(...keys.map((k) => k.length)));
});

test('order keys: prepending 10,000 times stays sorted', () => {
  const keys: string[] = [];
  let first: string | null = null;
  for (let i = 0; i < 10000; i += 1) {
    first = keyBetween(null, first);
    keys.unshift(first);
  }
  assert.deepEqual([...keys].sort(), keys);
  assert.ok(keys.every(isOrderKey));
});

test('order keys: 3,000 inserts at the same spot stay strictly between the neighbours', () => {
  const a = 'a0';
  let b = 'a1';
  const made: string[] = [];
  for (let i = 0; i < 3000; i += 1) {
    const k = keyBetween(a, b);
    assert.ok(a < k && k < b, `${a} < ${k} < ${b}`);
    assert.ok(isOrderKey(k));
    made.push(k);
    b = k; // always insert right after a
  }
  assert.equal(new Set(made).size, made.length);
  let lo = 'a0';
  for (let i = 0; i < 3000; i += 1) {
    const k = keyBetween(lo, 'a1');
    assert.ok(lo < k && k < 'a1');
    lo = k; // always insert right before a1
  }
});

test('order keys: random inserts match SQLite byte order', () => {
  const db = openDatabase(':memory:');
  db.exec('create temp table k (key text not null)');
  const list: string[] = [];
  let seed = 42;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
  for (let i = 0; i < 4000; i += 1) {
    const at = Math.floor(rnd() * (list.length + 1));
    const k = keyBetween(list[at - 1] ?? null, list[at] ?? null);
    list.splice(at, 0, k);
    db.prepare('insert into k (key) values (?)').run(k);
  }
  const fromSql = db.prepare('select key from k order by key').all<{ key: string }>().map((r) => r.key);
  assert.deepEqual(fromSql, list);
  assert.equal(new Set(list).size, list.length);
  db.close();
});

test('order keys: bad input is refused', () => {
  assert.throws(() => keyBetween('a1', 'a0'));
  assert.throws(() => keyBetween('a0', 'a0'));
  assert.throws(() => keyBetween('a00', null), /invalid/);
  assert.throws(() => keyBetween('!', null), /invalid/);
  assert.equal(isOrderKey('a0'), true);
  assert.equal(isOrderKey('a0V'), true);
  assert.equal(isOrderKey('a'), false);
  assert.equal(isOrderKey(''), false);
});

test('errors, clock helpers and the block type list', () => {
  assert.throws(() => fail('stale', 'changed'), (e: unknown) => isDataError(e, 'stale') && (e as DataError).message === 'changed');
  assert.equal(isDataError(new Error('x')), false);
  const ctx = { db: null as any, now: () => new Date('2026-11-29T10:00:00.000Z'), dataDir: null };
  assert.equal(iso(ctx), '2026-11-29T10:00:00.000Z');
  assert.equal(isoDaysAgo(ctx, 30), '2026-10-30T10:00:00.000Z');
  assert.equal(new Set(BLOCK_TYPES).size, BLOCK_TYPES.length);
  assert.ok(BLOCK_TYPES.includes('child_page'));
});
