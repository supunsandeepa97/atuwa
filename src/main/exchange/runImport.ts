// An import from what was picked to the pages in the notes. No Electron here.
// The slow part (reading files) comes first and changes no page; the pages are then made in one go,
// all or none.
import type { Ctx } from '../../data/context.ts';
import { DataError } from '../../data/errors.ts';
import { importFile } from '../../data/files.ts';
import { isText, planImport, writeImport } from '../../data/importTree.ts';
import type { FileKind, ImportResult, StoredFile } from '../../data/importTree.ts';
import type { Changes, FileRow } from '../../data/types.ts';
import { kindOfMime, MAX_IMPORT_BYTES, mimeForName, safeFileName, storedMime } from '../media.ts';
import { decodeText, MAX_TEXT_BYTES, openSource } from './readSource.ts';
import type { JobHooks } from './writeExport.ts';

export interface ImportReport extends ImportResult {
  files: number;
  /** Files no page uses. */
  unused: number;
  /** Files that were too large, by name. */
  skipped: string[];
}

export interface ImportJob {
  path: string;
  names: { title: string; tags: string; view: string };
  /** Called for each newly stored file. */
  onStored: (row: FileRow) => void;
  /** Called once, right before the first change to the notes. */
  beforeWrite: () => void;
}

export async function runImport(ctx: Ctx, job: ImportJob, hooks: JobHooks): Promise<{ report: ImportReport; changes: Changes }> {
  const source = await openSource(job.path);
  try {
    const paths = [...source.sizes.keys()];
    const skipped: string[] = [];
    const texts = new Map<string, string>();
    const wanted = paths.filter(isText);
    if (wanted.length === 0) {
      throw new DataError('invalid', paths.some((p) => /\.html?$/i.test(p))
        ? 'There are web pages (HTML) in there, but no Markdown files. In Notion, choose the format "Markdown & CSV" for the export.'
        : 'There are no Markdown or CSV files in there.');
    }
    for (const [i, p] of wanted.entries()) {
      hooks.check();
      if (source.sizes.get(p)! > MAX_TEXT_BYTES) skipped.push(p);
      else texts.set(p, decodeText(await source.read(p, MAX_TEXT_BYTES)));
      hooks.progress(i + 1, wanted.length);
    }
    const plan = planImport({ name: source.name, paths: paths.filter((p) => !skipped.includes(p)), texts, kindOf: (n) => kindOfMime(mimeForName(n)) as FileKind });

    job.beforeWrite();
    const stored = new Map<string, StoredFile>();
    for (const [i, p] of plan.used.entries()) {
      hooks.check();
      if (source.sizes.get(p)! > MAX_IMPORT_BYTES) skipped.push(p);
      else {
        const bytes = await source.read(p, MAX_IMPORT_BYTES);
        const name = safeFileName(p.slice(p.lastIndexOf('/') + 1));
        const row = importFile(ctx, { bytes, name, mime: storedMime(name, bytes) });
        job.onStored(row);
        stored.set(p, { id: row.id, name, kind: kindOfMime(row.mime) as FileKind });
      }
      hooks.progress(i + 1, plan.used.length);
    }
    hooks.check();
    const { result, changes } = writeImport(ctx, plan, { fileId: (p) => stored.get(p) ?? null, names: job.names });
    return { report: { ...result, files: stored.size, unused: plan.unused.length, skipped: skipped.map((p) => p.slice(p.lastIndexOf('/') + 1)) }, changes };
  } finally {
    source.close();
  }
}
