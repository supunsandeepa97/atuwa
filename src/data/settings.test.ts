import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from './db.ts';
import type { Ctx } from './context.ts';
import { isDataError } from './errors.ts';
import { getSetting, setSetting } from './settings.ts';

test('settings: fallback, round trip of JSON values, overwrite, stored as JSON text', () => {
  const db = openDatabase(':memory:');
  const clock = { t: Date.parse('2026-11-29T10:00:00.000Z') };
  const ctx: Ctx = { db, now: () => new Date(clock.t), dataDir: null };

  assert.equal(getSetting(ctx, 'theme', 'light'), 'light');
  setSetting(ctx, 'theme', 'dark');
  assert.equal(getSetting(ctx, 'theme', 'light'), 'dark');

  setSetting(ctx, 'obj', { a: [1, 2, { b: null }], c: true });
  assert.deepEqual(getSetting(ctx, 'obj', {}), { a: [1, 2, { b: null }], c: true });
  setSetting(ctx, 'num', 0);
  assert.equal(getSetting(ctx, 'num', 5), 0, 'a stored falsy value is not the fallback');
  setSetting(ctx, 'nul', null);
  assert.equal(getSetting<string | null>(ctx, 'nul', 'x'), null);

  clock.t += 1000;
  setSetting(ctx, 'theme', 'sepia');
  assert.equal(getSetting(ctx, 'theme', 'light'), 'sepia');
  const row = db.prepare("select value, updated_at from settings where key = 'theme'").get<{ value: string; updated_at: string }>()!;
  assert.equal(row.value, '"sepia"');
  assert.equal(row.updated_at, '2026-11-29T10:00:01.000Z');
  assert.equal(db.prepare("select count(*) as c from settings where key = 'theme'").get<{ c: number }>()!.c, 1);
});

test('settings: a value that cannot be stored is refused as invalid', () => {
  const db = openDatabase(':memory:');
  const ctx: Ctx = { db, now: () => new Date(), dataDir: null };
  assert.throws(() => setSetting(ctx, 'k', undefined), (e) => isDataError(e, 'invalid'));
  assert.throws(() => setSetting(ctx, 'k', () => 1), (e) => isDataError(e, 'invalid'));
  const circular: any = {};
  circular.self = circular;
  assert.throws(() => setSetting(ctx, 'k', circular), (e) => isDataError(e, 'invalid'));
  assert.equal(getSetting(ctx, 'k', 'none'), 'none');
});
