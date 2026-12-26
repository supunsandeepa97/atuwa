// Backup to a folder the person picks, on plain Node with temp folders only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { backupNow, listBackups } from '../../data/backup.ts';
import type { Ctx } from '../../data/context.ts';
import { MIGRATIONS, openDatabase } from '../../data/db.ts';
import { importFile } from '../../data/files.ts';
import { createPage } from '../../data/pages.ts';
import { restoreFromFile } from '../restore.ts';
import { GOOGLE } from './endpoints.ts';
import { FOLDER_NAME } from './folder.ts';
import { createGDrive, FOLDER_MESSAGES, KEEP } from './sync.ts';
import type { GDriveDeps } from './sync.ts';
import { FOLDER_FILES, STATE_FILE } from './store.ts';
import type { Sealer } from './store.ts';

const PASS = 'correct horse battery';
const sealer: Sealer = {
  available: () => true,
  seal: (text) => Buffer.from(text, 'utf8').reverse(),
  open: (data) => Buffer.from(data).reverse().toString('utf8'),
};
const temp = (name: string): string => mkdtempSync(join(tmpdir(), `atuwa-${name}-`));

function pc(start = '2026-11-30T01:00:00Z', extra: Partial<GDriveDeps> = {}) {
  const dataDir = temp('folder-pc');
  let clock = Date.parse(start);
  const ctx: Ctx = { db: openDatabase(join(dataDir, 'notes.db')), now: () => new Date((clock += 1000)), dataDir };
  const swap = {
    dataDir,
    backupNow: () => backupNow(ctx).path,
    closeDb: () => {
      ctx.db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
      ctx.db.close();
    },
    openDb: () => {
      ctx.db = openDatabase(join(dataDir, 'notes.db'));
    },
  };
  const gd = createGDrive({
    dataDir,
    place: 'folder',
    endpoints: GOOGLE,
    sealer,
    openBrowser: () => assert.fail('no browser for a folder'),
    fetchImpl: () => assert.fail('no network for a folder'),
    makeLocalBackup: () => {
      const p = backupNow(ctx).path;
      return { path: p, name: p.split(/[\\/]/).pop()! };
    },
    newestLocalBackup: () => {
      const b = listBackups(ctx)[0];
      return b ? { path: b.path, name: b.name } : null;
    },
    restoreFile: (path) => {
      restoreFromFile(swap, path);
    },
    knownSchemaVersions: MIGRATIONS.map((m) => m.version),
    now: () => new Date(clock),
    laterDelays: [60_000],
    logN: 10,
    ...extra,
  });
  const titles = () => ctx.db.prepare('select title from pages order by title').all<{ title: string }>().map((r) => r.title);
  return { dataDir, ctx, gd, titles };
}

function filesIn(root: string): string[] {
  return readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => join(e.parentPath, e.name));
}
const copiesIn = (stick: string): string[] => filesIn(join(stick, FOLDER_NAME, 'copies'));

async function ready(stick: string, p = pc()) {
  await p.gd.useFolder(stick);
  await p.gd.setPassphrase(PASS);
  await p.gd.idle();
  return p;
}

test('folder: choose, passphrase, encrypted copy, then everything back on a new PC', async () => {
  const stick = temp('stick');
  const a = pc();
  createPage(a.ctx, { parentId: null, title: 'SECRETTITLE' });
  const bytes = randomBytes(50_000);
  const pic = importFile(a.ctx, { bytes, name: 'photo.jpg', mime: 'image/jpeg' });

  assert.equal(a.gd.status().connected, false);
  await assert.rejects(a.gd.backupNow(), { message: FOLDER_MESSAGES.notConnected });
  const st = await a.gd.useFolder(stick);
  assert.equal(st.keyState, 'needs-set');
  assert.equal(st.folder, join(stick, FOLDER_NAME));
  assert.deepEqual(copiesIn(stick), [], 'nothing is copied before the passphrase is set');
  await a.gd.setPassphrase(PASS);
  await a.gd.idle();
  const done = await a.gd.backupNow();
  assert.equal(done.skippedFiles, 0);
  assert.equal(a.gd.status().lastError, null);
  assert.ok(a.gd.status().lastUploadAt);

  const all = filesIn(join(stick, FOLDER_NAME));
  assert.equal(all.filter((f) => f.endsWith('.part')).length, 0);
  assert.equal(filesIn(join(stick, FOLDER_NAME, 'files')).length, 1);
  for (const f of all.filter((x) => !x.endsWith('.txt'))) {
    const data = readFileSync(f);
    assert.equal(data.subarray(0, 7).toString('latin1'), 'ATUWAE1');
    assert.ok(!data.includes('SECRETTITLE') && !data.includes(bytes.subarray(0, 64)));
  }
  assert.ok(!readFileSync(join(a.dataDir, FOLDER_FILES.state), 'utf8').includes(PASS));
  assert.ok(!existsSync(join(a.dataDir, STATE_FILE)), 'Google Drive settings are not touched');
  a.ctx.db.close();

  // the new PC picks the "Atuwa backup" folder itself this time
  const b = pc('2026-12-02T01:00:00Z');
  assert.equal((await b.gd.useFolder(join(stick, FOLDER_NAME))).keyState, 'needs-unlock');
  assert.ok(!existsSync(join(stick, FOLDER_NAME, FOLDER_NAME)));
  await assert.rejects(b.gd.unlock('not it at all'), { message: FOLDER_MESSAGES.wrongPassphrase });
  await b.gd.unlock(PASS);
  const list = await b.gd.list();
  assert.ok(list.length >= 1);
  assert.deepEqual(await b.gd.restore(list[0]!.id), { missingFiles: 0 });
  assert.deepEqual(b.titles(), ['SECRETTITLE']);
  assert.ok(readFileSync(join(b.dataDir, ...pic.relPath.split('/'))).equals(bytes));
  // the safety copy of the new PC's empty notes does not become the newest copy; the next backup does
  const before = copiesIn(stick).length;
  await b.gd.autoUpload();
  assert.equal(copiesIn(stick).length, before);
  backupNow(b.ctx);
  await b.gd.autoUpload();
  assert.equal(copiesIn(stick).length, before + 1);
  b.ctx.db.close();
});

test(`folder: keeps the newest ${KEEP} of this PC and never another PC's`, async () => {
  const stick = temp('stick');
  const a = await ready(stick);
  await a.gd.backupNow();
  const fromA = copiesIn(stick);
  const b = pc('2026-12-05T01:00:00Z');
  await b.gd.useFolder(stick);
  await b.gd.unlock(PASS);
  let pruned = 0;
  for (let i = 0; i < KEEP + 2; i++) pruned += (await b.gd.backupNow()).pruned;
  assert.equal(pruned, 2);
  const now = copiesIn(stick);
  assert.equal(now.length, KEEP + fromA.length);
  for (const f of fromA) assert.ok(now.includes(f));
  a.ctx.db.close();
  b.ctx.db.close();
});

test('folder: a pulled-out stick is told in words, is not made again, and works when it is back', async () => {
  const stick = temp('stick');
  const a = await ready(stick);
  const before = copiesIn(stick).length;
  const away = `${stick}-away`;
  renameSync(stick, away);
  await assert.rejects(a.gd.backupNow(), { message: FOLDER_MESSAGES.offline });
  await a.gd.autoUpload();
  assert.equal(a.gd.status().lastError, FOLDER_MESSAGES.offline);
  assert.ok(!existsSync(stick));
  renameSync(away, stick);
  await a.gd.autoUpload();
  assert.equal(a.gd.status().lastError, null);
  assert.equal(copiesIn(stick).length, before + 1);
  a.gd.shutdown();
  a.ctx.db.close();
});

test('folder: the notes folder is refused, and a failed change keeps the folder in use', async () => {
  const stick = temp('stick');
  const a = await ready(stick);
  const used = a.gd.status().folder;
  const inside = join(a.dataDir, 'files');
  mkdirSync(inside, { recursive: true });
  for (const bad of [a.dataDir, inside]) await assert.rejects(a.gd.useFolder(bad), /where Atuwa keeps your notes/);
  await assert.rejects(a.gd.useFolder(join(stick, 'nope')), /cannot be opened/);
  const file = join(stick, 'plain.txt');
  writeFileSync(file, 'x');
  await assert.rejects(a.gd.useFolder(file), /cannot be opened/);
  assert.equal(a.gd.status().folder, used);
  assert.equal(a.gd.status().on, true);
  assert.equal(readFileSync(file, 'utf8'), 'x');
  a.ctx.db.close();
});

test('folder: strangers and half-written files are ignored; only old leftovers are cleared', async () => {
  const stick = temp('stick');
  const a = await ready(stick);
  const root = join(stick, FOLDER_NAME);
  const copy = copiesIn(stick)[0] ?? (await a.gd.backupNow(), copiesIn(stick)[0]!);
  const count = (await a.gd.list()).length;
  const twin = copy.replace('.db.gz.enc', ' (1).db.gz.enc');
  const fresh = `${copy}.aaaaaaaa.part`;
  const old = `${copy}.bbbbbbbb.part`;
  for (const f of [twin, fresh, old, join(root, 'my own.docx')]) writeFileSync(f, 'mine');
  utimesSync(old, new Date(Date.now() - 3 * 86_400_000), new Date(Date.now() - 3 * 86_400_000));
  assert.equal((await a.gd.list()).length, count);
  assert.ok(existsSync(twin) && existsSync(fresh) && existsSync(join(root, 'my own.docx')));
  assert.ok(!existsSync(old));
  await assert.rejects(a.gd.restore('../../plain.txt'), { message: FOLDER_MESSAGES.notListed });
  a.ctx.db.close();
});

test('folder: a damaged copy is refused and the notes stay', async () => {
  const stick = temp('stick');
  const a = pc();
  createPage(a.ctx, { parentId: null, title: 'Kept' });
  await ready(stick, a);
  await a.gd.backupNow();
  const id = (await a.gd.list())[0]!.id;
  const path = join(stick, FOLDER_NAME, ...id.split('/'));
  const data = readFileSync(path);
  data[data.length - 30]! ^= 1;
  writeFileSync(path, data);
  await assert.rejects(a.gd.restore(id), { message: FOLDER_MESSAGES.damaged });
  assert.deepEqual(a.titles(), ['Kept']);
  a.ctx.db.close();
});

test('folder: the same backups under a new path need no passphrase; stop using keeps the copies', async () => {
  const stick = temp('stick');
  const a = await ready(stick);
  const moved = `${stick}-E`;
  renameSync(stick, moved);
  const st = await a.gd.useFolder(moved);
  assert.equal(st.keyState, 'ready');
  await a.gd.idle();
  await a.gd.backupNow();
  const n = copiesIn(moved).length;
  const off = await a.gd.disconnect();
  assert.equal(off.connected, false);
  assert.equal(off.folder, null);
  assert.equal(copiesIn(moved).length, n);
  assert.ok(!existsSync(join(a.dataDir, FOLDER_FILES.secrets)));
  a.ctx.db.close();
});

test('folder: two PCs that each set a passphrase before the folder synced can both go on', async () => {
  const one = temp('stick');
  const two = temp('stick');
  const a = await ready(one);
  const b = pc('2026-12-05T01:00:00Z');
  await b.gd.useFolder(two);
  await b.gd.setPassphrase('another passphrase');
  await b.gd.idle();
  // the sync tool brings the second key file over
  for (const f of readdirSync(join(two, FOLDER_NAME)).filter((x) => x.startsWith('atuwa-key-'))) {
    writeFileSync(join(one, FOLDER_NAME, f), readFileSync(join(two, FOLDER_NAME, f)));
  }
  await a.gd.backupNow();
  assert.equal(a.gd.status().keyState, 'ready');
  for (const pass of [PASS, 'another passphrase']) {
    const c = pc();
    await c.gd.useFolder(one);
    assert.equal((await c.gd.unlock(pass)).keyState, 'ready');
    c.ctx.db.close();
  }
  a.ctx.db.close();
  b.ctx.db.close();
});
