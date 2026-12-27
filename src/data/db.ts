// Opens the database, sets the per-connection pragmas and runs migrations.
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openSqlite } from './sqlite.ts';
import type { Sqlite } from './sqlite.ts';

export interface Migration {
  version: number;
  name: string;
  /** Absolute path of the .sql file. */
  file: string;
}

// The schema lives only in the .sql files in schema/, one per migration. The packaged app swaps these paths for its bundled copies.
export const MIGRATIONS: Migration[] = [
  {
    version: 1,
    name: 'phase 1: pages, blocks, links, files, tabs, search',
    file: fileURLToPath(new URL('../../schema/001_pages.sql', import.meta.url)),
  },
  {
    version: 2,
    name: 'phase 2: databases, data sources, properties, values, views',
    file: fileURLToPath(new URL('../../schema/002_databases.sql', import.meta.url)),
  },
  {
    version: 3,
    name: 'search: whole words in every script',
    file: fileURLToPath(new URL('../../schema/003_search_scripts.sql', import.meta.url)),
  },
  {
    version: 4,
    name: 'page history',
    file: fileURLToPath(new URL('../../schema/004_history.sql', import.meta.url)),
  },
];

export interface OpenOptions {
  /**
   * Folder for the safety copy written before a migration runs on a database that already holds
   * data (phase 1 file opened by a phase 2 app). Null or absent: no copy (memory and test databases).
   */
  backupDir?: string | null;
  /** The clock for the copy's name (tests). */
  now?: () => Date;
}

/** `file` is a path, or ':memory:' for tests. */
export function openDatabase(file: string, migrations: Migration[] = MIGRATIONS, opts: OpenOptions = {}): Sqlite {
  const db = openSqlite(file);
  try {
    db.exec('PRAGMA foreign_keys = ON');
    db.exec('PRAGMA busy_timeout = 5000');
    if (file !== ':memory:') {
      db.exec('PRAGMA journal_mode = WAL');
      db.exec('PRAGMA synchronous = NORMAL');
    }
    const pending = pendingMigrations(db, migrations);
    if (pending.length > 0 && opts.backupDir && appliedVersions(db).size > 0) {
      backupBeforeMigrate(db, opts.backupDir, pending[0]!.version, (opts.now ?? (() => new Date()))());
    }
    migrate(db, migrations);
  } catch (err) {
    db.close();
    throw err;
  }
  return db;
}

function appliedVersions(db: Sqlite): Set<number> {
  const has = db
    .prepare("select count(*) as c from sqlite_master where type = 'table' and name = 'schema_migrations'")
    .get<{ c: number }>();
  return new Set<number>(
    has && has.c > 0
      ? db.prepare('select version from schema_migrations').all<{ version: number }>().map((r) => r.version)
      : [],
  );
}

/**
 * Migrations this database has not had yet, in order. Refuses a database written by a NEWER app
 * (a version this app does not know): opening it could lose what that app stored.
 */
export function pendingMigrations(db: Sqlite, migrations: Migration[] = MIGRATIONS): Migration[] {
  const applied = appliedVersions(db);
  const known = new Set(migrations.map((m) => m.version));
  const unknown = [...applied].filter((v) => !known.has(v)).sort((a, b) => a - b);
  if (unknown.length > 0) {
    throw new Error(
      `This notes file was written by a newer version of the app (schema ${unknown.join(', ')}). ` +
        'Open it with that version, or restore an older backup.',
    );
  }
  return [...migrations].sort((a, b) => a.version - b.version).filter((m) => !applied.has(m.version));
}

/**
 * Copies the whole database to <backupDir>
otes-before-migration-<NNN>-<stamp>.db before a
 * migration changes it. The name does not match the daily backups, so the 14-copy rotation never
 * removes it. Returns the path.
 */
export function backupBeforeMigrate(db: Sqlite, backupDir: string, version: number, now: Date): string {
  mkdirSync(backupDir, { recursive: true });
  const p = (n: number, w = 2) => String(n).padStart(w, '0');
  const stamp = `${p(now.getUTCFullYear(), 4)}${p(now.getUTCMonth() + 1)}${p(now.getUTCDate())}-${p(now.getUTCHours())}${p(now.getUTCMinutes())}${p(now.getUTCSeconds())}`;
  const base = `notes-before-migration-${String(version).padStart(3, '0')}-${stamp}`;
  let target = join(backupDir, `${base}.db`);
  for (let n = 2; existsSync(target); n += 1) target = join(backupDir, `${base}-${n}.db`);
  db.exec(`VACUUM INTO '${target.replace(/'/g, "''")}'`);
  return target;
}

export function migrate(db: Sqlite, migrations: Migration[] = MIGRATIONS): number[] {
  const ran: number[] = [];
  for (const m of pendingMigrations(db, migrations)) {
    const sql = readFileSync(m.file, 'utf8');
    tx(db, () => {
      db.exec(sql);
      // schema.sql records itself; later migration files need not.
      db.prepare(
        "insert or ignore into schema_migrations (version, name, applied_at) values (?, ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))",
      ).run(m.version, m.name);
    });
    ran.push(m.version);
  }
  return ran;
}

const depth = new WeakMap<Sqlite, number>();

/**
 * Runs fn in one transaction. Nested calls join the outer transaction through a savepoint,
 * so every data function can wrap itself in tx() and still be composed by a caller.
 * Anything thrown rolls back and is re-thrown.
 */
export function tx<T>(db: Sqlite, fn: () => T): T {
  const d = depth.get(db) ?? 0;
  const sp = `sp_${d}`;
  db.exec(d === 0 ? 'BEGIN IMMEDIATE' : `SAVEPOINT ${sp}`);
  depth.set(db, d + 1);
  try {
    const result = fn();
    db.exec(d === 0 ? 'COMMIT' : `RELEASE ${sp}`);
    return result;
  } catch (err) {
    try {
      db.exec(d === 0 ? 'ROLLBACK' : `ROLLBACK TO ${sp}; RELEASE ${sp}`);
    } catch {
      // the original error matters more than a failed rollback
    }
    throw err;
  } finally {
    depth.set(db, d);
  }
}
