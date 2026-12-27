// Migration 002 on a phase 1 database file that holds pages, blocks, files, links and trash.
// The phase 1 file is built with migration 001 ONLY and raw SQL (not the data modules, which now
// expect phase 2 columns), so this is what a real phase 1 notes.db looks like before the upgrade.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCommands } from './commands.ts';
import { MIGRATIONS, openDatabase, pendingMigrations } from './db.ts';
import { openSqlite } from './sqlite.ts';
import type { Sqlite } from './sqlite.ts';
import { searchPages } from './search.ts';
import type { Ctx } from './context.ts';

const V1 = MIGRATIONS.filter((m) => m.version === 1);
const T = '2026-11-01T10:00:00.000Z';
const OLD = '2026-11-20T10:00:00.000Z';

function phase1File(dir: string): string {
  const file = join(dir, 'notes.db');
  const db = openDatabase(file, V1);
  const run = (sql: string, ...p: (string | number | null)[]) => db.prepare(sql).run(...p);
  // a tree: Home > Projects > Plan, plus a page in the trash with its sub-page
  run(`insert into pages (id, parent_id, title, position, icon_emoji, is_favourite, favourite_position, created_at, updated_at, last_opened_at, revision)
       values ('p-home', null, 'Home notes', 'a0', '🏠', 1, 'a0', ?, ?, ?, 3)`, T, T, T);
  run(`insert into pages (id, parent_id, title, position, created_at, updated_at, revision) values ('p-proj', 'p-home', 'Projects', 'a0', ?, ?, 1)`, T, T);
  run(`insert into pages (id, parent_id, title, position, font, small_text, created_at, updated_at) values ('p-plan', 'p-proj', 'Plan for Kandy', 'a0', 'serif', 1, ?, ?)`, T, T);
  run(`insert into pages (id, parent_id, title, position, trashed_at, trashed_root_id, created_at, updated_at) values ('p-old', null, 'Old ideas', 'a1', ?, 'p-old', ?, ?)`, OLD, T, T);
  run(`insert into pages (id, parent_id, title, position, trashed_at, trashed_root_id, created_at, updated_at) values ('p-old2', 'p-old', 'Older still', 'a0', ?, 'p-old', ?, ?)`, OLD, T, T);
  // a file and the blocks that use it
  run(`insert into files (id, original_name, mime, size_bytes, sha256, rel_path, created_at) values ('f-1', 'photo.png', 'image/png', 1234, 'abc', 'f-\\f-1.png', ?)`, T);
  run(`update pages set cover_file_id = 'f-1' where id = 'p-home'`);
  const block = (id: string, page: string, parent: string | null, type: string, props: string, content: string, plain: string, ref: string | null, pos: string) =>
    run(`insert into blocks (id, page_id, parent_block_id, type, props, content, plain_text, ref_page_id, position, created_at, updated_at) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id, page, parent, type, props, content, plain, ref, pos, T, T);
  block('b-1', 'p-home', null, 'heading', '{"level":1}', '[{"type":"text","text":"Welcome"}]', 'Welcome', null, 'a0');
  block('b-2', 'p-home', null, 'child_page', '{}', '[]', '', 'p-proj', 'a1');
  block('b-3', 'p-home', null, 'paragraph', '{}', '[{"type":"text","text":"see "},{"type":"mention","pageId":"p-plan"}]', 'see Plan for Kandy', null, 'a2');
  block('b-4', 'p-home', null, 'bulleted_list_item', '{}', '[{"type":"text","text":"tea estates in Nuwara Eliya"}]', 'tea estates in Nuwara Eliya', null, 'a3');
  block('b-5', 'p-home', 'b-4', 'paragraph', '{}', '[{"type":"text","text":"nested line"}]', 'nested line', null, 'a0');
  block('b-6', 'p-home', null, 'image', '{"fileId":"f-1","caption":""}', '[]', '', null, 'a4');
  block('b-7', 'p-proj', null, 'child_page', '{}', '[]', '', 'p-plan', 'a0');
  block('b-8', 'p-plan', null, 'to_do', '{"checked":true}', '[{"type":"text","text":"book the train"}]', 'book the train', null, 'a0');
  block('b-9', 'p-old', null, 'child_page', '{}', '[]', '', 'p-old2', 'a0');
  block('b-10', 'p-old2', null, 'paragraph', '{}', '[{"type":"text","text":"forgotten"}]', 'forgotten', null, 'a0');
  run(`insert into page_links (source_block_id, source_page_id, target_page_id, kind) values ('b-3', 'p-home', 'p-plan', 'mention')`);
  run(`insert into block_files (block_id, file_id) values ('b-6', 'f-1')`);
  run(`insert into settings (key, value, updated_at) values ('appearance.theme', '"dark"', ?)`, T);
  run(`insert into windows (id, bounds, sidebar_width, sidebar_collapsed, position, updated_at) values ('w-1', '{"x":0,"y":0,"width":900,"height":700}', 260, 0, 0, ?)`, T);
  run(`insert into tabs (id, window_id, page_id, position, is_active, scroll_top, history) values ('t-1', 'w-1', 'p-plan', 0, 1, 40, '["p-home"]')`);
  db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  db.close();
  return file;
}

const PHASE1_TABLES = ['pages', 'blocks', 'files', 'block_files', 'page_links', 'settings', 'windows', 'tabs'];

function snapshot(db: Sqlite): Record<string, unknown[]> {
  const out: Record<string, unknown[]> = {};
  for (const t of PHASE1_TABLES) {
    const rows = db.prepare(`select * from ${t} order by 1, 2`).all<Record<string, unknown>>();
    // the phase 2 columns on pages are checked separately
    out[t] = rows.map((r) => {
      const { kind: _k, data_source_id: _d, ...rest } = r;
      return rest;
    });
  }
  return out;
}

function ctxOf(db: Sqlite): Ctx {
  return { db, now: () => new Date('2026-12-01T09:00:00.000Z'), dataDir: null };
}

/** What the word index itself finds (the search command needs tables the old file does not have yet). */
function searches(db: Sqlite) {
  return ['Welcome', 'Kandy', 'Nuwara', 'train', 'nested', 'forgotten', 'Home'].map((text) => [
    ...db.prepare('select p.id from pages_fts join pages p on p.seq = pages_fts.rowid where pages_fts match ?').all<{ id: string }>(text).map((r) => r.id),
    ...db.prepare('select b.id from blocks_fts join blocks b on b.seq = blocks_fts.rowid where blocks_fts match ?').all<{ id: string }>(text).map((r) => r.id),
  ].sort());
}

test('migration 002 upgrades a phase 1 file with pages, blocks, files, links and trash, losing nothing', () => {
  const dir = mkdtempSync(join(tmpdir(), 'notesapp-migrate-'));
  try {
    const file = phase1File(dir);
    const before = openSqlite(file);
    before.exec('PRAGMA foreign_keys = ON');
    const snapBefore = snapshot(before);
    const searchBefore = searches(before);
    assert.deepEqual(pendingMigrations(before).map((m) => m.version), [2, 3, 4]);
    before.close();

    const backups = join(dir, 'backups');
    const db = openDatabase(file, MIGRATIONS, { backupDir: backups, now: () => new Date('2026-12-01T09:00:00.000Z') });
    assert.deepEqual(db.prepare('select version from schema_migrations order by version').all(), [{ version: 1 }, { version: 2 }, { version: 3 }, { version: 4 }]);
    assert.deepEqual(snapshot(db), snapBefore, 'every phase 1 row is still there, unchanged');
    assert.deepEqual(searches(db), searchBefore, 'search finds the same things');
    assert.ok(searchPages(ctxOf(db), { text: 'Kandy' }).length > 0);
    assert.deepEqual(db.prepare('pragma foreign_key_check').all(), [], 'no broken references');
    assert.equal(db.prepare('pragma integrity_check').get<{ integrity_check: string }>()!.integrity_check, 'ok');
    assert.deepEqual(
      db.prepare("select count(*) as c from pages where kind <> 'page' or data_source_id is not null").get(),
      { c: 0 },
      'old pages are plain pages, not rows',
    );
    // deleting a page for good still removes its sub-page block (the trigger was rebuilt)
    db.prepare("delete from pages where id = 'p-old'").run();
    assert.deepEqual(db.prepare("select count(*) as c from blocks where id in ('b-9', 'b-10')").get(), { c: 0 });
    db.close();

    // the safety copy holds the phase 1 file exactly as it was
    const names = readdirSync(backups);
    assert.deepEqual(names, ['notes-before-migration-002-20261201-090000.db']);
    const copy = openSqlite(join(backups, names[0]!));
    assert.deepEqual(copy.prepare('select version from schema_migrations').all(), [{ version: 1 }]);
    assert.deepEqual(snapshot(copy), snapBefore);
    copy.close();

    // opening again migrates nothing and writes no second copy
    const again = openDatabase(file, MIGRATIONS, { backupDir: backups });
    again.close();
    assert.equal(readdirSync(backups).length, 1);
  } finally {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      // still open after a failed check: Windows keeps the file, and the check's own error matters more
    }
  }
});

test('migration 004 upgrades the notes of 0.2, with a safety copy first', () => {
  const dir = mkdtempSync(join(tmpdir(), 'notesapp-migrate-'));
  const file = join(dir, 'notes.db');
  const backups = join(dir, 'backups');
  try {
    const old = openDatabase(file, MIGRATIONS.filter((m) => m.version <= 3));
    const { page } = createCommands(ctxOf(old))['page.create']({ parentId: null, title: 'From 0.2' });
    old.close();
    const db = openDatabase(file, MIGRATIONS, { backupDir: backups, now: () => new Date('2026-12-27T09:00:00.000Z') });
    const cmd = createCommands(ctxOf(db));
    assert.equal(cmd['page.get']({ pageId: page.id }).page.title, 'From 0.2');
    assert.deepEqual(cmd['history.list']({ pageId: page.id }), []);
    db.close();
    assert.deepEqual(readdirSync(backups), ['notes-before-migration-004-20261227-090000.db']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a brand-new database gets no safety copy', () => {
  const dir = mkdtempSync(join(tmpdir(), 'notesapp-migrate-'));
  try {
    const db = openDatabase(join(dir, 'notes.db'), MIGRATIONS, { backupDir: join(dir, 'backups') });
    db.close();
    assert.throws(() => readdirSync(join(dir, 'backups')), /ENOENT/);
  } finally {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      // still open after a failed check: Windows keeps the file, and the check's own error matters more
    }
  }
});

test('a database written by a newer app is refused, and left as it was', () => {
  const dir = mkdtempSync(join(tmpdir(), 'notesapp-migrate-'));
  try {
    const file = join(dir, 'notes.db');
    const db = openDatabase(file);
    db.prepare("insert into schema_migrations (version, name, applied_at) values (99, 'future', 'x')").run();
    db.close();
    assert.throws(() => openDatabase(file), /newer version of the app \(schema 99\)/);
    const raw = openSqlite(file);
    assert.deepEqual(raw.prepare('select max(version) as v from schema_migrations').get(), { v: 99 });
    raw.close();
  } finally {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      // still open after a failed check: Windows keeps the file, and the check's own error matters more
    }
  }
});

test('rows must sit directly in their own database (triggers)', () => {
  const db = openDatabase(':memory:');
  const run = (sql: string, ...p: (string | null)[]) => db.prepare(sql).run(...p);
  run(`insert into pages (id, parent_id, title, position, created_at, updated_at) values ('db1', null, 'Tasks', 'a0', ?, ?)`, T, T);
  run(`insert into pages (id, parent_id, title, position, created_at, updated_at) values ('db2', null, 'Other', 'a1', ?, ?)`, T, T);
  run(`insert into pages (id, parent_id, title, position, created_at, updated_at) values ('plain', null, 'Plain', 'a2', ?, ?)`, T, T);
  run(`insert into databases (page_id, created_at, updated_at) values ('db1', ?, ?)`, T, T);
  run(`insert into databases (page_id, created_at, updated_at) values ('db2', ?, ?)`, T, T);
  assert.deepEqual(db.prepare("select kind from pages where id = 'db1'").get(), { kind: 'database' });
  run(`insert into data_sources (id, database_id, position, created_at, updated_at) values ('ds1', 'db1', 'a0', ?, ?)`, T, T);
  run(`insert into data_sources (id, database_id, position, created_at, updated_at) values ('ds2', 'db2', 'a0', ?, ?)`, T, T);
  run(`insert into pages (id, parent_id, data_source_id, title, position, created_at, updated_at) values ('r1', 'db1', 'ds1', 'Row', 'a0', ?, ?)`, T, T);
  const bad = /must sit directly in its own database/;
  assert.throws(() => run(`insert into pages (id, parent_id, title, position, created_at, updated_at) values ('x', 'db1', 'no source', 'a1', ?, ?)`, T, T), bad);
  assert.throws(() => run(`insert into pages (id, parent_id, data_source_id, title, position, created_at, updated_at) values ('x', 'db1', 'ds2', 'wrong source', 'a1', ?, ?)`, T, T), bad);
  assert.throws(() => run(`insert into pages (id, parent_id, data_source_id, title, position, created_at, updated_at) values ('x', 'plain', 'ds1', 'outside', 'a1', ?, ?)`, T, T), bad);
  assert.throws(() => run(`update pages set parent_id = 'plain' where id = 'r1'`), bad);
  assert.throws(() => run(`update pages set parent_id = 'db1' where id = 'plain'`), bad);
  assert.throws(() => run(`insert into databases (page_id, created_at, updated_at) values ('db1', ?, ?)`, T, T)); // already one
  assert.throws(() => run(`update pages set data_source_id = null where id = 'r1'`), bad);
  // a page with something under it cannot become a database
  run(`insert into pages (id, parent_id, title, position, created_at, updated_at) values ('kid', 'plain', 'Kid', 'a0', ?, ?)`, T, T);
  assert.throws(() => run(`insert into databases (page_id, created_at, updated_at) values ('plain', ?, ?)`, T, T), /only an empty page/);
  db.close();
});
