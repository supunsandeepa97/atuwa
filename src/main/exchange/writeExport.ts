// Writes an export to a folder. No Electron here: what makes the PDF is handed in.
// Nothing that exists is ever overwritten: every name is tried until one is free.
import { closeSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, openSync, rmSync, writeFileSync, writeSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Ctx } from '../../data/context.ts';
import { writeCsv } from '../../data/csv.ts';
import { isDataError } from '../../data/errors.ts';
import { fileTitle, Names, pageTree, planExport, relativeHref } from '../../data/exportPlan.ts';
import type { ExportFormat, ExportItem, Links } from '../../data/exportPlan.ts';
import { filePath, getFile } from '../../data/files.ts';
import { blocksHtml, documentEnd, documentStart, sectionHtml, tableHtml } from '../../data/htmlOut.ts';
import { pageMarkdown } from '../../data/markdownOut.ts';

export interface ExportJob {
  /** null: every page outside the trash. */
  pageId: string | null;
  withSubPages: boolean;
  format: ExportFormat;
  /** The folder the person picked. */
  folder: string;
  /** What an export of everything is called. */
  allName: string;
}

export interface ExportResult {
  /** The file or folder that was written. */
  path: string;
  pages: number;
  files: number;
  /** Stored files that are not on this disk any more, by name. */
  missing: string[];
}

export interface JobHooks {
  progress: (done: number, total: number) => void;
  /** Throws when the person stopped the job. */
  check: () => void;
}

const breathe = (): Promise<void> => new Promise((done) => setImmediate(done));

/** The first of name, "name 2", "name 3" ... that `make` can create. */
function firstFree(folder: string, name: string, ext: string, make: (path: string) => void): string {
  for (let n = 1; ; n += 1) {
    const path = join(folder, `${name}${n === 1 ? '' : ` ${n}`}${ext}`);
    try {
      make(path);
      return path;
    } catch (err) {
      if ((err as { code?: string }).code !== 'EEXIST' || n > 9999) throw err;
    }
  }
}

/** The stored files an export uses, and what they are called in it. */
class Stored {
  readonly placed = new Map<string, { from: string; to: string; name: string }>();
  readonly missing = new Map<string, string>();
  private names = new Names();
  private ctx: Ctx;

  constructor(ctx: Ctx) {
    this.ctx = ctx;
  }

  get(fileId: string): { from: string; to: string; name: string } | null {
    const known = this.placed.get(fileId);
    if (known || fileId === '' || this.missing.has(fileId)) return known ?? null;
    let name = '';
    try {
      name = getFile(this.ctx, fileId).originalName;
      const from = filePath(this.ctx, fileId);
      if (!existsSync(from)) throw new Error('gone');
      const ext = /\.[A-Za-z0-9]{1,10}$/.exec(name)?.[0] ?? '';
      const file = { from, to: this.names.take('files/', fileTitle(name.slice(0, name.length - ext.length)), ext), name };
      this.placed.set(fileId, file);
      return file;
    } catch {
      this.missing.set(fileId, name || fileId);
      return null;
    }
  }
}

export async function writeExport(ctx: Ctx, job: ExportJob, hooks: JobHooks, makePdf: (html: string, pdf: string) => Promise<void>): Promise<ExportResult> {
  const stored = new Stored(ctx);
  const plan = planExport(ctx, job, job.format === 'pdf' ? undefined : (fileId) => stored.get(fileId)?.to ?? null);
  const { items, byId } = plan;
  const first = items[0];
  const name = job.pageId === null || first === undefined ? job.allName : fileTitle(first.page.title);
  const total = items.length;

  const linksFrom = (item: ExportItem): Links => ({
    title: (id) => byId.get(id)?.page.title ?? titleOf(ctx, id),
    page: (id) => {
      const to = byId.get(id);
      if (!to) return null;
      return job.format === 'pdf' ? `#p-${id}` : relativeHref(item.path, to.path);
    },
    file: (id) => {
      const f = stored.get(id);
      if (!f) return null;
      // a PDF stands alone: its pictures are inside it, other files are only named
      if (job.format === 'pdf') return { href: pathToFileURL(f.from).toString(), name: f.name };
      return { href: relativeHref(item.path, f.to), name: f.name };
    },
  });

  const html = (item: ExportItem): string => {
    const links = linksFrom(item);
    const db = (id: string): string | null => {
      const table = byId.get(id)?.table;
      return table ? tableHtml(table, links) : null;
    };
    const p = item.page;
    const image = (id: string | null): string | null => (id === null ? null : (links.file(id)?.href ?? null));
    return sectionHtml(
      { id: p.id, title: p.title, icon: p.iconEmoji, iconImage: image(p.iconFileId), cover: image(p.coverFileId), font: p.font, properties: item.properties },
      item.table ? tableHtml(item.table, links) : blocksHtml(pageTree(ctx, p.id), links, { database: db, linkFiles: job.format !== 'pdf' }),
    );
  };

  if (job.format === 'pdf') {
    const temp = mkdtempSync(join(tmpdir(), 'atuwa-pdf-'));
    try {
      const source = join(temp, 'page.html');
      const fd = openSync(source, 'w');
      try {
        writeSync(fd, documentStart(name));
        for (const [i, item] of items.entries()) {
          hooks.check();
          writeSync(fd, html(item));
          hooks.progress(i + 1, total);
          await breathe();
        }
        writeSync(fd, documentEnd());
      } finally {
        closeSync(fd);
      }
      const made = join(temp, 'page.pdf');
      await makePdf(source, made);
      hooks.check();
      const path = firstFree(job.folder, name, '.pdf', (p) => copyFileSync(made, p, 1)); // 1: COPYFILE_EXCL
      return { path, pages: total, files: 0, missing: [...stored.missing.values()] };
    } finally {
      rmSync(temp, { recursive: true, force: true });
    }
  }

  const text = (item: ExportItem): string => {
    if (job.format === 'html') return `${documentStart(item.page.title)}${html(item)}${documentEnd()}`;
    if (item.table) return writeCsv([item.table.columns, ...item.table.rows.map((r) => r.cells)]);
    return pageMarkdown({ title: item.page.title, properties: item.properties }, pageTree(ctx, item.page.id), linksFrom(item));
  };

  // one page without files is one file; anything more gets a folder of its own
  if (total === 1 && job.pageId !== null) {
    const only = text(items[0]!);
    if (stored.placed.size === 0) {
      const ext = items[0]!.path.slice(items[0]!.path.lastIndexOf('.'));
      const path = firstFree(job.folder, name, ext, (p) => writeFileSync(p, only, { flag: 'wx' }));
      hooks.progress(1, 1);
      return { path, pages: 1, files: 0, missing: [...stored.missing.values()] };
    }
  }
  const root = firstFree(job.folder, name, '', (p) => mkdirSync(p));
  for (const [i, item] of items.entries()) {
    hooks.check();
    const to = join(root, ...item.path.split('/'));
    mkdirSync(dirname(to), { recursive: true });
    try {
      writeFileSync(to, text(item), { flag: 'wx' });
    } catch (err) {
      // deleted for ever while the export ran
      if (!isDataError(err)) throw err;
    }
    hooks.progress(i + 1, total);
    await breathe();
  }
  if (stored.placed.size > 0) mkdirSync(join(root, 'files'), { recursive: true });
  for (const f of stored.placed.values()) {
    hooks.check();
    copyFileSync(f.from, join(root, ...f.to.split('/')), 1);
    await breathe();
  }
  return { path: root, pages: total, files: stored.placed.size, missing: [...stored.missing.values()] };
}

function titleOf(ctx: Ctx, pageId: string): string {
  return ctx.db.prepare('select title from pages where id = ?').get<{ title: string }>(pageId)?.title ?? '';
}
