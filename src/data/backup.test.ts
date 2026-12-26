import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from './db.ts';
import type { Ctx } from './context.ts';
import { isDataError } from './errors.ts';
import { backupNow, listBackups } from './backup.ts';

const BASE = path.join(os.tmpdir(), 'notesapp-tests');

function setup() {
  fs.mkdirSync(BASE, { recursive: true });
  const dataDir = fs.mkdtempSync(path.join(BASE, 'backup-'));
  const db = openDatabase(path.join(dataDir, 'notes.db'));
  const clock = { t: Date.parse('2026-11-29T10:15:30.000Z') };
  const ctx: Ctx = { db, now: () => new Date(clock.t), dataDir };
  return { db, ctx, clock, dataDir };
}

test('backupNow writes a readable copy named from the clock, plus the files', () => {
  const { db, ctx, dataDir } = setup();
  db.prepare("insert into pages (id, title, position, created_at, updated_at) values ('p1', 'Backed up', 'a0', 'x', 'x')").run();
  fs.mkdirSync(path.join(dataDir, 'files', 'ab'), { recursive: true });
  fs.writeFileSync(path.join(dataDir, 'files', 'ab', 'one.png'), 'ONE');
  fs.mkdirSync(path.join(dataDir, 'files', '_unused'), { recursive: true });
  fs.writeFileSync(path.join(dataDir, 'files', '_unused', '20260101_x.png'), 'PARKED');

  const r = backupNow(ctx);
  assert.equal(r.path, path.join(dataDir, 'backups', 'notes-20261129-101530.db'));
  assert.equal(r.removed, 0);
  const copy = openDatabase(r.path);
  assert.equal(copy.prepare("select title from pages where id = 'p1'").get<{ title: string }>()!.title, 'Backed up');
  copy.close();

  assert.equal(fs.readFileSync(path.join(dataDir, 'backups', 'files', 'ab', 'one.png'), 'utf8'), 'ONE');
  assert.ok(!fs.existsSync(path.join(dataDir, 'backups', 'files', '_unused')), '_unused is not backed up');

  // a copy of the same size is left alone (files never change), a half-made one is written again
  fs.writeFileSync(path.join(dataDir, 'backups', 'files', 'ab', 'one.png'), 'OLD');
  fs.writeFileSync(path.join(dataDir, 'files', 'ab', 'half.png'), 'WHOLE');
  fs.writeFileSync(path.join(dataDir, 'backups', 'files', 'ab', 'half.png'), 'WH');
  fs.writeFileSync(path.join(dataDir, 'files', 'ab', 'two.png'), 'TWO');
  clock_advance(ctx, 1000);
  backupNow(ctx);
  assert.equal(fs.readFileSync(path.join(dataDir, 'backups', 'files', 'ab', 'one.png'), 'utf8'), 'OLD');
  assert.equal(fs.readFileSync(path.join(dataDir, 'backups', 'files', 'ab', 'half.png'), 'utf8'), 'WHOLE');
  assert.equal(fs.readFileSync(path.join(dataDir, 'backups', 'files', 'ab', 'two.png'), 'utf8'), 'TWO');
  db.close();
});

function clock_advance(ctx: Ctx, ms: number) {
  const t = ctx.now().getTime() + ms;
  ctx.now = () => new Date(t);
}

test('same second: -2, -3 are added; the backups folder itself is never listed as a backup', () => {
  const { db, ctx, dataDir } = setup();
  const a = backupNow(ctx);
  const b = backupNow(ctx);
  const c = backupNow(ctx);
  assert.deepEqual([a, b, c].map((r) => path.basename(r.path)), ['notes-20261129-101530.db', 'notes-20261129-101530-2.db', 'notes-20261129-101530-3.db']);
  assert.deepEqual(listBackups(ctx).map((x) => x.name), ['notes-20261129-101530-3.db', 'notes-20261129-101530-2.db', 'notes-20261129-101530.db']);
  fs.writeFileSync(path.join(dataDir, 'backups', 'notes.txt'), 'not a backup');
  assert.equal(listBackups(ctx).length, 3);
  db.close();
});

test('a quote in the folder name does not break VACUUM INTO', () => {
  fs.mkdirSync(BASE, { recursive: true });
  const dataDir = fs.mkdtempSync(path.join(BASE, "it's-"));
  const db = openDatabase(path.join(dataDir, 'notes.db'));
  const ctx: Ctx = { db, now: () => new Date('2026-11-29T00:00:00.000Z'), dataDir };
  const r = backupNow(ctx);
  assert.ok(fs.existsSync(r.path));
  db.close();
});

test('retention: keep = 2 removes the oldest; listBackups is newest first with sizes', () => {
  const { db, ctx, dataDir } = setup();
  const removed: number[] = [];
  const paths: string[] = [];
  for (let i = 0; i < 4; i += 1) {
    const r = backupNow(ctx, 2);
    removed.push(r.removed);
    paths.push(r.path);
    clock_advance(ctx, 1000);
  }
  assert.deepEqual(removed, [0, 0, 1, 1]);
  assert.ok(!fs.existsSync(paths[0]) && !fs.existsSync(paths[1]));
  assert.ok(fs.existsSync(paths[2]) && fs.existsSync(paths[3]));
  const list = listBackups(ctx);
  assert.deepEqual(list.map((x) => x.path), [paths[3], paths[2]]);
  assert.equal(list[0].name, 'notes-20261129-101533.db');
  assert.equal(list[0].createdAt, '2026-11-29T10:15:33.000Z');
  assert.ok(list[0].sizeBytes > 0);
  assert.ok(fs.existsSync(path.join(dataDir, 'notes.db')), 'the live database is never touched');
  db.close();
});

test('retention counts -2 copies in time order', () => {
  const { db, ctx } = setup();
  backupNow(ctx, 2); // 101530
  backupNow(ctx, 2); // 101530-2
  const r = backupNow(ctx, 2); // 101530-3 -> the plain 101530 is oldest
  assert.equal(r.removed, 1);
  assert.deepEqual(listBackups(ctx).map((x) => x.name), ['notes-20261129-101530-3.db', 'notes-20261129-101530-2.db']);
  db.close();
});

test('backup needs a data folder', () => {
  const db = openDatabase(':memory:');
  const ctx: Ctx = { db, now: () => new Date(), dataDir: null };
  assert.throws(() => backupNow(ctx), (e) => isDataError(e, 'invalid'));
  assert.throws(() => listBackups(ctx), (e) => isDataError(e, 'invalid'));
});

test('listBackups with no backups folder is empty', () => {
  const { db, ctx } = setup();
  assert.deepEqual(listBackups(ctx), []);
  db.close();
});

test('a copy kept from before an update is listed, but never counted or removed by the daily rotation', () => {
  const { db, ctx, dataDir } = setup();
  const backups = path.join(dataDir, 'backups');
  fs.mkdirSync(backups, { recursive: true });
  const kept = 'notes-before-migration-002-20261101-080000.db';
  fs.writeFileSync(path.join(backups, kept), 'x');
  backupNow(ctx, 1);
  backupNow(ctx, 1);
  const list = listBackups(ctx);
  assert.deepEqual(list.map((b) => [b.beforeUpdate, b.createdAt]), [[false, '2026-11-29T10:15:30.000Z'], [true, '2026-11-01T08:00:00.000Z']]);
  assert.equal(list[1]!.name, kept);
  db.close();
});

test('retention: many copies on one day do not push out the days before', () => {
  const { db, ctx } = setup();
  for (let day = 0; day < 4; day += 1) {
    backupNow(ctx, 14);
    clock_advance(ctx, 86_400_000);
  }
  for (let i = 0; i < 20; i += 1) {
    backupNow(ctx, 14);
    clock_advance(ctx, 1000);
  }
  const days = listBackups(ctx).map((b) => b.name.slice(6, 14));
  assert.deepEqual([...new Set(days)], ['20261203', '20261202', '20261201', '20261130', '20261129']);
  assert.equal(days.filter((d) => d === '20261203').length, 5, 'the newest few of a busy day');
  db.close();
});

test('an interrupted backup is never listed, and is cleaned up by the next one', () => {
  const { db, ctx, dataDir } = setup();
  const dir = path.join(dataDir, 'backups');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'notes-20261128-000000.db.partial'), 'half');
  assert.equal(listBackups(ctx).length, 0);
  backupNow(ctx);
  assert.equal(listBackups(ctx).length, 1);
  assert.ok(!fs.readdirSync(dir).some((n) => n.endsWith('.partial')));
  db.close();
});
