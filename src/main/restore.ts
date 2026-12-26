// Puts a backup in place of notes.db, safely. Pure Node (no Electron), so it is unit tested.
//
// Order (the current data must survive any failure):
//   1. the chosen backup is found by NAME in the backups list (never a path from the window)
//   2. it is copied to a temp file next to notes.db and that copy is checked (opens, integrity_check ok,
//      has the pages table). The backup itself is never touched, so the next step cannot prune it
//      from under us.
//   3. a fresh backup of the current data is written (backup.now), then the database is closed
//   4. notes.db is copied aside (notes.db.before-restore), its -wal / -shm files are taken away, and
//      the checked copy is renamed over it in one step: at no moment is there no notes.db
//   5. the database is opened again (migrations run). If that throws, the old files are put back and
//      opened again, and the error is passed on.
import { copyFileSync, existsSync, mkdirSync, readdirSync, renameSync, rmSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export interface RestoreDeps {
  dataDir: string;
  /** Backup file names the data layer lists (backup.list); the name must be one of them. */
  listNames: () => string[];
  /** Writes a backup of the current data; returns its path. */
  backupNow: () => string;
  /** Folds the write-ahead log back and closes the open database. */
  closeDb: () => void;
  /** Opens notes.db again (and runs migrations). */
  openDb: () => void;
}

const SIDE = ['-wal', '-shm'];

/** Opens a candidate database file read-only and checks that it is a usable notes database. */
export function checkBackupFile(path: string): void {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const row = db.prepare('PRAGMA integrity_check').get() as Record<string, unknown> | undefined;
    const verdict = row ? String(Object.values(row)[0]) : '';
    if (verdict !== 'ok') throw new Error(`the backup file is damaged (${verdict || 'no answer'})`);
    const pages = db.prepare("select count(*) as c from sqlite_master where type = 'table' and name = 'pages'").get() as { c: number };
    if (pages.c !== 1) throw new Error('the file is not a notes backup');
  } finally {
    db.close();
  }
}

export function restoreBackup(deps: RestoreDeps, name: string): { safetyBackup: string } {
  if (typeof name !== 'string' || !deps.listNames().includes(name)) throw new Error('That backup is not in the list.');
  return restoreFromFile(deps, join(deps.dataDir, 'backups', name));
}

/**
 * The swap itself, for a database file the main process made or chose (a local backup by name, or
 * a copy downloaded from Google Drive and already decrypted). Never a path from the window.
 */
export function restoreFromFile(deps: Omit<RestoreDeps, 'listNames'>, source: string): { safetyBackup: string } {
  const live = join(deps.dataDir, 'notes.db');
  const incoming = join(deps.dataDir, 'notes.db.restoring');
  const aside = join(deps.dataDir, 'notes.db.before-restore');

  // 2. copy, then check the copy
  rmSync(incoming, { force: true });
  copyFileSync(source, incoming);
  try {
    checkBackupFile(incoming);
  } catch (err) {
    rmSync(incoming, { force: true });
    throw err;
  }

  // 3. fresh backup of what is there now, then close
  const safetyBackup = deps.backupNow();
  deps.closeDb();

  // 4. swap
  let copiedAside = false;
  try {
    rmSync(aside, { force: true });
    for (const s of SIDE) rmSync(aside + s, { force: true });
    copyFileSync(live, aside);
    for (const s of SIDE) if (existsSync(live + s)) copyFileSync(live + s, aside + s);
    copiedAside = true;
    for (const s of SIDE) rmSync(live + s, { force: true });
    renameSync(incoming, live); // replaces notes.db in one step
    // 5. reopen on the restored file
    deps.openDb();
    return { safetyBackup };
  } catch (err) {
    // put the current data back exactly as it was (only if it was copied; otherwise nothing was touched)
    try {
      if (copiedAside) {
        for (const s of SIDE) rmSync(live + s, { force: true });
        renameSync(aside, live);
        for (const s of SIDE) if (existsSync(aside + s)) renameSync(aside + s, live + s);
      }
    } finally {
      rmSync(incoming, { force: true });
      deps.openDb();
    }
    throw err;
  }
}

/** Puts back attached files that are missing from files\ and are still in backups\files. Returns how many. */
export function restoreMissingFiles(dataDir: string, relPaths: string[]): number {
  const root = resolve(dataDir, 'files') + sep;
  let back = 0;
  for (const rel of relPaths) {
    const target = resolve(dataDir, rel);
    const copy = resolve(dataDir, 'backups', rel);
    if (!target.startsWith(root) || existsSync(target) || !existsSync(copy)) continue;
    try {
      mkdirSync(dirname(target), { recursive: true });
      copyFileSync(copy, target + '.partial');
      renameSync(target + '.partial', target);
      back += 1;
    } catch {
      rmSync(target + '.partial', { force: true }); // the others can still come back
    }
  }
  return back;
}

// ----- when notes.db cannot be opened at all -----

/** Copies the notes can come back from, newest first. */
function copies(dataDir: string): string[] {
  const dir = join(dataDir, 'backups');
  const names = existsSync(dir) ? readdirSync(dir) : [];
  const key = (n: string): string => n.replace(/(\d{8}-\d{6})(?:-(\d+))?\.db$/, (_, d: string, i?: string) => `${d}-${(i ?? '1').padStart(6, '0')}`);
  const newest = (re: RegExp): string[] => names.filter((n) => re.test(n)).sort((a, b) => (key(a) < key(b) ? 1 : -1)).map((n) => join(dir, n));
  return [
    ...newest(/^notes-\d{8}-\d{6}(-\d+)?\.db$/),
    ...newest(/^notes-before-migration-\d+-\d{8}-\d{6}(-\d+)?\.db$/),
    join(dataDir, 'notes.db.before-restore'),
  ].filter((p) => existsSync(p));
}

/** True when there is no notes.db but there are copies of one: an empty new one must not be made in silence. */
export function notesMissing(dataDir: string): boolean {
  return !existsSync(join(dataDir, 'notes.db')) && copies(dataDir).length > 0;
}

/**
 * Puts the newest copy that is sound in place of a damaged or missing notes.db. The damaged file is
 * kept (notes-damaged-<time>.db) together with its -wal and -shm: left behind, those would be
 * replayed into the backup and damage it too. Null when no copy is sound; nothing is changed then.
 */
export function recoverNewest(dataDir: string, now: Date): string | null {
  const live = join(dataDir, 'notes.db');
  const incoming = join(dataDir, 'notes.db.restoring');
  for (const from of copies(dataDir)) {
    try {
      rmSync(incoming, { force: true });
      copyFileSync(from, incoming);
      checkBackupFile(incoming);
    } catch {
      rmSync(incoming, { force: true });
      continue;
    }
    const damaged = join(dataDir, `notes-damaged-${now.toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '-')}.db`);
    if (existsSync(live)) copyFileSync(live, damaged);
    for (const s of SIDE) if (existsSync(live + s)) renameSync(live + s, damaged + s);
    renameSync(incoming, live);
    return from;
  }
  return null;
}
