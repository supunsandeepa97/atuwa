// The Google Drive backup jobs: connect, passphrase, upload a backup copy, prune, list, restore.
// Pure Node: Electron (safeStorage, the browser, the window reload) is passed in through deps, so
// `node --test` runs all of it against the fake server.
import { createHmac, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { GDriveCopy, GDriveStatus } from '../../shared/api.ts';
import { checkBackupFile } from '../restore.ts';
import { CHECK_TEXT, CryptoError, decryptFile, encryptBuffer, encryptFile, MIN_PASSPHRASE, newKey, unlockWith } from './crypto.ts';
import type { BackupKey } from './crypto.ts';
import { createDriveClient, DriveError } from './drive.ts';
import type { DriveClient, DriveFile } from './drive.ts';
import type { Endpoints } from './endpoints.ts';
import { OAuthError, refreshAccess, revokeToken, signIn } from './oauth.ts';
import { createStore } from './store.ts';
import type { GDriveState, Sealer } from './store.ts';

/** Database copies kept in Drive (D22). */
export const KEEP = 14;
export const DB_PREFIX = 'atuwa-notes-';
export const FILE_PREFIX = 'atuwa-file-';
export const KEY_NAME = 'atuwa-key';
const LOCAL_NAME = /^notes-(\d{8})-(\d{6})(?:-(\d+))?\.db$/;

/** A refusal the window shows as it is: always plain words, never a token. */
export class GDriveError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'GDriveError';
  }
}

export const MESSAGES = {
  noSealer: 'Windows cannot protect the Google sign-in on this PC, so Google Drive backup cannot be switched on.',
  noClientId: 'Paste the client ID from your Google Cloud project first.',
  notConnected: 'Google Drive is not connected.',
  reconnect: 'Google refused the saved sign-in. Press Connect to sign in again.',
  busy: 'Google Drive is busy with another job. Try again in a moment.',
  offline: 'No connection to Google Drive. The app will try again later.',
  needKey: 'Set or type the backup passphrase first.',
  shortPassphrase: `The passphrase must be at least ${MIN_PASSPHRASE} characters.`,
  keyExists: 'This Google Drive already holds backups with a passphrase. Type that passphrase to unlock them.',
  noKeyYet: 'This Google Drive holds no Atuwa backups yet. Set a new passphrase.',
  damaged: 'The copy from Google Drive is damaged and was not restored.',
  newer: 'This copy was made by a newer version of Atuwa. Update the app, then restore it.',
  notListed: 'That copy is not in Google Drive any more.',
  otherKey: 'The backups in this Google Drive use another passphrase. Type that passphrase to unlock them.',
} as const;

export interface LocalBackup {
  path: string;
  /** notes-YYYYMMDD-HHMMSS[-n].db */
  name: string;
}

export interface GDriveDeps {
  dataDir: string;
  endpoints: Endpoints;
  /** True when the endpoints are the test server's (dev and tests only). */
  testServer?: boolean;
  sealer: Sealer;
  /** Opens the sign-in page in the system browser (never an app window). */
  openBrowser: (url: string) => Promise<void>;
  /** Writes a fresh local backup (backup.now) and gives it back. */
  makeLocalBackup: () => LocalBackup;
  /** The newest local backup, or null. */
  newestLocalBackup: () => LocalBackup | null;
  /** Hands a checked database file to the local restore swap (restore.ts) and reloads the windows. */
  restoreFile: (path: string) => Promise<void> | void;
  /** Schema versions this build knows (db.ts MIGRATIONS). */
  knownSchemaVersions: number[];
  /** A job started or ended, or the state changed: an open Settings refreshes. */
  onChange?: () => void;
  now?: () => Date;
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  /** Tries of one request (D24). */
  retryDelays?: number[];
  /** Waits before the next whole try after a failed run (15 min, then hourly). */
  laterDelays?: number[];
  pageSize?: number;
  chunkSize?: number;
  /** scrypt cost for new passphrases (tests use a small one). */
  logN?: number;
  signInTimeoutMs?: number;
}

export interface GDrive {
  status(): GDriveStatus;
  configure(input: { clientId: string; clientSecret: string }): GDriveStatus;
  connect(): Promise<GDriveStatus>;
  cancelConnect(): void;
  setPassphrase(passphrase: string): Promise<GDriveStatus>;
  unlock(passphrase: string): Promise<GDriveStatus>;
  disconnect(): Promise<GDriveStatus>;
  /** Fresh local backup, then upload. Throws GDriveError with words for the window. */
  backupNow(): Promise<{ name: string; pruned: number; skippedFiles: number }>;
  /** Start-up job: uploads the newest local backup when it is not in Drive yet. Never throws. */
  autoUpload(): Promise<void>;
  list(): Promise<GDriveCopy[]>;
  restore(fileId: string): Promise<{ missingFiles: number }>;
  /** Resolves when no job is running (tests). */
  idle(): Promise<void>;
  /** Stops everything (the app is quitting). */
  shutdown(): void;
}

/** 20261130-010203[-2] from notes-20261130-010203[-2].db */
function stampOf(localName: string): { stamp: string; iso: string } {
  const m = LOCAL_NAME.exec(localName);
  if (!m) throw new GDriveError('That local backup has an unexpected name.');
  const d = m[1]!;
  const t = m[2]!;
  return {
    stamp: m[3] ? `${d}-${t}-${m[3]}` : `${d}-${t}`,
    iso: `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}T${t.slice(0, 2)}:${t.slice(2, 4)}:${t.slice(4, 6)}.000Z`,
  };
}

const isCopy = (f: DriveFile): boolean => f.appProperties.atuwa === 'db' && f.name.startsWith(DB_PREFIX);
const copyTime = (f: DriveFile): string => f.appProperties.createdAt || f.createdTime;
const newestFirst = (a: DriveFile, b: DriveFile): number => (copyTime(a) !== copyTime(b) ? (copyTime(a) < copyTime(b) ? 1 : -1) : a.name < b.name ? 1 : -1);
/**
 * A file's name in Drive: its content hash under the backup key. The plain hash would let Google
 * tell whether a known file is among the notes.
 */
const fileObjectName = (sha256: string, key: BackupKey): string =>
  `${FILE_PREFIX}${createHmac('sha256', Buffer.from(key.key, 'base64')).update(`atuwa-file:${sha256}`).digest('hex')}.enc`;

/** What a database copy refers to: its attached files and its schema versions. */
function readCopy(path: string): { files: { sha256: string; relPath: string }[]; versions: number[] } {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const files = (db.prepare('select sha256, rel_path from files').all() as { sha256: string; rel_path: string }[]).map((r) => ({ sha256: String(r.sha256), relPath: String(r.rel_path) }));
    const versions = (db.prepare('select version from schema_migrations').all() as { version: number }[]).map((r) => Number(r.version));
    return { files, versions };
  } finally {
    db.close();
  }
}

function describe(err: unknown): string {
  if (err instanceof GDriveError) return err.message;
  if (err instanceof OAuthError) return err.code === 'offline' ? MESSAGES.offline : err.message;
  if (err instanceof DriveError) {
    if (err.kind === 'offline') return MESSAGES.offline;
    if (err.kind === 'auth') return MESSAGES.reconnect;
    if (err.kind === 'aborted') return 'Stopped.';
    return `${err.message} The app will try again later.`;
  }
  if (err instanceof CryptoError) return err.code === 'damaged' ? MESSAGES.damaged : err.message;
  return `Something went wrong: ${err instanceof Error ? err.message : String(err)}`;
}

export function createGDrive(deps: GDriveDeps): GDrive {
  const store = createStore(deps.dataDir, deps.sealer);
  const now = deps.now ?? (() => new Date());
  const fetchImpl = deps.fetchImpl ?? fetch;
  const laterDelays = deps.laterDelays ?? [15 * 60_000, 60 * 60_000];
  const tmpDir = join(deps.dataDir, 'gdrive-tmp');
  const filesRoot = resolve(deps.dataDir, 'files');
  const changed = (): void => {
    try {
      deps.onChange?.();
    } catch {
      // a window went away
    }
  };

  let access: { token: string; expiresAt: number } | null = null;
  let busy: GDriveStatus['busy'] = null;
  let current: Promise<unknown> | null = null;
  let connectAbort: AbortController | null = null;
  let jobAbort = new AbortController();
  let laterTimer: NodeJS.Timeout | null = null;
  let laterCount = 0;

  // a leftover temp folder from a run that was cut off
  rmSync(tmpDir, { recursive: true, force: true });

  const isOn = (st: GDriveState = store.readState()): boolean =>
    st.enabled && !st.needsReconnect && st.keyState === 'ready' && Boolean(store.readSecrets().refreshToken) && Boolean(store.readSecrets().key);

  function status(): GDriveStatus {
    const st = store.readState();
    const sec = store.readSecrets();
    const connected = Boolean(sec.refreshToken);
    return {
      available: deps.sealer.available(),
      testServer: deps.testServer === true,
      clientId: st.clientId,
      hasClientSecret: Boolean(sec.clientSecret),
      connected,
      email: connected ? st.email : null,
      keyState: connected ? st.keyState : 'none',
      on: connected && isOn(st),
      needsReconnect: st.needsReconnect,
      busy,
      lastUploadAt: st.lastUploadAt,
      lastError: st.lastError,
      lastErrorAt: st.lastErrorAt,
    };
  }

  const client = (): { clientId: string; clientSecret?: string } => {
    const st = store.readState();
    const sec = store.readSecrets();
    return sec.clientSecret ? { clientId: st.clientId, clientSecret: sec.clientSecret } : { clientId: st.clientId };
  };

  async function token(force: boolean): Promise<string> {
    if (!force && access && access.expiresAt - 60_000 > now().getTime()) return access.token;
    const sec = store.readSecrets();
    if (!sec.refreshToken) throw new GDriveError(MESSAGES.notConnected);
    try {
      const r = await refreshAccess(deps.endpoints, client(), sec.refreshToken, fetchImpl, () => now().getTime());
      access = { token: r.accessToken, expiresAt: r.expiresAt };
      return r.accessToken;
    } catch (err) {
      access = null;
      if (err instanceof OAuthError && (err.code === 'invalid_grant' || err.code === 'invalid_client' || err.code === 'unauthorized_client')) {
        store.writeState({ needsReconnect: true, lastError: err.message, lastErrorAt: now().toISOString() });
        throw new GDriveError(err.message);
      }
      if (err instanceof OAuthError && err.code === 'offline') throw new DriveError('offline', MESSAGES.offline);
      throw err;
    }
  }

  const drive = (): DriveClient =>
    createDriveClient({
      endpoints: deps.endpoints,
      token,
      fetchImpl,
      ...(deps.sleep ? { sleep: deps.sleep } : {}),
      ...(deps.retryDelays ? { retryDelays: deps.retryDelays } : {}),
      ...(deps.pageSize ? { pageSize: deps.pageSize } : {}),
      ...(deps.chunkSize ? { chunkSize: deps.chunkSize } : {}),
      signal: jobAbort.signal,
    });

  /** One job at a time (upload, restore, passphrase); the window gets a plain refusal otherwise. */
  async function exclusive<T>(kind: NonNullable<GDriveStatus['busy']>, fn: () => Promise<T>): Promise<T> {
    if (busy !== null) throw new GDriveError(MESSAGES.busy);
    busy = kind;
    changed();
    const run = (async () => {
      mkdirSync(tmpDir, { recursive: true });
      return fn();
    })();
    current = run;
    try {
      return await run;
    } finally {
      busy = null;
      current = null;
      changed();
    }
  }

  const tmp = (label: string): string => join(tmpDir, `${label}-${randomUUID()}`);

  function deviceId(): string {
    const known = store.readState().deviceId;
    if (known) return known;
    const id = randomUUID();
    store.writeState({ deviceId: id });
    return id;
  }

  function needKey(): BackupKey {
    const k = store.readSecrets().key;
    if (!k || store.readState().keyState !== 'ready') throw new GDriveError(MESSAGES.needKey);
    return k;
  }

  /** An attached file's bytes on this PC: the live folder, else the copy in backups\files. */
  function localFile(relPath: string): string | null {
    const live = resolve(deps.dataDir, relPath);
    if (live.startsWith(filesRoot + sep) && existsSync(live)) return live;
    const backupsFiles = resolve(deps.dataDir, 'backups');
    const copy = resolve(backupsFiles, relPath);
    if (copy.startsWith(join(backupsFiles, 'files') + sep) && existsSync(copy)) return copy;
    return null;
  }

  async function uploadKeyObject(d: DriveClient, key: BackupKey): Promise<void> {
    const out = tmp('key');
    try {
      writeFileSync(out, encryptBuffer(key, Buffer.from(CHECK_TEXT, 'utf8')));
      await d.upload(out, { name: KEY_NAME, appProperties: { atuwa: 'key', keyId: key.keyId } });
    } finally {
      rmSync(out, { force: true });
    }
  }

  /** Files first, the database copy last (the commit point), prune only after success (D21, D22). */
  async function uploadCopy(local: LocalBackup): Promise<{ name: string; pruned: number; skippedFiles: number }> {
    const key = needKey();
    const d = drive();
    const remote = await d.list();
    // The key-check object must match this PC's key, or a new PC could never open these copies.
    const keyObject = remote.find((f) => f.name === KEY_NAME);
    if (keyObject && keyObject.appProperties.keyId !== key.keyId) {
      // another passphrase was set for this Drive (from another PC): upload nothing
      store.writeSecrets({ key: undefined });
      store.writeState({ keyState: 'needs-unlock' });
      throw new GDriveError(MESSAGES.otherKey);
    }
    if (!keyObject) {
      // gone (hidden app data deleted in Drive): put this key's check object back first
      await uploadKeyObject(d, key);
    }
    const names = new Set(remote.map((f) => f.name));
    const { stamp, iso } = stampOf(local.name);
    const dbName = `${DB_PREFIX}${stamp}.db.gz.enc`;
    let skippedFiles = 0;
    if (!names.has(dbName)) {
      const info = readCopy(local.path);
      const seen = new Set<string>();
      for (const f of info.files) {
        if (seen.has(f.sha256)) continue;
        seen.add(f.sha256);
        const name = fileObjectName(f.sha256, key);
        if (names.has(name)) continue; // D20: each file once
        const src = localFile(f.relPath);
        if (!src) {
          skippedFiles += 1;
          continue;
        }
        const out = tmp('up');
        try {
          const r = await encryptFile(src, out, key, { gzip: false });
          if (r.sha256 !== f.sha256) {
            skippedFiles += 1; // the file on disk is not what the database says: never upload it under that name
            continue;
          }
          const made = await d.upload(out, { name, appProperties: { atuwa: 'file', enc: '1' } });
          remote.push(made);
          names.add(name);
        } finally {
          rmSync(out, { force: true });
        }
      }
      const out = tmp('up');
      try {
        await encryptFile(local.path, out, key, { gzip: true });
        const made = await d.upload(out, {
          name: dbName,
          appProperties: {
            atuwa: 'db',
            device: deviceId(),
            createdAt: iso,
            schema: String(Math.max(0, ...info.versions)),
            enc: '1',
            sizePlain: String(statSync(local.path).size),
          },
        });
        remote.push(made);
      } finally {
        rmSync(out, { force: true });
      }
    }
    // each PC removes only copies it made itself: a new or empty PC must not push out another's
    const mine = deviceId();
    const copies = remote.filter((f) => isCopy(f) && (f.appProperties.device ?? mine) === mine).sort(newestFirst);
    let pruned = 0;
    for (const old of copies.slice(KEEP)) {
      await d.remove(old.id);
      pruned += 1;
    }
    store.writeState({ lastUploadAt: now().toISOString(), lastUploadName: local.name, lastError: null, lastErrorAt: null });
    laterCount = 0;
    return { name: dbName, pruned, skippedFiles };
  }

  function recordError(err: unknown): string {
    const message = describe(err);
    if (message !== 'Stopped.') store.writeState({ lastError: message, lastErrorAt: now().toISOString() });
    changed();
    return message;
  }

  /** Another try later (15 minutes, then hourly), unless Google wants a new sign-in. */
  function tryLater(): void {
    if (laterTimer !== null || store.readState().needsReconnect || !isOn()) return;
    const delay = laterDelays[Math.min(laterCount, laterDelays.length - 1)]!;
    laterCount += 1;
    laterTimer = setTimeout(() => {
      laterTimer = null;
      void autoUpload();
    }, delay);
    laterTimer.unref();
  }

  async function autoUpload(): Promise<void> {
    try {
      if (!isOn() || busy !== null) return;
      const newest = deps.newestLocalBackup();
      // already in Drive: no network call at all
      if (!newest || store.readState().lastUploadName === newest.name) return;
      await exclusive('uploading', () => uploadCopy(newest));
    } catch (err) {
      recordError(err);
      tryLater();
    }
  }

  async function backupNow(): Promise<{ name: string; pruned: number; skippedFiles: number }> {
    if (!isOn()) throw new GDriveError(store.readState().needsReconnect ? MESSAGES.reconnect : MESSAGES.notConnected);
    try {
      return await exclusive('uploading', async () => uploadCopy(deps.makeLocalBackup()));
    } catch (err) {
      const message = err instanceof GDriveError && err.message === MESSAGES.busy ? MESSAGES.busy : recordError(err);
      if (message !== MESSAGES.busy) tryLater();
      throw new GDriveError(message);
    }
  }

  function configure(input: { clientId: string; clientSecret: string }): GDriveStatus {
    const clientId = String(input?.clientId ?? '').trim();
    const clientSecret = String(input?.clientSecret ?? '').trim();
    if (clientId === '' || clientId.length > 300 || /\s/.test(clientId)) throw new GDriveError('That client ID does not look right.');
    if (clientSecret.length > 300 || /\s/.test(clientSecret)) throw new GDriveError('That client secret does not look right.');
    store.writeState({ clientId });
    if (clientSecret !== '') {
      if (!deps.sealer.available()) throw new GDriveError(MESSAGES.noSealer);
      store.writeSecrets({ clientSecret });
    }
    changed();
    return status();
  }

  async function connect(): Promise<GDriveStatus> {
    if (!deps.sealer.available()) throw new GDriveError(MESSAGES.noSealer);
    if (store.readState().clientId === '') throw new GDriveError(MESSAGES.noClientId);
    if (busy !== null) throw new GDriveError(MESSAGES.busy);
    busy = 'connecting';
    connectAbort = new AbortController();
    changed();
    let signedIn = false;
    try {
      const r = await signIn({
        endpoints: deps.endpoints,
        client: client(),
        openBrowser: deps.openBrowser,
        signal: connectAbort.signal,
        fetchImpl,
        now: () => now().getTime(),
        ...(deps.signInTimeoutMs ? { timeoutMs: deps.signInTimeoutMs } : {}),
      });
      access = { token: r.accessToken, expiresAt: r.expiresAt };
      store.writeSecrets({ refreshToken: r.refreshToken });
      signedIn = true;
      const d = drive();
      const email = await d.about().then((a) => a.email).catch(() => null);
      const keyObject = (await d.list()).find((f) => f.name === KEY_NAME);
      const kept = store.readSecrets().key;
      let keyState: GDriveState['keyState'] = keyObject ? 'needs-unlock' : 'needs-set';
      // reconnecting to the same Drive with the key still here: nothing to type
      if (kept && keyObject && keyObject.appProperties.keyId === kept.keyId) keyState = 'ready';
      else if (kept) store.writeSecrets({ key: undefined });
      store.writeState({ enabled: true, email, keyState, needsReconnect: false, lastError: null, lastErrorAt: null });
      return status();
    } catch (err) {
      // signed in but Drive could not be checked (offline): forget the half-made connection, so the
      // window shows Connect again instead of a connection with no passphrase step
      if (signedIn) {
        store.writeSecrets({ refreshToken: undefined });
        access = null;
      }
      if (err instanceof OAuthError && err.code === 'cancelled') throw new GDriveError('Sign-in was cancelled.');
      throw new GDriveError(describe(err));
    } finally {
      busy = null;
      connectAbort = null;
      changed();
    }
  }

  function cancelConnect(): void {
    connectAbort?.abort();
  }

  async function setPassphrase(passphrase: string): Promise<GDriveStatus> {
    if (typeof passphrase !== 'string' || passphrase.length < MIN_PASSPHRASE) throw new GDriveError(MESSAGES.shortPassphrase);
    if (!store.readSecrets().refreshToken) throw new GDriveError(MESSAGES.notConnected);
    try {
      await exclusive('checking', async () => {
        const d = drive();
        if ((await d.list()).some((f) => f.name === KEY_NAME)) {
          store.writeState({ keyState: 'needs-unlock' });
          throw new GDriveError(MESSAGES.keyExists);
        }
        const key = await newKey(passphrase, deps.logN);
        await uploadKeyObject(d, key);
        store.writeSecrets({ key });
        store.writeState({ keyState: 'ready', lastUploadName: null });
      });
    } catch (err) {
      throw new GDriveError(describe(err));
    }
    void autoUpload(); // the first copy goes up straight away
    return status();
  }

  async function unlock(passphrase: string): Promise<GDriveStatus> {
    if (typeof passphrase !== 'string' || passphrase === '') throw new GDriveError(MESSAGES.shortPassphrase);
    if (!store.readSecrets().refreshToken) throw new GDriveError(MESSAGES.notConnected);
    try {
      await exclusive('checking', async () => {
        const d = drive();
        const keyObject = (await d.list()).find((f) => f.name === KEY_NAME);
        if (!keyObject) {
          store.writeState({ keyState: 'needs-set' });
          throw new GDriveError(MESSAGES.noKeyYet);
        }
        const out = tmp('key');
        try {
          await d.download(keyObject.id, out);
          const key = await unlockWith(passphrase, readFileSync(out));
          store.writeSecrets({ key });
          // On a new PC the notes are still empty and the person is about to restore: what is here
          // now is not sent up as the newest copy. The next backup made on this PC is.
          store.writeState({ keyState: 'ready', lastUploadName: deps.newestLocalBackup()?.name ?? null });
        } finally {
          rmSync(out, { force: true });
        }
      });
    } catch (err) {
      throw new GDriveError(describe(err));
    }
    return status();
  }

  async function disconnect(): Promise<GDriveStatus> {
    cancelConnect();
    jobAbort.abort();
    jobAbort = new AbortController();
    if (laterTimer !== null) clearTimeout(laterTimer);
    laterTimer = null;
    laterCount = 0;
    await current?.catch(() => undefined);
    const refresh = store.readSecrets().refreshToken;
    if (refresh) await revokeToken(deps.endpoints, refresh, fetchImpl);
    access = null;
    // the client secret is configuration, not a sign-in: it stays for the next Connect
    store.writeSecrets({ refreshToken: undefined, key: undefined });
    store.writeState({ enabled: false, email: null, keyState: 'none', needsReconnect: false, lastError: null, lastErrorAt: null });
    changed();
    return status();
  }

  async function list(): Promise<GDriveCopy[]> {
    if (!store.readSecrets().refreshToken) throw new GDriveError(MESSAGES.notConnected);
    try {
      const all = await drive().list();
      return all.filter(isCopy).sort(newestFirst).map((f) => ({ id: f.id, name: f.name, createdAt: copyTime(f), sizeBytes: f.size }));
    } catch (err) {
      throw new GDriveError(describe(err));
    }
  }

  function checkSchema(path: string): void {
    const known = new Set(deps.knownSchemaVersions);
    if (readCopy(path).versions.some((v) => !known.has(v))) throw new GDriveError(MESSAGES.newer);
  }

  /** D27, D28, D29: download, decrypt, check, fetch missing files, then the local restore swap. */
  async function restore(fileId: string): Promise<{ missingFiles: number }> {
    try {
      return await exclusive('restoring', async () => {
        const key = needKey();
        const d = drive();
        const remote = await d.list();
        const copy = remote.find((f) => f.id === String(fileId ?? '') && isCopy(f));
        if (!copy) throw new GDriveError(MESSAGES.notListed);
        const enc = tmp('down');
        const plain = tmp('restore') + '.db';
        try {
          await d.download(copy.id, enc);
          try {
            await decryptFile(enc, plain, key, { gunzip: true });
          } catch (err) {
            if (err instanceof CryptoError && err.code === 'wrong-key') throw new GDriveError('This copy was encrypted with another passphrase.');
            throw new GDriveError(MESSAGES.damaged);
          }
          rmSync(enc, { force: true });
          try {
            checkBackupFile(plain);
          } catch (err) {
            throw new GDriveError(`${MESSAGES.damaged} (${err instanceof Error ? err.message : String(err)})`);
          }
          checkSchema(plain);

          // attached files missing on this PC (a new PC has none)
          const objects = new Map(remote.map((f) => [f.name, f]));
          let missingFiles = 0;
          const fetched = new Map<string, string>(); // sha256 -> a path already written this run
          for (const f of readCopy(plain).files) {
            const target = resolve(deps.dataDir, f.relPath);
            if (!target.startsWith(filesRoot + sep)) {
              missingFiles += 1;
              continue;
            }
            if (existsSync(target)) continue; // never overwrite
            const already = fetched.get(f.sha256);
            if (already) {
              mkdirSync(dirname(target), { recursive: true });
              writeFileSync(target, readFileSync(already));
              continue;
            }
            const obj = objects.get(fileObjectName(f.sha256, key));
            if (!obj) {
              missingFiles += 1;
              continue;
            }
            const down = tmp('fdown');
            const out = tmp('fplain');
            try {
              await d.download(obj.id, down);
              let sha: string;
              try {
                sha = (await decryptFile(down, out, key, { gunzip: false })).sha256;
              } catch {
                missingFiles += 1;
                continue;
              }
              if (sha !== f.sha256) {
                missingFiles += 1;
                continue;
              }
              mkdirSync(dirname(target), { recursive: true });
              renameSync(out, target);
              fetched.set(f.sha256, target);
            } finally {
              rmSync(down, { force: true });
              rmSync(out, { force: true });
            }
          }
          await deps.restoreFile(plain);
          // the window reloads now, so a gap is reported where Settings shows problems
          if (missingFiles > 0) {
            store.writeState({ lastError: `Restored, but ${missingFiles} attached ${missingFiles === 1 ? 'file was' : 'files were'} not in Google Drive.`, lastErrorAt: now().toISOString() });
          }
          return { missingFiles };
        } finally {
          rmSync(enc, { force: true });
          rmSync(plain, { force: true });
        }
      });
    } catch (err) {
      throw new GDriveError(describe(err));
    }
  }

  async function idle(): Promise<void> {
    while (current !== null) await current.catch(() => undefined);
  }

  function shutdown(): void {
    cancelConnect();
    jobAbort.abort();
    if (laterTimer !== null) clearTimeout(laterTimer);
    laterTimer = null;
  }

  return { status, configure, connect, cancelConnect, setPassphrase, unlock, disconnect, backupNow, autoUpload, list, restore, idle, shutdown };
}
