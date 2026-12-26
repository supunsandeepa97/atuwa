// Puts a backup in place of notes.db, safely. Pure Node (no Electron), so it is unit tested.
//
// Order (the current data must survive any failure):
//   1. the chosen backup is found by NAME in the backups list (never a path from the window)
//   2. it is copied to a temp file next to notes.db and that copy is checked (opens, integrity_check ok,
//      has the pages table). The backup itself is never touched, so the next step cannot prune it
//      from under us.
//   3. a fresh backup of the current data is written (backup.now), then the database is closed
//   4. notes.db is renamed aside (notes.db.before-restore), the checked copy is renamed in, and any
//      stale -wal / -shm files of the old database are moved aside with it
//   5. the database is opened again (migrations run). If that throws, the old files are put back and
//      opened again, and the error is passed on.
import { copyFileSync, existsSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';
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
  let movedAside = false;
  try {
    rmSync(aside, { force: true });
    for (const s of SIDE) rmSync(aside + s, { force: true });
    renameSync(live, aside);
    movedAside = true;
    for (const s of SIDE) if (existsSync(live + s)) renameSync(live + s, aside + s);
    renameSync(incoming, live);
    // 5. reopen on the restored file
    deps.openDb();
    return { safetyBackup };
  } catch (err) {
    // put the current data back exactly as it was (only if it was moved; otherwise it never left)
    try {
      if (movedAside) {
        for (const s of SIDE) rmSync(live + s, { force: true });
        rmSync(live, { force: true });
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
