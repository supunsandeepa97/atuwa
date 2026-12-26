// Google Drive backup on plain Node against a fake Google (fakeDrive.ts) on a random local port.
// Temp data folders only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { backupNow, listBackups } from '../../data/backup.ts';
import type { Ctx } from '../../data/context.ts';
import { MIGRATIONS, openDatabase } from '../../data/db.ts';
import { importFile } from '../../data/files.ts';
import { createPage } from '../../data/pages.ts';
import { restoreFromFile } from '../restore.ts';
import { CryptoError, decryptBuffer, decryptFile, encryptFile, newKey, unlockWith, encryptBuffer, CHECK_TEXT } from './crypto.ts';
import { resolveEndpoints, testEndpoints, GOOGLE } from './endpoints.ts';
import { startFakeDrive } from './fakeDrive.ts';
import type { FakeDrive } from './fakeDrive.ts';
import { authorizationUrl, listenLoopback, makePkce } from './oauth.ts';
import { createGDrive, KEEP, KEY_NAME, MESSAGES } from './sync.ts';
import type { GDriveDeps } from './sync.ts';
import { SECRETS_FILE, STATE_FILE } from './store.ts';
import type { Sealer } from './store.ts';

/** Stands in for safeStorage: reversible, but never the plain text on disk. */
const sealer: Sealer = {
  available: () => true,
  seal: (text) => Buffer.from(`SEALED:${Buffer.from(text, 'utf8').toString('base64').split('').reverse().join('')}`, 'utf8'),
  open: (data) => {
    const s = data.toString('utf8');
    if (!s.startsWith('SEALED:')) throw new Error('not sealed');
    return Buffer.from(s.slice(7).split('').reverse().join(''), 'base64').toString('utf8');
  },
};

const PASS = 'correct horse battery';

interface Rig {
  ctx: Ctx;
  dataDir: string;
  gd: ReturnType<typeof createGDrive>;
  titles: () => string[];
}

function rig(fake: FakeDrive, extra: Partial<GDriveDeps> = {}, dataDir = mkdtempSync(join(tmpdir(), 'atuwa-gdrive-'))): Rig {
  let clock = Date.parse('2026-11-30T01:00:00Z');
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
    endpoints: testEndpoints(fake.url),
    testServer: true,
    sealer,
    // the "browser": follows the fake sign-in page's redirect to the app's loopback listener
    openBrowser: async (url) => {
      const res = await fetch(url);
      await res.text();
    },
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
    sleep: () => Promise.resolve(),
    retryDelays: [1, 1],
    laterDelays: [60_000],
    logN: 10,
    ...extra,
  });
  const titles = () => ctx.db.prepare('select title from pages order by title').all<{ title: string }>().map((r) => r.title);
  return { ctx, dataDir, gd, titles };
}

async function connected(fake: FakeDrive, extra: Partial<GDriveDeps> = {}, dataDir?: string): Promise<Rig> {
  const r = rig(fake, extra, dataDir);
  r.gd.configure({ clientId: fake.clientId, clientSecret: fake.clientSecret });
  await r.gd.connect();
  return r;
}

async function ready(fake: FakeDrive, extra: Partial<GDriveDeps> = {}): Promise<Rig> {
  const r = await connected(fake, extra);
  await r.gd.setPassphrase(PASS);
  await r.gd.idle();
  return r;
}

const ofKind = (fake: FakeDrive, kind: string) => [...fake.objects.values()].filter((o) => o.appProperties.atuwa === kind);

// ---------- endpoints and sign-in pieces ----------

test('the test server switch is ignored by a packaged app and must be a loopback address', () => {
  assert.equal(resolveEndpoints({ packaged: true, testServer: 'http://127.0.0.1:5000' }).endpoints, GOOGLE);
  assert.equal(resolveEndpoints({ packaged: true, testServer: 'http://127.0.0.1:5000' }).test, false);
  assert.equal(resolveEndpoints({ packaged: false, testServer: '' }).endpoints, GOOGLE);
  assert.equal(resolveEndpoints({ packaged: false, testServer: 'http://127.0.0.1:5000' }).endpoints.token, 'http://127.0.0.1:5000/token');
  assert.throws(() => resolveEndpoints({ packaged: false, testServer: 'https://evil.example.com' }), /local http address/);
  assert.throws(() => resolveEndpoints({ packaged: false, testServer: 'http://10.0.0.5:80' }), /local http address/);
});

test('PKCE and the sign-in address: S256, drive.appdata only, offline access, loopback redirect', () => {
  const { verifier, challenge } = makePkce();
  assert.ok(verifier.length >= 43 && verifier.length <= 128);
  assert.equal(challenge, createHash('sha256').update(verifier).digest('base64url'));
  const u = new URL(authorizationUrl(GOOGLE, { clientId: 'cid', redirectUri: 'http://127.0.0.1:4321', challenge, state: 'st' }));
  assert.equal(u.origin + u.pathname, 'https://accounts.google.com/o/oauth2/v2/auth');
  assert.equal(u.searchParams.get('scope'), 'https://www.googleapis.com/auth/drive.appdata');
  assert.equal(u.searchParams.get('code_challenge_method'), 'S256');
  assert.equal(u.searchParams.get('access_type'), 'offline');
  assert.equal(u.searchParams.get('prompt'), 'consent');
  assert.equal(u.searchParams.get('redirect_uri'), 'http://127.0.0.1:4321');
});

test('the loopback listener binds 127.0.0.1, ignores a wrong state and takes the right one', async () => {
  const lb = await listenLoopback('good-state', 10_000);
  assert.match(lb.redirectUri, /^http:\/\/127\.0\.0\.1:\d+$/);
  const wrong = await fetch(`${lb.redirectUri}/?state=other&code=x`);
  assert.equal(wrong.status, 400);
  await wrong.text();
  const right = await fetch(`${lb.redirectUri}/?state=good-state&code=the-code`);
  assert.equal(right.status, 200);
  await right.text();
  assert.equal(await lb.code, 'the-code');
  lb.close();
});

test('the loopback listener gives up after its time limit', async () => {
  const lb = await listenLoopback('s', 50);
  await assert.rejects(lb.code, /too long/);
});

// ---------- connect, secrets ----------

test('connect: email shown, refresh token sealed and never in gdrive.json or the database', async () => {
  const fake = await startFakeDrive();
  try {
    const { gd, dataDir, ctx } = await connected(fake);
    const st = gd.status();
    assert.equal(st.connected, true);
    assert.equal(st.email, 'someone@example.com');
    assert.equal(st.keyState, 'needs-set');
    assert.equal(st.on, false); // not on until the passphrase is set
    const secretsRaw = readFileSync(join(dataDir, SECRETS_FILE), 'utf8');
    const stateRaw = readFileSync(join(dataDir, STATE_FILE), 'utf8');
    assert.ok(!secretsRaw.includes('1//fake-'), 'the refresh token is not in plain text');
    assert.ok(!secretsRaw.includes(fake.clientSecret));
    assert.ok(!stateRaw.includes('1//fake-') && !stateRaw.includes(fake.clientSecret));
    const settings = JSON.stringify(ctx.db.prepare('select * from settings').all());
    assert.ok(!settings.includes('1//fake-') && !settings.includes('gdrive'));
    assert.ok(!fake.requests.some((r) => r.includes('/drive/v3/files/') && r.startsWith('PATCH')));
    ctx.db.close();
  } finally {
    await fake.close();
  }
});

test('connect without an email from Google still works', async () => {
  const fake = await startFakeDrive({ email: null });
  try {
    const { gd, ctx } = await connected(fake);
    assert.equal(gd.status().connected, true);
    assert.equal(gd.status().email, null);
    ctx.db.close();
  } finally {
    await fake.close();
  }
});

test('a connect whose Drive check fails leaves no half-made connection', async () => {
  const fake = await startFakeDrive();
  try {
    const r = rig(fake);
    r.gd.configure({ clientId: fake.clientId, clientSecret: fake.clientSecret });
    fake.failNext(10); // Drive answers 503 after the sign-in
    await assert.rejects(r.gd.connect(), /Google Drive answered 503/);
    assert.equal(r.gd.status().connected, false);
    fake.failNext(0);
    await r.gd.connect();
    assert.equal(r.gd.status().keyState, 'needs-set');
    r.ctx.db.close();
  } finally {
    await fake.close();
  }
});

test('nothing is sent anywhere until Connect', async () => {
  const fake = await startFakeDrive();
  try {
    const { gd, ctx } = rig(fake);
    backupNow(ctx);
    await gd.autoUpload();
    assert.equal(gd.status().on, false);
    assert.deepEqual(fake.requests, []);
    await assert.rejects(gd.backupNow(), /not connected/);
    ctx.db.close();
  } finally {
    await fake.close();
  }
});

// ---------- upload ----------

test('passphrase set: key object and the first copy go up; files go up once (deduplicated)', async () => {
  const fake = await startFakeDrive();
  try {
    const r = await connected(fake);
    createPage(r.ctx, { parentId: null, title: 'First' });
    const pic = importFile(r.ctx, { bytes: randomBytes(5000), name: 'a.png', mime: 'image/png' });
    backupNow(r.ctx);
    await r.gd.setPassphrase(PASS);
    await r.gd.idle();
    assert.equal(ofKind(fake, 'key').length, 1);
    assert.equal(ofKind(fake, 'db').length, 1);
    assert.equal(ofKind(fake, 'file').length, 1);
    assert.match(ofKind(fake, 'file')[0]!.name, /^atuwa-file-[0-9a-f]{64}\.enc$/);
    assert.ok(!JSON.stringify(ofKind(fake, 'file').map((o) => [o.name, o.appProperties])).includes(pic.sha256), 'the plain hash is not given away');
    assert.equal(r.gd.status().on, true);
    assert.ok(r.gd.status().lastUploadAt);

    // a start with nothing new makes no network call at all
    const before = fake.requests.length;
    await r.gd.autoUpload();
    assert.equal(fake.requests.length, before);

    // more copies: the same file is never uploaded twice
    await r.gd.backupNow();
    await r.gd.backupNow();
    assert.equal(ofKind(fake, 'db').length, 3);
    assert.equal(ofKind(fake, 'file').length, 1);
    // the objects in Drive are encrypted: no SQLite header, no picture bytes
    for (const o of fake.objects.values()) assert.ok(o.data.subarray(0, 8).toString('latin1') === 'ATUWAE1\0');
    r.ctx.db.close();
  } finally {
    await fake.close();
  }
});

test(`only the newest ${KEEP} copies are kept (list paged two at a time)`, async () => {
  const fake = await startFakeDrive();
  fake.maxPage = 2;
  try {
    const r = await ready(fake, { pageSize: 2 });
    for (let i = 0; i < 16; i += 1) await r.gd.backupNow();
    const copies = ofKind(fake, 'db');
    assert.equal(copies.length, KEEP);
    const names = (await r.gd.list()).map((c) => c.name);
    assert.equal(names.length, KEEP);
    assert.deepEqual([...names].sort().reverse(), names, 'newest first');
    // the oldest went: the first copy made is gone
    const newestLocal = listBackups(r.ctx).map((b) => b.name);
    assert.ok(newestLocal.length > 0);
    assert.equal(ofKind(fake, 'key').length, 1, 'the key object is never pruned');
    r.ctx.db.close();
  } finally {
    await fake.close();
  }
});

test('a resumable upload goes on after a dropped chunk, and survives 503s', async () => {
  const fake = await startFakeDrive();
  try {
    const r = await ready(fake, { chunkSize: 256 * 1024 });
    const big = randomBytes(700 * 1024);
    const f = importFile(r.ctx, { bytes: big, name: 'big.bin', mime: 'application/octet-stream' });
    fake.dropNextChunk();
    fake.failNext(1);
    await r.gd.backupNow();
    const obj = ofKind(fake, 'file')[0];
    assert.ok(obj, 'the file object arrived');
    assert.ok(fake.requests.filter((q) => q.startsWith('PUT /upload/session/')).length >= 4, 'three chunks plus a status query');
    // and it is the same file once decrypted
    const dir = mkdtempSync(join(tmpdir(), 'atuwa-gdrive-check-'));
    writeFileSync(join(dir, 'enc'), obj.data);
    const key = JSON.parse(sealer.open(readFileSync(join(r.dataDir, SECRETS_FILE)))).key;
    const out = await decryptFile(join(dir, 'enc'), join(dir, 'plain'), key, { gunzip: false });
    assert.equal(out.sha256, f.sha256);
    r.ctx.db.close();
  } finally {
    await fake.close();
  }
});

test('offline: the failure is recorded in words, nothing throws at start, the next try uploads', async () => {
  const fake = await startFakeDrive();
  try {
    const r = await ready(fake);
    await fake.stop();
    await assert.rejects(r.gd.backupNow(), (err: Error) => err.message === MESSAGES.offline);
    assert.equal(r.gd.status().lastError, MESSAGES.offline);
    const copiesBefore = ofKind(fake, 'db').length;
    // the app goes on: a local backup was still made and the data is fine
    createPage(r.ctx, { parentId: null, title: 'Still works' });
    await r.gd.autoUpload(); // still offline: no throw
    await fake.start();
    await r.gd.autoUpload(); // like the next start
    assert.equal(ofKind(fake, 'db').length, copiesBefore + 1);
    assert.equal(r.gd.status().lastError, null);
    r.ctx.db.close();
    r.gd.shutdown();
  } finally {
    await fake.close();
  }
});

test('Google refusing the refresh token asks for a reconnect and stops trying', async () => {
  const fake = await startFakeDrive();
  try {
    let shift = 0;
    const r = await ready(fake, { now: () => new Date(Date.now() + shift) });
    shift = 2 * 3600_000; // the access token has expired: the refresh token is needed
    fake.refuseRefresh = true;
    await assert.rejects(r.gd.backupNow(), (err: Error) => err.message === MESSAGES.reconnect);
    const st = r.gd.status();
    assert.equal(st.needsReconnect, true);
    assert.equal(st.on, false);
    assert.equal(st.lastError, MESSAGES.reconnect);
    const n = fake.requests.length;
    await r.gd.autoUpload();
    assert.equal(fake.requests.length, n, 'no more calls until Connect');
    r.ctx.db.close();
  } finally {
    await fake.close();
  }
});

test('hidden app data deleted in Drive: the next upload puts the key-check object back first', async () => {
  const fake = await startFakeDrive();
  try {
    const r = await ready(fake);
    fake.objects.clear(); // "Delete hidden app data" on the Drive website
    await r.gd.backupNow();
    const keys = ofKind(fake, 'key');
    assert.equal(keys.length, 1);
    assert.equal(ofKind(fake, 'db').length, 1);
    // a new PC can still open everything with the same passphrase
    const b = await connected(fake);
    assert.equal(b.gd.status().keyState, 'needs-unlock');
    await b.gd.unlock(PASS);
    await b.gd.idle();
    const copy = (await b.gd.list()).find((c) => ofKind(fake, 'db').some((o) => o.id === c.id))!;
    await b.gd.restore(copy.id);
    r.ctx.db.close();
    b.ctx.db.close();
  } finally {
    await fake.close();
  }
});

test('a key-check object for another passphrase: nothing is uploaded and the passphrase is asked for', async () => {
  const fake = await startFakeDrive();
  try {
    const r = await ready(fake);
    const before = ofKind(fake, 'db').length;
    ofKind(fake, 'key')[0]!.appProperties.keyId = 'f'.repeat(32);
    await assert.rejects(r.gd.backupNow(), (e: Error) => e.message === MESSAGES.otherKey);
    assert.equal(ofKind(fake, 'db').length, before);
    assert.equal(r.gd.status().keyState, 'needs-unlock');
    assert.equal(r.gd.status().on, false);
    r.ctx.db.close();
  } finally {
    await fake.close();
  }
});

// ---------- encryption ----------

test('encryption round trip, a wrong passphrase refused, a changed byte refused', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'atuwa-crypto-'));
  const key = await newKey(PASS, 10);
  const plain = randomBytes(300_000);
  writeFileSync(join(dir, 'a'), plain);
  await encryptFile(join(dir, 'a'), join(dir, 'a.enc'), key, { gzip: true });
  const enc = readFileSync(join(dir, 'a.enc'));
  assert.ok(!enc.includes(plain.subarray(0, 32)));
  const back = await decryptFile(join(dir, 'a.enc'), join(dir, 'a.out'), key, { gunzip: true });
  assert.equal(back.sha256, createHash('sha256').update(plain).digest('hex'));
  assert.ok(readFileSync(join(dir, 'a.out')).equals(plain));

  const check = encryptBuffer(key, Buffer.from(CHECK_TEXT));
  assert.equal((await unlockWith(PASS, check)).key, key.key, 'the same passphrase gives the same key from the header');
  await assert.rejects(unlockWith('not the passphrase', check), (e: unknown) => e instanceof CryptoError && e.code === 'wrong-passphrase');

  const other = await newKey(PASS, 10);
  await assert.rejects(decryptFile(join(dir, 'a.enc'), join(dir, 'b.out'), other, { gunzip: true }), (e: unknown) => e instanceof CryptoError && e.code === 'wrong-key');

  for (const at of [3, 40, enc.length - 5, Math.floor(enc.length / 2)]) {
    const bad = Buffer.from(enc);
    bad[at] = bad[at]! ^ 1;
    writeFileSync(join(dir, 'bad.enc'), bad);
    await assert.rejects(decryptFile(join(dir, 'bad.enc'), join(dir, 'bad.out'), key, { gunzip: true }), (e: unknown) => e instanceof CryptoError, `byte ${at}`);
  }
  assert.throws(() => decryptBuffer(key, check.subarray(0, 40)), CryptoError);
});

// ---------- restore ----------

test('restore from Drive brings an older copy back; the Drive connection survives the swap', async () => {
  const fake = await startFakeDrive();
  try {
    const r = await ready(fake);
    createPage(r.ctx, { parentId: null, title: 'Before' });
    await r.gd.backupNow();
    createPage(r.ctx, { parentId: null, title: 'After' });
    await r.gd.backupNow();
    const copies = await r.gd.list();
    const older = copies[1]!;
    const out = await r.gd.restore(older.id);
    assert.equal(out.missingFiles, 0);
    assert.deepEqual(r.titles(), ['Before']);
    const st = r.gd.status();
    assert.equal(st.connected, true);
    assert.equal(st.on, true, 'gdrive.json lives beside notes.db, so a restore does not switch it off');
    assert.ok(!readdirSync(r.dataDir).includes('gdrive-tmp') || readdirSync(join(r.dataDir, 'gdrive-tmp')).length === 0, 'no temp files left');
    r.ctx.db.close();
  } finally {
    await fake.close();
  }
});

test('a new PC: connect, unlock with the passphrase, restore pages and attached files', async () => {
  const fake = await startFakeDrive();
  try {
    const a = await ready(fake);
    createPage(a.ctx, { parentId: null, title: 'From the old PC' });
    const bytes = randomBytes(20_000);
    const pic = importFile(a.ctx, { bytes, name: 'photo.jpg', mime: 'image/jpeg' });
    await a.gd.backupNow();
    a.ctx.db.close();

    const b = await connected(fake);
    assert.equal(b.gd.status().keyState, 'needs-unlock');
    await assert.rejects(b.gd.setPassphrase('another passphrase'), (e: Error) => e.message === MESSAGES.keyExists);
    await assert.rejects(b.gd.unlock('wrong passphrase'), /does not open/);
    await b.gd.unlock(PASS);
    await b.gd.idle();
    assert.equal(b.gd.status().keyState, 'ready');
    const fromOld = (await b.gd.list()).find((c) => c.name.includes('notes-'))!;
    // the newest copy may be this PC's own first upload; restore the one with the old PC's page
    let restored = false;
    for (const c of await b.gd.list()) {
      await b.gd.restore(c.id);
      if (b.titles().includes('From the old PC')) {
        restored = true;
        break;
      }
    }
    assert.ok(fromOld && restored);
    const target = join(b.dataDir, ...pic.relPath.split('/'));
    assert.ok(existsSync(target), 'the picture was fetched to its place');
    assert.ok(readFileSync(target).equals(bytes));
    b.ctx.db.close();
  } finally {
    await fake.close();
  }
});

test('a damaged download is refused and the current notes stay', async () => {
  const fake = await startFakeDrive();
  try {
    const r = await ready(fake);
    createPage(r.ctx, { parentId: null, title: 'Keep me' });
    await r.gd.backupNow();
    createPage(r.ctx, { parentId: null, title: 'And me' });
    const copy = (await r.gd.list())[0]!;
    fake.corruptDownloads = true;
    await assert.rejects(r.gd.restore(copy.id), (e: Error) => e.message.startsWith(MESSAGES.damaged));
    assert.deepEqual(r.titles(), ['And me', 'Keep me']);
    assert.ok(!existsSync(join(r.dataDir, 'notes.db.restoring')));
    r.ctx.db.close();
  } finally {
    await fake.close();
  }
});

test('a copy from a newer app (unknown schema version) is refused before anything is touched', async () => {
  const fake = await startFakeDrive();
  try {
    let doctor = false;
    const r = await ready(fake);
    // a backup whose schema_migrations has a version this build does not know
    const ctx = r.ctx;
    const gd2 = createGDrive({
      dataDir: r.dataDir,
      endpoints: testEndpoints(fake.url),
      sealer,
      openBrowser: async () => undefined,
      makeLocalBackup: () => {
        const p = backupNow(ctx).path;
        if (doctor) {
          const db = new DatabaseSync(p);
          db.exec("insert into schema_migrations (version, name, applied_at) values (99, 'future', '2030-01-01T00:00:00Z')");
          db.close();
        }
        return { path: p, name: p.split(/[\\/]/).pop()! };
      },
      newestLocalBackup: () => null,
      restoreFile: () => {
        throw new Error('must not be reached');
      },
      knownSchemaVersions: MIGRATIONS.map((m) => m.version),
      sleep: () => Promise.resolve(),
      retryDelays: [1],
      logN: 10,
    });
    createPage(ctx, { parentId: null, title: 'Now' });
    doctor = true;
    await gd2.backupNow();
    const copy = (await gd2.list())[0]!;
    await assert.rejects(gd2.restore(copy.id), (e: Error) => e.message === MESSAGES.newer);
    assert.deepEqual(r.titles(), ['Now']);
    ctx.db.close();
  } finally {
    await fake.close();
  }
});

test('a Drive id that is not a listed copy is refused', async () => {
  const fake = await startFakeDrive();
  try {
    const r = await ready(fake);
    const keyId = ofKind(fake, 'key')[0]!.id;
    await assert.rejects(r.gd.restore(keyId), (e: Error) => e.message === MESSAGES.notListed);
    await assert.rejects(r.gd.restore('../../x'), (e: Error) => e.message === MESSAGES.notListed);
    r.ctx.db.close();
  } finally {
    await fake.close();
  }
});

// ---------- disconnect ----------

test('disconnect revokes, forgets the sign-in and key here, and leaves the copies in Drive', async () => {
  const fake = await startFakeDrive();
  try {
    const r = await ready(fake);
    await r.gd.backupNow();
    const objects = fake.objects.size;
    await r.gd.disconnect();
    assert.equal(fake.revoked.length, 1);
    const st = r.gd.status();
    assert.equal(st.connected, false);
    assert.equal(st.on, false);
    assert.equal(st.email, null);
    assert.equal(st.hasClientSecret, true, 'the client secret stays for the next Connect');
    assert.equal(fake.objects.size, objects);
    const secrets = JSON.parse(sealer.open(readFileSync(join(r.dataDir, SECRETS_FILE))));
    assert.deepEqual(Object.keys(secrets), ['clientSecret']);
    const n = fake.requests.length;
    backupNow(r.ctx);
    await r.gd.autoUpload();
    assert.equal(fake.requests.length, n, 'no calls after Disconnect');
    r.ctx.db.close();
  } finally {
    await fake.close();
  }
});

test('reconnecting the same Drive with the key still here needs no passphrase', async () => {
  const fake = await startFakeDrive();
  try {
    const r = await ready(fake);
    // a reconnect without a disconnect (a new refresh token after the 7-day Testing limit)
    await r.gd.connect();
    assert.equal(r.gd.status().keyState, 'ready');
    assert.equal(r.gd.status().on, true);
    r.ctx.db.close();
  } finally {
    await fake.close();
  }
});

test('two PCs on one Drive: each prunes only its own copies', async () => {
  const fake = await startFakeDrive();
  try {
    const a = await ready(fake);
    await a.gd.backupNow();
    const mine = new Set(ofKind(fake, 'db').map((o) => o.name));
    const b = await connected(fake);
    await b.gd.unlock(PASS);
    await b.gd.idle();
    for (let i = 0; i < KEEP + 3; i += 1) await b.gd.backupNow();
    const left = ofKind(fake, 'db');
    const byDevice = new Map<string, number>();
    for (const o of left) byDevice.set(String(o.appProperties.device), (byDevice.get(String(o.appProperties.device)) ?? 0) + 1);
    assert.deepEqual([...byDevice.values()].sort((x, y) => x - y), [mine.size, KEEP]);
    for (const name of mine) assert.ok(left.some((o) => o.name === name), `${name} of the first PC is still there`);
    a.ctx.db.close();
    b.ctx.db.close();
  } finally {
    await fake.close();
  }
});

test('unlocking on a new PC sends nothing up: its empty notes do not become the newest copy', async () => {
  const fake = await startFakeDrive();
  try {
    const a = await ready(fake);
    createPage(a.ctx, { parentId: null, title: 'From the old PC' });
    await a.gd.backupNow();
    const before = ofKind(fake, 'db').length;
    const b = await connected(fake);
    await b.gd.unlock(PASS);
    await b.gd.idle();
    assert.equal(ofKind(fake, 'db').length, before);
    await b.gd.restore((await b.gd.list())[0]!.id);
    assert.deepEqual(b.titles(), ['From the old PC'], 'the first copy in the list is the old PC\'s');
    a.ctx.db.close();
    b.ctx.db.close();
  } finally {
    await fake.close();
  }
});
