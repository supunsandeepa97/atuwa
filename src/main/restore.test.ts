import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { backupNow, listBackups } from '../data/backup.ts';
import type { Ctx } from '../data/context.ts';
import { openDatabase } from '../data/db.ts';
import { createPage } from '../data/pages.ts';
import { notesMissing, recoverNewest, restoreBackup, restoreMissingFiles } from './restore.ts';

function setup() {
  const dataDir = mkdtempSync(join(tmpdir(), 'notesapp-restore-'));
  let clock = Date.parse('2026-11-30T01:00:00Z');
  const ctx: Ctx = { db: openDatabase(join(dataDir, 'notes.db')), now: () => new Date((clock += 1000)), dataDir };
  const deps = {
    dataDir,
    listNames: () => listBackups(ctx).map((b) => b.name),
    backupNow: () => backupNow(ctx).path,
    closeDb: () => {
      ctx.db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
      ctx.db.close();
    },
    openDb: () => {
      ctx.db = openDatabase(join(dataDir, 'notes.db'));
    },
  };
  const titles = () => ctx.db.prepare('select title from pages order by title').all<{ title: string }>().map((r) => r.title);
  return { ctx, deps, dataDir, titles };
}

test('restore puts the backup in place and keeps a fresh backup of the current data', () => {
  const { ctx, deps, titles } = setup();
  createPage(ctx, { parentId: null, title: 'Before' });
  const first = backupNow(ctx);
  createPage(ctx, { parentId: null, title: 'After' });
  assert.deepEqual(titles(), ['After', 'Before']);

  const name = first.path.split(/[\\/]/).pop()!;
  const out = restoreBackup(deps, name);
  assert.deepEqual(titles(), ['Before']);
  // the safety backup holds the data as it was just before the restore
  const safetyName = out.safetyBackup.split(/[\\/]/).pop()!;
  restoreBackup(deps, safetyName);
  assert.deepEqual(titles(), ['After', 'Before']);
  ctx.db.close();
});

test('a damaged backup is refused and the current data stays', () => {
  const { ctx, deps, dataDir, titles } = setup();
  createPage(ctx, { parentId: null, title: 'Keep me' });
  backupNow(ctx);
  const bad = 'notes-20991231-235959.db';
  writeFileSync(join(dataDir, 'backups', bad), 'this is not a database at all, just text that is long enough'.repeat(100));
  const before = listBackups(ctx).length;
  assert.throws(() => restoreBackup(deps, bad));
  assert.deepEqual(titles(), ['Keep me']);
  assert.equal(listBackups(ctx).length, before); // no safety backup was needed: nothing was touched
  assert.ok(!readdirSync(dataDir).includes('notes.db.restoring'));
  ctx.db.close();
});

test('a name that is not in the list (a path) is refused', () => {
  const { ctx, deps, titles } = setup();
  assert.throws(() => restoreBackup(deps, '..\\..\\elsewhere.db'), /not in the list/);
  assert.throws(() => restoreBackup(deps, 'C:\\x\\notes-20260101-000000.db'), /not in the list/);
  assert.deepEqual(titles(), []);
  ctx.db.close();
});

test('a damaged notes file: the newest sound backup takes its place, without the old write-ahead log', () => {
  const { ctx, dataDir, titles } = setup();
  createPage(ctx, { parentId: null, title: 'Safe' });
  backupNow(ctx);
  ctx.db.close();
  const live = join(dataDir, 'notes.db');
  writeFileSync(live, 'garbage'.repeat(1000));
  writeFileSync(`${live}-wal`, 'old log');
  writeFileSync(join(dataDir, 'backups', 'notes-20991231-235959.db'), 'a newer copy that is damaged too'.repeat(100));
  assert.match(recoverNewest(dataDir, new Date('2026-12-01T10:00:00Z')) ?? '', /notes-20261130/);
  assert.ok(!existsSync(`${live}-wal`));
  assert.ok(readFileSync(join(dataDir, 'notes-damaged-20261201-100000.db'), 'utf8').startsWith('garbage'));
  assert.ok(existsSync(join(dataDir, 'notes-damaged-20261201-100000.db-wal')));
  ctx.db = openDatabase(live);
  assert.deepEqual(titles(), ['Safe']);
  ctx.db.close();
});

test('no notes file: missing only when there are copies; nothing changes when no copy is sound', () => {
  const { ctx, dataDir } = setup();
  ctx.db.close();
  const live = join(dataDir, 'notes.db');
  assert.equal(notesMissing(dataDir), false);
  rmSync(live);
  assert.equal(notesMissing(dataDir), false, 'a first start');
  mkdirSync(join(dataDir, 'backups'), { recursive: true });
  writeFileSync(join(dataDir, 'backups', 'notes-20260101-000000.db'), 'bad');
  assert.equal(notesMissing(dataDir), true);
  assert.equal(recoverNewest(dataDir, new Date()), null);
  assert.ok(!existsSync(live) && !existsSync(join(dataDir, 'notes.db.restoring')));
});

test('attached files missing from the live folder come back from the backup, and only into it', () => {
  const { ctx, dataDir } = setup();
  mkdirSync(join(dataDir, 'backups', 'files', 'ab'), { recursive: true });
  mkdirSync(join(dataDir, 'files', 'ab'), { recursive: true });
  writeFileSync(join(dataDir, 'backups', 'files', 'ab', 'a.png'), 'A');
  writeFileSync(join(dataDir, 'backups', 'files', 'ab', 'b.png'), 'old');
  writeFileSync(join(dataDir, 'files', 'ab', 'b.png'), 'mine');
  assert.equal(restoreMissingFiles(dataDir, ['files/ab/a.png', 'files/ab/b.png', 'files/ab/none.png', '../out.png']), 1);
  assert.equal(readFileSync(join(dataDir, 'files', 'ab', 'a.png'), 'utf8'), 'A');
  assert.equal(readFileSync(join(dataDir, 'files', 'ab', 'b.png'), 'utf8'), 'mine');
  ctx.db.close();
});
