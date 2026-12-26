import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from './db.ts';
import type { Ctx } from './context.ts';
import { isDataError } from './errors.ts';
import { filePath, getFile, importFile, sweepUnusedFiles } from './files.ts';
import { createCommands } from './commands.ts';

const BASE = path.join(os.tmpdir(), 'notesapp-tests');

function setup() {
  fs.mkdirSync(BASE, { recursive: true });
  const dataDir = fs.mkdtempSync(path.join(BASE, 'files-'));
  const db = openDatabase(':memory:');
  const clock = { t: Date.parse('2026-11-29T10:00:00.000Z') };
  const ctx: Ctx = { db, now: () => new Date(clock.t), dataDir };
  return { db, ctx, clock, dataDir };
}

const bytes = (s: string) => new TextEncoder().encode(s);

test('importFile stores bytes at files/<2 hex>/<id><ext> and records the row', () => {
  const { ctx, dataDir } = setup();
  const f = importFile(ctx, { bytes: bytes('hello'), name: 'Photo.PNG', mime: 'image/png' });
  const compact = f.id.replace(/-/g, '');
  assert.equal(f.relPath, `files/${compact.slice(-2)}/${f.id}.png`);
  assert.equal(f.originalName, 'Photo.PNG');
  assert.equal(f.mime, 'image/png');
  assert.equal(f.sizeBytes, 5);
  assert.equal(f.sha256, '2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824');
  assert.equal(f.createdAt, '2026-11-29T10:00:00.000Z');
  assert.equal(fs.readFileSync(path.join(dataDir, ...f.relPath.split('/')), 'utf8'), 'hello');
  assert.deepEqual(getFile(ctx, f.id), f);
  assert.equal(filePath(ctx, f.id), path.resolve(dataDir, ...f.relPath.split('/')));
});

test('extension rules', () => {
  const { ctx } = setup();
  const ext = (name: string, content: string) => importFile(ctx, { bytes: bytes(content), name, mime: 'x/y' }).relPath.replace(/^.*\/[0-9a-f-]{36}/, '');
  assert.equal(ext('a.tar.GZ', '1'), '.gz');
  assert.equal(ext('noext', '2'), '');
  assert.equal(ext('weird.verylongext1', '3'), '');
  assert.equal(ext('bad.p$g', '4'), '');
  assert.equal(ext('..\\..\\evil.TXT', '5'), '.txt');
  assert.equal(ext('.hidden', '6'), '');
});

test('same bytes: the existing row comes back and nothing is written', () => {
  const { db, ctx, dataDir } = setup();
  const a = importFile(ctx, { bytes: bytes('same'), name: 'one.txt', mime: 'text/plain' });
  const b = importFile(ctx, { bytes: bytes('same'), name: 'other.md', mime: 'text/markdown' });
  assert.deepEqual(b, a);
  assert.equal(db.prepare('select count(*) as c from files').get<{ c: number }>()!.c, 1);
  const all: string[] = [];
  const walk = (d: string) => fs.readdirSync(d, { withFileTypes: true }).forEach((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : all.push(e.name)));
  walk(path.join(dataDir, 'files'));
  assert.equal(all.length, 1);
});

test('no dataDir fails invalid; unknown id fails not_found; escaping rel_path refused', () => {
  const { db, ctx } = setup();
  const memory: Ctx = { ...ctx, dataDir: null };
  assert.throws(() => importFile(memory, { bytes: bytes('x'), name: 'a.txt', mime: 'text/plain' }), (e) => isDataError(e, 'invalid'));
  assert.throws(() => filePath(memory, 'x'), (e) => isDataError(e, 'invalid'));
  assert.throws(() => sweepUnusedFiles(memory), (e) => isDataError(e, 'invalid'));
  assert.throws(() => getFile(ctx, 'nope'), (e) => isDataError(e, 'not_found'));
  assert.throws(() => filePath(ctx, 'nope'), (e) => isDataError(e, 'not_found'));
  for (const [i, rel] of ['../escape.txt', 'files/../../escape.txt', '..\\escape.txt', 'C:/Windows/win.ini', '/abs/path.txt'].entries()) {
    db.prepare("insert into files (id, original_name, mime, size_bytes, sha256, rel_path, created_at) values (?, 'e', 'x/y', 0, ?, ?, 'x')").run(`bad${i}`, `h${i}`, rel);
    assert.throws(() => filePath(ctx, `bad${i}`), (e) => isDataError(e, 'invalid'), rel);
  }
});

test('sweep: moves unused files to _unused, keeps used ones, deletes after more than 30 days', () => {
  const { db, ctx, clock, dataDir } = setup();
  const mk = (s: string, name: string) => importFile(ctx, { bytes: bytes(s), name, mime: 'x/y' });
  const used = mk('used by block', 'u.png');
  const cover = mk('page cover', 'c.png');
  const icon = mk('page icon', 'i.png');
  const lost = mk('unused one', 'l.png');
  const gone = mk('missing on disk', 'g.png');

  db.prepare("insert into pages (id, title, position, cover_file_id, created_at, updated_at) values ('p', 'P', 'a0', ?, 'x', 'x')").run(cover.id);
  db.prepare("insert into pages (id, title, position, icon_file_id, created_at, updated_at) values ('p2', 'P2', 'a0', ?, 'x', 'x')").run(icon.id);
  db.prepare("insert into blocks (id, page_id, type, position, created_at, updated_at) values ('b', 'p', 'image', 'a0', 'x', 'x')").run();
  db.prepare("insert into block_files (block_id, file_id) values ('b', ?)").run(used.id);
  fs.unlinkSync(filePath(ctx, gone.id));

  assert.deepEqual(sweepUnusedFiles(ctx), { moved: 0, deleted: 0 }, 'files imported in the last day are never swept');
  assert.equal(db.prepare('select count(*) as c from files').get<{ c: number }>()!.c, 5);
  clock.t += 2 * 86_400_000; // now 1 Dec 2026: past the one-day grace period

  const r1 = sweepUnusedFiles(ctx);
  assert.deepEqual(r1, { moved: 1, deleted: 0 });
  const rowIds = db.prepare('select id from files').all<{ id: string }>().map((r) => r.id).sort();
  assert.deepEqual(rowIds, [used.id, cover.id, icon.id].sort(), 'unused rows (even one missing on disk) are gone');
  for (const f of [used, cover, icon]) assert.ok(fs.existsSync(filePath(ctx, f.id)));
  const parked = path.join(dataDir, 'files', '_unused', `20261201_${lost.id}.png`);
  assert.ok(fs.existsSync(parked));
  assert.ok(!fs.existsSync(path.join(dataDir, ...lost.relPath.split('/'))));
  assert.equal(fs.readFileSync(parked, 'utf8'), 'unused one');

  clock.t += 30 * 86_400_000; // exactly 30 days: not more than 30
  assert.deepEqual(sweepUnusedFiles(ctx), { moved: 0, deleted: 0 });
  assert.ok(fs.existsSync(parked));

  clock.t += 86_400_000; // 31 days
  assert.deepEqual(sweepUnusedFiles(ctx), { moved: 0, deleted: 1 });
  assert.ok(!fs.existsSync(parked));
  for (const f of [used, cover, icon]) assert.ok(fs.existsSync(filePath(ctx, f.id)), 'used files untouched');
});

test('sweep: custom days, and a sweep with no files folder does not crash', () => {
  const { ctx, clock } = setup();
  assert.deepEqual(sweepUnusedFiles(ctx), { moved: 0, deleted: 0 });
  importFile(ctx, { bytes: bytes('tmp'), name: 't.txt', mime: 'text/plain' });
  clock.t += 2 * 86_400_000; // past the one-day grace period
  assert.deepEqual(sweepUnusedFiles(ctx, 2), { moved: 1, deleted: 0 });
  clock.t += 3 * 86_400_000;
  assert.deepEqual(sweepUnusedFiles(ctx, 2), { moved: 0, deleted: 1 });
});

test('sweep: a file in a database cell is in use, also while its property is in the bin', () => {
  const { ctx, clock } = setup();
  const cmd = createCommands(ctx);
  const { bundle } = cmd['database.create']({ parentId: null, inline: false, title: 'Papers' });
  const ds = bundle.dataSources[0]!.id;
  const prop = cmd['property.create']({ dataSourceId: ds, type: 'files', name: 'Paper' }).property;
  const f = importFile(ctx, { bytes: bytes('paper'), name: 'paper.pdf', mime: 'application/pdf' });
  const row = cmd['row.create']({ dataSourceId: ds, title: 'One' }).row;
  cmd['row.setValue']({ pageId: row.id, propertyId: prop.id, value: [{ fileId: f.id, name: 'paper.pdf' }] });
  assert.ok(JSON.stringify(cmd['row.get']({ pageId: row.id }).row.values[prop.id]).includes(f.id));
  cmd['property.delete']({ propertyId: prop.id });
  clock.t += 3 * 86_400_000;
  assert.deepEqual(sweepUnusedFiles(ctx), { moved: 0, deleted: 0 });
  assert.ok(fs.existsSync(filePath(ctx, f.id)));
  cmd['property.deleteForever']({ propertyId: prop.id });
  assert.deepEqual(sweepUnusedFiles(ctx), { moved: 1, deleted: 0 });
});
