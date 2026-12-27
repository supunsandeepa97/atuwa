// Which pages an export holds and what their files are called. No writing here.
//
// A page is <Title>.md, and what is inside it goes in the folder <Title>/ next to it. A database is
// <Title>.csv with its rows as pages in <Title>/. Stored files go in one folder, files/.
import type { Ctx } from './context.ts';
import { listBlocks } from './blocks.ts';
import { listProperties, loadRows } from './databases.ts';
import type { Property } from './dbtypes.ts';
import { getPage } from './pages.ts';
import { plainText } from './propertyTypes.ts';
import type { Block, Page } from './types.ts';

export type ExportFormat = 'markdown' | 'html' | 'pdf';

export interface ExportItem {
  page: Page;
  /** The page's own file, from the top of the export, with "/" between folders. */
  path: string;
  /** For a database: its table as text, the title column first. */
  table: { columns: string[]; rows: { pageId: string; cells: string[] }[] } | null;
  /** For a row: its properties with a value. */
  properties: { name: string; value: string }[];
}

export interface ExportPlan {
  items: ExportItem[];
  byId: Map<string, ExportItem>;
}

const RESERVED = /^(con|prn|aux|nul|com\d|lpt\d)$/i;
const MAX_NAME = 60;
const MAX_FOLDER = 150;

/** A name every system accepts, for a title. Never empty. */
export function fileTitle(title: string): string {
  const clean = title
    .normalize('NFC')
    .replace(/[<>:"/\\|?*\u0000-\u001f\u007f\u2028\u2029\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^[. ]+/, '');
  const short = [...clean].slice(0, MAX_NAME).join('').replace(/[. ]+$/, '');
  if (short === '') return 'Untitled';
  return RESERVED.test(short.split('.')[0]!) ? `_${short}` : short;
}

/** Hands out names that differ from each other on disks that do not tell capital letters apart. */
export class Names {
  private taken = new Map<string, Set<string>>();

  take(folder: string, base: string, ext: string): string {
    let set = this.taken.get(folder);
    if (!set) this.taken.set(folder, (set = new Set(folder === '' ? ['files', 'more'] : [])));
    let name = base;
    // the folder <name> belongs to the page too, so the name without its ending must be free
    for (let n = 2; set.has(name.toLowerCase()); n += 1) name = `${base} ${n}`;
    set.add(name.toLowerCase());
    return `${folder}${name}${ext}`;
  }
}

type FileOf = (fileId: string) => string | null;

function values(properties: Property[], row: { title: string; values: Record<string, unknown> }, pageTitle: (id: string) => string, fileOf: FileOf): string[] {
  return properties.map((p) => {
    if (p.type === 'title') return row.title;
    const v = row.values[p.id];
    if (p.type === 'checkbox') return v === true ? 'Yes' : 'No';
    if (p.type === 'text' && Array.isArray(v)) return v.map((n) => (n?.type === 'mention' ? pageTitle(n.pageId) : plainText('text', {}, [n]))).join('');
    if (p.type === 'files' && Array.isArray(v)) return v.map((f: { fileId: string; name: string }) => fileOf(f.fileId) ?? f.name).join(', ');
    return plainText(p.type, p.config as Record<string, unknown>, v);
  });
}

/**
 * `pageId` null: everything outside the trash. `fileOf` answers where a stored file used by a table goes,
 * from the top of the export (absent: tables name their files).
 */
export function planExport(ctx: Ctx, input: { pageId: string | null; withSubPages: boolean; format: ExportFormat }, fileOf: (fileId: string) => string | null = () => null): ExportPlan {
  const items: ExportItem[] = [];
  const byId = new Map<string, ExportItem>();
  const names = new Names();
  const pageExt = input.format === 'markdown' ? '.md' : '.html';
  const children = ctx.db.prepare('select id from pages where parent_id is ? and trashed_at is null and data_source_id is null order by position, id');
  const inline = ctx.db.prepare('select is_inline from databases where page_id = ?');
  const titleOf = (id: string): string => ctx.db.prepare('select title from pages where id = ?').get<{ title: string }>(id)?.title ?? '';

  // a stack, not recursion: pages can be nested very deep
  const todo: { id: string; folder: string; properties: ExportItem['properties'] }[] = [];
  const later = (list: typeof todo): void => {
    for (let i = list.length - 1; i >= 0; i -= 1) todo.push(list[i]!);
  };
  const inside = (parentId: string | null, folder: string) => children.all<{ id: string }>(parentId).map((c) => ({ id: c.id, folder, properties: [] }));
  later(input.pageId === null ? inside(null, '') : [{ id: input.pageId, folder: '', properties: [] }]);
  const deep = input.pageId === null || input.withSubPages;

  while (todo.length > 0) {
    const { id, folder, properties } = todo.pop()!;
    const page = getPage(ctx, id);
    const isDb = page.kind === 'database';
    const path = names.take(folder, fileTitle(page.title), isDb && input.format === 'markdown' ? '.csv' : pageExt);
    const own = `${path.slice(0, path.lastIndexOf('.'))}/`;
    // very deep pages start again at the top: longer paths cannot be opened everywhere
    const below = own.length > MAX_FOLDER ? 'More/' : own;
    const item: ExportItem = { page, path, table: null, properties };
    items.push(item);
    byId.set(id, item);
    if (!isDb) {
      // an inline database is part of what the page shows, so it always comes along
      later(inside(id, below).filter((c) => deep || inline.get<{ is_inline: number }>(c.id)?.is_inline === 1));
      continue;
    }
    const sources = ctx.db.prepare('select id from data_sources where database_id = ? order by position, id').all<{ id: string }>(id);
    const rows: typeof todo = [];
    for (const s of sources.slice(0, 1)) {
      const list = listProperties(ctx, s.id);
      const props = [...list.filter((p) => p.type === 'title'), ...list.filter((p) => p.type !== 'title')];
      item.table = { columns: props.map((p) => p.name), rows: [] };
      for (const r of loadRows(ctx, s.id)) {
        const cells = values(props, r, titleOf, (fileId) => {
          const to = fileOf(fileId);
          return to === null ? null : relativeHref(path, to);
        });
        item.table.rows.push({ pageId: r.id, cells });
        rows.push({ id: r.id, folder: below, properties: props.flatMap((p, i) => (p.type === 'title' || cells[i] === '' || (p.type === 'checkbox' && cells[i] === 'No') ? [] : [{ name: p.name, value: cells[i]! }])) });
      }
    }
    if (deep) later(rows);
  }
  return { items, byId };
}

/** Blocks of a page as a tree. */
export interface Node {
  block: Block;
  children: Node[];
}

export function blockTree(blocks: Block[]): Node[] {
  const nodes = new Map<string, Node>();
  const top: Node[] = [];
  for (const block of blocks) {
    const node: Node = { block, children: [] };
    nodes.set(block.id, node);
    (block.parentBlockId === null ? top : (nodes.get(block.parentBlockId)?.children ?? top)).push(node);
  }
  return top;
}

export function pageTree(ctx: Ctx, pageId: string): Node[] {
  return blockTree(listBlocks(ctx, pageId));
}

/** What a writer asks about other pages and files. */
export interface Links {
  title: (pageId: string) => string;
  /** Where a page of the export is, from the page being written; null when it is not in the export. */
  page: (pageId: string) => string | null;
  file: (fileId: string) => { href: string; name: string } | null;
}

/** A path from one file of the export to another, as a link. */
export function relativeHref(from: string, to: string): string {
  const a = from.split('/').slice(0, -1);
  const b = to.split('/');
  let i = 0;
  while (i < a.length && i < b.length - 1 && a[i] === b[i]) i += 1;
  return [...a.slice(i).map(() => '..'), ...b.slice(i).map((s) => encodeURIComponent(s).replace(/[()'*!]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`))].join('/');
}
