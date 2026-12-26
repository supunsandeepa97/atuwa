// Daily backups: a VACUUM INTO copy of the database plus a copy-if-missing of the uploaded files.
import { copyFileSync, existsSync, mkdirSync, readdirSync, statSync, unlinkSync } from 'node:fs';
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

function copyMissing(srcDir: string, destDir: string, skipTop: string[]): void {
  mkdirSync(destDir, { recursive: true });
  for (const entry of readdirSync(srcDir, { withFileTypes: true })) {
    if (skipTop.includes(entry.name)) continue;
    const src = join(srcDir, entry.name);
    const dest = join(destDir, entry.name);
    if (entry.isDirectory()) copyMissing(src, dest, []);
    else if (entry.isFile() && !existsSync(dest)) copyFileSync(src, dest);
  }
}

export function backupNow(ctx: Ctx, keep = 14): { path: string; removed: number } {
  const dataDir = needDataDir(ctx);
  const backups = join(dataDir, 'backups');
  mkdirSync(backups, { recursive: true });

  const base = `notes-${stamp(ctx.now())}`;
  let target = join(backups, `${base}.db`);
  for (let n = 2; existsSync(target); n += 1) target = join(backups, `${base}-${n}.db`);
  // VACUUM cannot run inside a transaction, so no tx() here.
  ctx.db.exec(`VACUUM INTO '${target.replace(/'/g, "''")}'`);

  const filesDir = join(dataDir, 'files');
  if (existsSync(filesDir)) copyMissing(filesDir, join(backups, 'files'), ['_unused']);

  const all = scan(backups);
  const excess = Math.max(0, all.length - Math.max(1, Math.floor(keep)));
  let removed = 0;
  for (const old of all.slice(0, excess)) {
    const p = join(backups, old.name);
    if (p === target) continue; // never remove the backup just made
    try {
      unlinkSync(p);
      removed += 1;
    } catch {
      // locked by something else: it will go at the next backup
    }
  }
  return { path: target, removed };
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
