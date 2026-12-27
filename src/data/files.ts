// Uploaded files: bytes on disk under <dataDir>/files, an index row in `files`.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, extname, join, resolve, sep } from 'node:path';
import type { Ctx } from './context.ts';
import { iso } from './context.ts';
import { tx } from './db.ts';
import { fail } from './errors.ts';
import { uuidv7 } from './ids.ts';
import type { FileRow } from './types.ts';

interface Row {
  id: string; original_name: string; mime: string; size_bytes: number; sha256: string; rel_path: string; created_at: string;
}

function toFile(r: Row): FileRow {
  return { id: r.id, originalName: r.original_name, mime: r.mime, sizeBytes: r.size_bytes, sha256: r.sha256, relPath: r.rel_path, createdAt: r.created_at };
}

function needDataDir(ctx: Ctx): string {
  if (!ctx.dataDir) fail('invalid', 'There is no data folder, so files cannot be stored.');
  return ctx.dataDir as string;
}

function safeExt(name: string): string {
  const ext = extname(name).toLowerCase();
  return /^\.[a-z0-9]{1,8}$/.test(ext) ? ext : '';
}

export function importFile(ctx: Ctx, input: { bytes: Uint8Array; name: string; mime: string }): FileRow {
  const dataDir = needDataDir(ctx);
  const sha256 = createHash('sha256').update(input.bytes).digest('hex');
  const existing = ctx.db.prepare('select * from files where sha256 = ? order by seq limit 1').get<Row>(sha256);
  if (existing) {
    // The same bytes are stored already. If that file went missing on disk, put it back, and
    // count it as new so the clean-up does not take it before the block using it is saved.
    const kept = filePath(ctx, existing.id);
    if (!existsSync(kept)) {
      mkdirSync(dirname(kept), { recursive: true });
      writeFileSync(kept, input.bytes);
    }
    ctx.db.prepare('update files set created_at = ? where id = ?').run(iso(ctx), existing.id);
    return toFile(existing);
  }

  const id = uuidv7();
  // The LAST two hex characters are random; the first two are the timestamp and never vary,
  // which would put every file in one folder.
  const relPath = `files/${id.replace(/-/g, '').slice(-2)}/${id}${safeExt(input.name)}`;
  const abs = join(dataDir, ...relPath.split('/'));
  mkdirSync(dirname(abs), { recursive: true });
  writeFileSync(abs, input.bytes);
  try {
    tx(ctx.db, () => {
      ctx.db
        .prepare('insert into files (id, original_name, mime, size_bytes, sha256, rel_path, created_at) values (?, ?, ?, ?, ?, ?, ?)')
        .run(id, input.name, input.mime, input.bytes.length, sha256, relPath, iso(ctx));
    });
  } catch (err) {
    try { unlinkSync(abs); } catch { /* nothing to clean */ }
    throw err;
  }
  return toFile(ctx.db.prepare('select * from files where id = ?').get<Row>(id)!);
}

export function getFile(ctx: Ctx, fileId: string): FileRow {
  const row = ctx.db.prepare('select * from files where id = ?').get<Row>(fileId);
  if (!row) fail('not_found', 'That file is not in the library.', { fileId });
  return toFile(row as Row);
}

export function filePath(ctx: Ctx, fileId: string): string {
  const dataDir = needDataDir(ctx);
  const file = getFile(ctx, fileId);
  const root = resolve(dataDir);
  const abs = resolve(root, file.relPath);
  // Our own paths hold neither: they are Windows' way out of the folder, and notes move between systems.
  if (/[\\:]/.test(file.relPath) || !abs.startsWith(root + sep)) fail('invalid', 'That file path leads outside the data folder.', { fileId });
  return abs;
}

function ymd(d: Date): string {
  return d.toISOString().slice(0, 10).replace(/-/g, '');
}

export function sweepUnusedFiles(ctx: Ctx, days = 30): { moved: number; deleted: number } {
  const dataDir = needDataDir(ctx);
  const root = resolve(dataDir);
  const unusedDir = join(dataDir, 'files', '_unused');
  const now = ctx.now();
  const stamp = ymd(now);
  let moved = 0;
  let deleted = 0;

  // A file imported in the last day is never swept: the editor imports a pasted image first and
  // saves the block that uses it a moment later, so a brand-new file has no user yet.
  const graceStart = new Date(now.getTime() - 86_400_000).toISOString();
  const unused = ctx.db
    .prepare(
      `select id, rel_path from files f
       where f.created_at < ?
         and not exists (select 1 from block_files bf where bf.file_id = f.id)
         and not exists (select 1 from version_files vf where vf.file_id = f.id)
         and not exists (select 1 from pages p where p.icon_file_id = f.id or p.cover_file_id = f.id)
         and not exists (
           select 1 from property_values v join properties pr on pr.id = v.property_id
           where pr.type = 'files' and instr(v.value, f.id) > 0)
       order by seq`,
    )
    .all<{ id: string; rel_path: string }>(graceStart);

  for (const f of unused) {
    const src = resolve(root, f.rel_path);
    tx(ctx.db, () => {
      ctx.db.prepare('delete from files where id = ?').run(f.id);
    });
    if (!src.startsWith(root + sep)) continue; // never touch anything outside the data folder
    if (!existsSync(src)) continue; // already gone from disk: the row is cleaned up, nothing to move
    mkdirSync(unusedDir, { recursive: true });
    try {
      renameSync(src, join(unusedDir, `${stamp}_${f.id}${extname(src)}`));
      moved += 1;
    } catch {
      // leave the file where it is; it is no longer indexed but is harmless
    }
  }

  if (existsSync(unusedDir)) {
    const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
    for (const name of readdirSync(unusedDir)) {
      const m = /^(\d{4})(\d{2})(\d{2})_/.exec(name);
      if (!m) continue;
      const fileDay = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
      if ((today - fileDay) / 86_400_000 > days) {
        try {
          unlinkSync(join(unusedDir, name));
          deleted += 1;
        } catch {
          // in use or already gone: try again at the next sweep
        }
      }
    }
  }
  return { moved, deleted };
}
