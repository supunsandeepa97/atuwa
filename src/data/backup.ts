// Daily backups: a VACUUM INTO copy of the database plus a copy-if-missing of the uploaded files.
import { copyFileSync, existsSync, mkdirSync, readdirSync, renameSync, statSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import type { Ctx } from './context.ts';
import { fail } from './errors.ts';

const NAME = /^notes-(\d{8})-(\d{6})(?:-(\d+))?\.db$/;

function needDataDir(ctx: Ctx): string {
  if (!ctx.dataDir) fail('invalid', 'There is no data folder, so backups cannot be made.');
  return ctx.dataDir as string;
}

function stamp(d: Date): string {
  const p = (n: number, w = 2) => String(n).padStart(w, '0');
  return `${p(d.getUTCFullYear(), 4)}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}-${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}`;
}

/** Copies made once before an update changed the notes file. Listed for restoring, never rotated out. */
const MIGRATION_NAME = /^notes-before-migration-\d{3}-(\d{8})-(\d{6})(?:-(\d+))?\.db$/;

/** Backup files in the folder, oldest first. Sorted by time stamp, then by the -2, -3 counter. */
function scan(backups: string, pattern: RegExp = NAME): { name: string; ts: string; n: number }[] {
  if (!existsSync(backups)) return [];
  const out: { name: string; ts: string; n: number }[] = [];
  for (const name of readdirSync(backups)) {
    const m = pattern.exec(name);
    if (m) out.push({ name, ts: `${m[1]}-${m[2]}`, n: m[3] ? Number(m[3]) : 1 });
  }
  return out.sort((a, b) => (a.ts !== b.ts ? (a.ts < b.ts ? -1 : 1) : a.n - b.n));
}

/** The end of a file still being written. A copy gets its real name only once it is whole. */
const PARTIAL = '.partial';
/** However many days are kept, the newest few copies stay too (several made on one day). */
const NEWEST_KEPT = 5;

function drop(path: string): boolean {
  try {
    unlinkSync(path);
    return true;
  } catch {
    return false; // not there, or locked by something else: it goes at the next backup
  }
}

/** Copies what is not there yet (or was only half copied). Returns how many files could not be copied. */
function copyMissing(srcDir: string, destDir: string, skipTop: string[]): number {
  let missed = 0;
  mkdirSync(destDir, { recursive: true });
  for (const entry of readdirSync(srcDir, { withFileTypes: true })) {
    if (skipTop.includes(entry.name)) continue;
    const src = join(srcDir, entry.name);
    const dest = join(destDir, entry.name);
    if (entry.isDirectory()) missed += copyMissing(src, dest, []);
    else if (entry.isFile()) {
      try {
        if (existsSync(dest) && statSync(dest).size === statSync(src).size) continue;
        copyFileSync(src, dest + PARTIAL);
        renameSync(dest + PARTIAL, dest);
      } catch {
        // one locked file or a full disk must not stop the rest of the backup
        drop(dest + PARTIAL);
        missed += 1;
      }
    }
  }
  return missed;
}

/** The newest copy of each of the last `days` days that have one, and the newest few of all. */
function keepers(all: { name: string; ts: string }[], days: number): Set<string> {
  const keep = new Set<string>();
  const seen = new Set<string>();
  [...all].reverse().forEach((b, i) => {
    const day = b.ts.slice(0, 8);
    if (i < Math.min(NEWEST_KEPT, days)) keep.add(b.name);
    if (!seen.has(day) && seen.size < days) keep.add(b.name);
    seen.add(day);
  });
  return keep;
}

/** Copies the database and the files. Keeps one copy a day for `keepDays` days, plus the newest few. */
export function backupNow(ctx: Ctx, keepDays = 14): { path: string; removed: number; missedFiles: number } {
  const dataDir = needDataDir(ctx);
  const backups = join(dataDir, 'backups');
  mkdirSync(backups, { recursive: true });

  const base = `notes-${stamp(ctx.now())}`;
  let target = join(backups, `${base}.db`);
  for (let n = 2; existsSync(target); n += 1) target = join(backups, `${base}-${n}.db`);
  for (const name of readdirSync(backups)) if (name.endsWith(PARTIAL)) drop(join(backups, name)); // an interrupted backup
  // VACUUM cannot run inside a transaction, so no tx() here.
  const partial = target + PARTIAL;
  try {
    ctx.db.exec(`VACUUM INTO '${partial.replace(/'/g, "''")}'`);
    renameSync(partial, target);
  } catch (err) {
    drop(partial);
    throw err;
  }

  const filesDir = join(dataDir, 'files');
  const missedFiles = existsSync(filesDir) ? copyMissing(filesDir, join(backups, 'files'), ['_unused']) : 0;

  const all = scan(backups);
  const keep = keepers(all, Math.max(1, Math.floor(keepDays)));
  let removed = 0;
  for (const old of all) {
    const p = join(backups, old.name);
    if (keep.has(old.name) || p === target) continue; // never the backup just made
    if (drop(p)) removed += 1;
  }
  return { path: target, removed, missedFiles };
}

export function listBackups(ctx: Ctx): { path: string; name: string; sizeBytes: number; createdAt: string; beforeUpdate: boolean }[] {
  const backups = join(needDataDir(ctx), 'backups');
  const daily = scan(backups).map((b) => ({ ...b, beforeUpdate: false }));
  const updates = scan(backups, MIGRATION_NAME).map((b) => ({ ...b, beforeUpdate: true }));
  return [...daily, ...updates]
    .sort((a, b) => (a.ts !== b.ts ? (a.ts < b.ts ? 1 : -1) : b.n - a.n))
    .map((b) => {
      const p = join(backups, b.name);
      const d = b.ts;
      const createdAt = `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}T${d.slice(9, 11)}:${d.slice(11, 13)}:${d.slice(13, 15)}.000Z`;
      return { path: p, name: b.name, sizeBytes: statSync(p).size, createdAt, beforeUpdate: b.beforeUpdate };
    });
}
