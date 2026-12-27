// Turns a folder of Markdown and CSV files (a Notion export, an Obsidian folder, Atuwa's own export)
// into pages. Two steps, so that the slow part waits on the disk and the writing is one transaction:
//   planImport   reads what the files say and works out the tree of pages. Changes nothing.
//   writeImport  makes the pages, all of them or none, under one new top-level page.
import { listBlocks, saveBlocks } from './blocks.ts';
import { mergeChanges } from './commands.ts';
import type { Ctx } from './context.ts';
import { readCsv } from './csv.ts';
import { createDatabase, createProperty, createRow, deleteProperty, deletePropertyForever, freeName, updateProperty } from './databases.ts';
import type { OptionColour, PropertyType, SelectOption } from './dbtypes.ts';
import { tx } from './db.ts';
import { fileTitle } from './exportPlan.ts';
import { uuidv7 } from './ids.ts';
import { PAGE_KEY, readMarkdown } from './markdownIn.ts';
import type { NewBlock, Resolver, Target } from './markdownIn.ts';
import { keysBetween } from './order.ts';
import { createPage } from './pages.ts';
import { isDateString, MAX_OPTION_NAME, MAX_SHORT_TEXT, MAX_TEXT, MAX_TITLE, nextColour } from './propertyTypes.ts';
import { plainText } from './richtext.ts';
import type { BlockContent, BlockInput, Changes, InlineNode } from './types.ts';

export type FileKind = 'image' | 'video' | 'audio' | 'pdf' | 'file';

export interface ImportInput {
  /** What the whole import is called: the folder's or the zip's name. */
  name: string;
  /** Every file, as a path with "/" from the top of the import. */
  paths: string[];
  /** The Markdown and CSV files among them, read as text. */
  texts: Map<string, string>;
  kindOf: (name: string) => FileKind;
}

export interface PlannedPage {
  key: string;
  title: string;
  blocks: NewBlock[];
  table: { columns: string[]; rows: string[][] } | null;
  children: PlannedPage[];
}

export interface ImportPlan {
  root: PlannedPage;
  /** Stored files the pages use, by their path in the import. */
  used: string[];
  /** Files no page uses: they are not brought in. */
  unused: string[];
}

export const isText = (path: string): boolean => /\.(md|markdown|csv)$/i.test(path);

/** Files of the system and of other apps, not notes. */
export function isNoise(path: string): boolean {
  return path.split('/').some((s) => s.startsWith('.') || s === '__MACOSX' || s === 'node_modules' || /^(thumbs\.db|desktop\.ini)$/i.test(s));
}

const NOTION_ID = /[ -]?([0-9a-f]{32})$/i;
const stem = (name: string): string => name.replace(/\.[^.]+$/, '');
const bare = (name: string): string => name.replace(NOTION_ID, '').trim();
const norm = (path: string): string => path.normalize('NFC').toLowerCase();
const natural = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });

function dirOf(path: string): string {
  const i = path.lastIndexOf('/');
  return i < 0 ? '' : path.slice(0, i);
}

function nameOf(path: string): string {
  return path.slice(path.lastIndexOf('/') + 1);
}

function join(dir: string, rel: string): string | null {
  const out = rel.startsWith('/') || dir === '' ? [] : dir.split('/');
  for (const s of rel.split('/')) {
    if (s === '' || s === '.') continue;
    if (s === '..') {
      if (out.length === 0) return null; // outside what was chosen
      out.pop();
    } else out.push(s);
  }
  return out.join('/');
}

function decode(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

interface Draft extends PlannedPage {
  /** The Markdown file, or null for a folder or a table. */
  md: string | null;
  notionId: string | null;
}

export function planImport(input: ImportInput): ImportPlan {
  const paths = input.paths.filter((p) => !isNoise(p));
  // ----- the tree of folders -----
  const folders = new Map<string, { dirs: Set<string>; files: string[] }>();
  const folder = (dir: string): { dirs: Set<string>; files: string[] } => {
    let f = folders.get(dir);
    if (!f) {
      folders.set(dir, (f = { dirs: new Set(), files: [] }));
      if (dir !== '') folder(dirOf(dir)).dirs.add(dir);
    }
    return f;
  };
  folder('');
  const hasText = new Set<string>();
  for (const p of paths) {
    folder(dirOf(p)).files.push(p);
    if (isText(p)) for (let d = dirOf(p); !hasText.has(d); d = dirOf(d)) {
      hasText.add(d);
      if (d === '') break;
    }
  }
  // a zip often holds one folder with everything in it: that folder is not a page
  let top = '';
  for (let f = folder(''); f.files.length === 0 && f.dirs.size === 1; f = folder(top)) top = [...f.dirs][0]!;

  // ----- pages, tables and the folders that belong to them -----
  const drafts = new Map<string, Draft>(); // by path of its file or folder
  const anyCase = new Map<string, Draft>(); // the same for links: a link may write a name in other capitals
  const list: Draft[] = [];
  const known = (path: string, d: Draft): void => {
    drafts.set(path, d);
    if (!anyCase.has(norm(path))) anyCase.set(norm(path), d);
  };
  const byNotionId = new Map<string, Draft>();
  const byName = new Map<string, string[]>(); // file name -> paths, for [[links]]
  for (const p of paths) {
    const key = norm(nameOf(p));
    byName.set(key, [...(byName.get(key) ?? []), p]);
  }
  for (const same of byName.values()) same.sort((a, b) => a.length - b.length || natural.compare(a, b));

  const make = (path: string, md: string | null, title: string): Draft => {
    const id = NOTION_ID.exec(stem(nameOf(path)).replace(/_all$/i, ''))?.[1]?.toLowerCase() ?? null;
    const d: Draft = { key: path, title, blocks: [], table: null, children: [], md, notionId: id };
    known(path, d);
    list.push(d);
    if (id !== null) byNotionId.set(id, d);
    return d;
  };

  const readFolder = (dir: string): Draft[] => {
    const { files, dirs } = folder(dir);
    const out: Draft[] = [];
    const owners = new Map<string, Draft>(); // full name without ending -> page or table
    const loose = new Map<string, Draft>(); // the same without Notion's id
    const own = (name: string, d: Draft): void => {
      if (!owners.has(name)) owners.set(name, d);
      if (!owners.has(norm(name))) owners.set(norm(name), d);
      if (!loose.has(norm(bare(name)))) loose.set(norm(bare(name)), d);
    };
    // Notion writes a table twice: as its view shows it, and "_all" with every row
    const tables = new Map<string, string[]>();
    for (const p of files.filter((x) => /\.csv$/i.test(x))) {
      const name = stem(nameOf(p)).replace(/_all$/i, '');
      tables.set(name, [...(tables.get(name) ?? []), p]);
    }
    for (const [name, both] of tables) {
      const best = both.find((p) => /_all\.csv$/i.test(p)) ?? both[0]!;
      const rows = readCsv(input.texts.get(best) ?? '');
      const d = make(best, null, bare(name));
      for (const p of both) known(p, d);
      d.table = { columns: rows[0] ?? [], rows: rows.slice(1) };
      out.push(d);
      own(name, d);
    }
    for (const p of files.filter((x) => /\.(md|markdown)$/i.test(x))) {
      const name = stem(nameOf(p));
      const d = make(p, p, bare(name) || 'Untitled');
      out.push(d);
      own(name, d);
    }
    for (const sub of dirs) {
      if (!hasText.has(sub)) continue; // only pictures and files in it
      const name = nameOf(sub);
      const owner = owners.get(name) ?? owners.get(norm(name)) ?? loose.get(norm(bare(name)));
      const inside = readFolder(sub);
      if (owner?.table) {
        // the pages in a table's folder are its rows; a table there cannot be a row and stands beside it
        owner.children.push(...inside.filter((d) => d.table === null));
        out.push(...inside.filter((d) => d.table !== null));
      } else if (owner) owner.children.push(...inside);
      else {
        const d = make(sub, null, bare(name) || name);
        d.children = inside;
        out.push(d);
      }
    }
    return out.sort((a, b) => natural.compare(a.title, b.title));
  };
  const children = readFolder(top);

  // ----- what links stand for -----
  const real = new Set(paths);
  const realAnyCase = new Map([...paths].reverse().map((p) => [norm(p), p]));
  const used = new Set<string>();
  const target = (path: string): Target => {
    const page = drafts.get(path) ?? (real.has(path) ? undefined : anyCase.get(norm(path)));
    if (page) return { page: page.key, title: page.title };
    const file = real.has(path) ? path : realAnyCase.get(norm(path));
    if (file === undefined) return null;
    used.add(file);
    return { file, name: nameOf(file), kind: input.kindOf(nameOf(file)) };
  };
  const resolver = (dir: string): Resolver => ({
    link: (address) => {
      const a = address.trim();
      if (/^(https?|mailto):/i.test(a)) {
        const id = /^https?:\/\/(?:[\w-]+\.)*notion\.(?:so|site)\/[^?#]*?([0-9a-f]{32})(?:[?#]|$)/i.exec(a)?.[1]?.toLowerCase();
        const page = id === undefined ? undefined : byNotionId.get(id);
        return page ? { page: page.key, title: page.title } : { web: a };
      }
      if (a === '' || a.startsWith('#') || /^[a-z][a-z0-9+.-]+:/i.test(a)) return null;
      const path = a.replace(/\\/g, '/');
      // a "#" or "?" may be part of the name: the whole address is tried first
      for (const p of [decode(path), decode(path.replace(/[?#].*$/, '')), path]) {
        const at = join(dir, p);
        const hit = at === null || at === '' ? null : (target(at) ?? target(`${at}.md`));
        if (hit !== null) return hit;
      }
      // Obsidian writes addresses from the top of the vault, or only the file's name
      for (const p of [decode(path), decode(path.replace(/[?#].*$/, ''))]) {
        const at = join(top, p);
        const hit = at === null || at === '' ? null : (target(at) ?? target(`${at}.md`));
        if (hit !== null) return hit;
        const named = p.includes('/') ? undefined : (byName.get(norm(p))?.[0] ?? byName.get(norm(`${p}.md`))?.[0]);
        if (named !== undefined) return target(named);
      }
      return null;
    },
    wiki: (name) => {
      const n = name.replace(/#.*$/, '').trim();
      if (n === '') return null;
      const at = join(dir, n);
      const near = at === null ? null : (target(at) ?? target(`${at}.md`) ?? target(top === '' ? n : `${top}/${n}`) ?? target(`${top === '' ? '' : `${top}/`}${n}.md`));
      if (near !== null) return near;
      const hit = byName.get(norm(nameOf(n)))?.[0] ?? byName.get(norm(`${nameOf(n)}.md`))?.[0];
      return hit === undefined ? null : target(hit);
    },
  });

  // ----- titles first (links are compared with them), then the text -----
  for (const d of list) {
    if (d.md === null) continue;
    const first = /^\s*#[ \t]+(.+?)[ \t]*#*[ \t]*(?:\n|$)/.exec((input.texts.get(d.md) ?? '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n'));
    if (!first) continue;
    const [h] = readMarkdown(`# ${first[1]!}`, resolver(dirOf(d.md)));
    const said = h ? plainText(h.content).replace(/\s+/g, ' ').trim() : '';
    // the first heading is the title when the file is named after it
    if (said !== '' && (d.notionId !== null || norm(fileTitle(said)).startsWith(norm(d.title)) || norm(d.title).replace(/ \d+$/, '') === norm(fileTitle(said)))) d.title = said.slice(0, MAX_TITLE);
  }
  for (const d of list) {
    if (d.md === null) continue;
    d.blocks = readMarkdown(input.texts.get(d.md) ?? '', resolver(dirOf(d.md)));
    const h = d.blocks[0];
    if (h?.type === 'heading' && h.props.level === 1 && plainText(h.content).replace(/\s+/g, ' ').trim().slice(0, MAX_TITLE) === d.title) d.blocks.shift();
  }
  const titleOf = (key: string): string => drafts.get(key.slice(PAGE_KEY.length))?.title ?? '';
  for (const d of list) {
    if (d.table !== null) matchRows(d, (cell) => tableFiles(cell, resolver(dirOf(d.key))), titleOf);
    // sub-pages in the order the page names them
    const order = new Map<string, number>();
    const walk = (blocks: NewBlock[]): void => {
      for (const b of blocks) {
        if (typeof b.refPageId === 'string' && !order.has(b.refPageId)) order.set(b.refPageId, order.size);
        walk(b.children);
      }
    };
    walk(d.blocks);
    if (d.table === null) d.children.sort((a, b) => (order.get(PAGE_KEY + a.key) ?? Infinity) - (order.get(PAGE_KEY + b.key) ?? Infinity) || 0);
  }

  const single = children.length === 1 ? children[0]! : null;
  const root: PlannedPage = single ?? { key: '', title: input.name, blocks: [], table: null, children };
  return { root, used: [...used], unused: paths.filter((p) => !isText(p) && !used.has(p)) };
}

// ---------- tables ----------

/** The files a cell lists, when every part of it is a file of the import. */
function tableFiles(cell: string, r: Resolver): { fileId: string; name: string }[] | null {
  const parts = cell.split(/,\s*/).filter((p) => p !== '');
  const out: { fileId: string; name: string }[] = [];
  for (const p of parts) {
    if (!/\.\w{1,8}$/.test(p) || /^[a-z]+:/i.test(p)) return null;
    const t = r.link(p);
    if (t === null || !('file' in t)) return null;
    out.push({ fileId: t.file, name: t.name });
  }
  return out.length > 0 ? out : null;
}

/** Equal but for spaces and the address Notion puts behind a page's name, as in "Plan (Plans/Plan.md)". */
function sameValue(a: string, b: string): boolean {
  const plain = (v: string): string => v.replace(/\s*\([^()]*(?:\/|\.md|\.csv|%20)[^()]*\)/g, '').replace(/\s+/g, ' ').trim();
  return plain(a) === plain(b);
}

interface RowPlan extends PlannedPage {
  cells: string[];
  files: Map<number, { fileId: string; name: string }[]>;
}

/** Puts the row pages of a table with its rows. The page repeats the values above its text: those lines go. */
function matchRows(d: Draft, filesIn: (cell: string) => { fileId: string; name: string }[] | null, titleOf: (key: string) => string): void {
  const table = d.table!;
  if (table.columns.length === 0) table.columns = ['Name'];
  const waiting = [...d.children];
  const names = table.columns.map((c, i) => (i === 0 ? '' : c.trim().toLowerCase()));
  const said = new Map<PlannedPage, { column: number; value: string }[]>();
  for (const page of waiting) {
    const first = page.blocks[0];
    if (first?.type !== 'paragraph' || first.children.length > 0) continue;
    const words = (nodes: InlineNode[]): string => nodes.map((n) => (n.type === 'mention' ? titleOf(n.pageId) : n.type === 'link' ? words(n.content) : plainText([n]))).join('');
    if (!Array.isArray(first.content)) continue;
    const lines = words(first.content).split('\n').map((l) => {
      const name = l.slice(0, Math.max(0, l.indexOf(':'))).trim().toLowerCase();
      return { column: name === '' ? -1 : names.indexOf(name), value: l.slice(l.indexOf(':') + 1).trim() };
    });
    if (lines.every((l) => l.column > 0)) said.set(page, lines);
  }
  const titleKey = (t: string): string => norm(t.replace(/\s+/g, ' ').trim());
  const rows = table.rows.map((cells): RowPlan => {
    const same = waiting.filter((p) => titleKey(p.title) === titleKey(cells[0] ?? '') || (cells[0] === '' && p.title === 'Untitled'));
    // rows with the same name: the page whose values are this row's
    const score = (p: PlannedPage): number => (said.get(p) ?? []).filter((l) => l.value !== '' && sameValue(l.value, cells[l.column] ?? '')).length;
    const page = same.sort((a, b) => score(b) - score(a))[0];
    if (page) {
      waiting.splice(waiting.indexOf(page), 1);
      // only lines the row really repeats go: anything else is the page's own text
      if (said.get(page)?.every((l) => sameValue(l.value, cells[l.column] ?? ''))) page.blocks.shift();
    }
    const files = new Map<number, { fileId: string; name: string }[]>();
    cells.forEach((c, i) => {
      const f = i === 0 || c === '' ? null : filesIn(c);
      if (f) files.set(i, f);
    });
    return { key: page?.key ?? '', title: cells[0] ?? '', blocks: page?.blocks ?? [], table: null, children: page?.children ?? [], cells, files };
  });
  // pages in the table's folder that no line of the table names: rows of their own
  for (const p of waiting) rows.push({ ...p, cells: [p.title], files: new Map() });
  d.children = rows;
}

const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];

/** "December 27, 2026", "December 27, 2026 3:00 PM (GMT+5:30)", "2026-12-27", "2026-12-27T15:00". */
function readDate(text: string): string | null {
  const t = text.trim();
  if (isDateString(t)) return t;
  const m = /^([a-z]{3,9})\.? (\d{1,2}), (\d{4})(?: (\d{1,2}):(\d{2})(?: ?(AM|PM))?)?(?: \([^)]*\))?$/i.exec(t);
  if (!m) return null;
  const month = MONTHS.findIndex((n) => n === m[1]!.toLowerCase() || n.slice(0, 3) === m[1]!.toLowerCase()) + 1;
  const p = (n: number): string => String(n).padStart(2, '0');
  let time = '';
  if (m[4] !== undefined) {
    const h = Number(m[4]);
    time = `T${p(m[6] ? (h % 12) + (/pm/i.test(m[6]) ? 12 : 0) : h)}:${m[5]}`;
  }
  const out = `${m[3]}-${p(month)}-${p(Number(m[2]))}${time}`;
  return month > 0 && isDateString(out) ? out : null;
}

function readRange(text: string): { start: string; end: string | null } | null {
  const parts = text.split(/\s*→\s*/);
  if (parts.length > 2) return null;
  const start = readDate(parts[0]!);
  if (start === null) return null;
  if (parts.length === 1) return { start, end: null };
  const end = readDate(parts[1]!);
  return end === null || end < start || end.length !== start.length ? null : { start, end };
}

const NUMBER = /^-?(?:0|[1-9]\d{0,14})(?:\.\d{1,10})?$/;
const THOUSANDS = /^-?[1-9]\d{0,2}(?:,\d{3})+(?:\.\d{1,10})?$/;

/** What kind of column these values make. When in doubt: text, which loses nothing. */
export function guessType(values: string[], files: number): PropertyType {
  const v = values.map((x) => x.trim()).filter((x) => x !== '');
  if (v.length === 0) return 'text';
  if (files === v.length) return 'files';
  const all = (test: (x: string) => boolean): boolean => v.every(test);
  if (all((x) => /^(yes|no)$/i.test(x))) return 'checkbox';
  if (all((x) => NUMBER.test(x) || THOUSANDS.test(x))) return 'number';
  if (all((x) => readRange(x) !== null)) return 'date';
  if (all((x) => /^https?:\/\/\S+$/i.test(x) && x.length <= MAX_SHORT_TEXT)) return 'url';
  if (all((x) => /^[^\s@,]+@[^\s@,]+\.[^\s@,]+$/.test(x))) return 'email';
  // a few names used again and again are options
  if (v.length < 4 || v.some((x) => x.includes('\n'))) return 'text';
  const kinds = (list: string[]): number => new Set(list.map((x) => x.toLowerCase())).size;
  const short = (list: string[]): boolean => list.every((x) => x !== '' && x.length <= 40);
  if (all((x) => !x.includes(',')) && short(v) && kinds(v) <= Math.min(20, v.length / 2)) return 'select';
  const parts = v.flatMap((x) => x.split(',').map((y) => y.trim()));
  if (v.some((x) => x.includes(',')) && short(parts) && kinds(parts) <= Math.min(30, parts.length / 2)) return 'multi_select';
  return 'text';
}

// ---------- writing ----------

/** A file of the import, once it is stored. `kind`: what its bytes really are. */
export interface StoredFile {
  id: string;
  name: string;
  kind: FileKind;
}

export interface ImportResult {
  pageId: string;
  title: string;
  pages: number;
  databases: number;
  rows: number;
}

export function writeImport(
  ctx: Ctx,
  plan: ImportPlan,
  opts: { fileId: (path: string) => StoredFile | null; names: { title: string; tags: string; view: string } },
): { result: ImportResult; changes: Changes } {
  return tx(ctx.db, () => {
    const all: Changes[] = [];
    const ids = new Map<string, string>();
    const count = { pages: 0, databases: 0, rows: 0 };
    const bodies: { id: string; page: PlannedPage; extra: NewBlock[] }[] = [];

    // every page first, so that links know where they lead
    const todo: { page: PlannedPage; parentId: string | null }[] = [{ page: plan.root, parentId: null }];
    let rootId = '';
    while (todo.length > 0) {
      const { page, parentId } = todo.pop()!;
      const title = page.title.replace(/\s+/g, ' ').trim().slice(0, MAX_TITLE);
      let id: string;
      if (page.table !== null) {
        const made = createDatabase(ctx, { parentId, inline: false, title, names: opts.names });
        all.push(made.changes);
        id = made.bundle.database.id;
        count.databases += 1;
        for (const r of fillTable(ctx, id, made.bundle.dataSources[0]!.id, page, opts)) {
          count.rows += 1;
          if (r.page.key !== '') ids.set(r.page.key, r.id);
          bodies.push(r);
          for (const c of [...r.page.children].reverse()) todo.push({ page: c, parentId: r.id });
        }
      } else {
        const made = createPage(ctx, { parentId, title });
        all.push(made.changes);
        id = made.page.id;
        count.pages += 1;
        bodies.push({ id, page, extra: [] });
        for (const c of [...page.children].reverse()) todo.push({ page: c, parentId: id });
      }
      if (rootId === '') rootId = id;
      ids.set(page.key, id);
    }

    for (const { id, page, extra } of bodies) {
      const blocks = [...page.blocks, ...extra];
      if (blocks.length > 0) all.push(writeBody(ctx, id, blocks, ids, opts.fileId));
    }
    return { result: { pageId: rootId, title: plan.root.title, ...count }, changes: mergeChanges(...all) };
  });
}

function fillTable(ctx: Ctx, databaseId: string, sourceId: string, page: PlannedPage, opts: Parameters<typeof writeImport>[2]): { id: string; page: PlannedPage; extra: NewBlock[] }[] {
  const table = page.table!;
  const rows = page.children as RowPlan[];
  const [titleProp, tags] = ctx.db.prepare('select id, type from properties where data_source_id = ? order by position').all<{ id: string; type: string }>(sourceId);
  // the empty Tags column every new database starts with
  deleteProperty(ctx, { propertyId: tags!.id });
  deletePropertyForever(ctx, { propertyId: tags!.id });
  if ((table.columns[0] ?? '').trim() !== '') updateProperty(ctx, { propertyId: titleProp!.id, name: table.columns[0]!.trim().slice(0, 200) });

  const columns = table.columns.slice(1).map((name, n) => {
    const i = n + 1;
    const type = guessType(rows.map((r) => r.cells[i] ?? ''), rows.filter((r) => r.files.has(i)).length);
    const options = new Map<string, SelectOption>();
    const split = (v: string): string[] => (type === 'multi_select' ? v.split(',') : [v]).map((x) => x.trim().slice(0, MAX_OPTION_NAME)).filter((x) => x !== '');
    if (type === 'select' || type === 'multi_select') {
      for (const r of rows) for (const o of split(r.cells[i] ?? '')) if (!options.has(o.toLowerCase())) options.set(o.toLowerCase(), { id: uuidv7(), name: o, colour: nextColour([...options.values()]) as OptionColour });
    }
    const label = freeName(ctx, sourceId, name.trim().slice(0, 190) || `Column ${i + 1}`);
    const { property } = createProperty(ctx, { dataSourceId: sourceId, type, name: label, ...(options.size > 0 ? { config: { options: [...options.values()] } } : {}) });
    const value = (r: RowPlan): unknown => {
      const v = (r.cells[i] ?? '').trim();
      if (v === '') return null;
      switch (type) {
        case 'checkbox':
          return /^yes$/i.test(v);
        case 'number':
          return Number(v.replace(/,/g, ''));
        case 'date':
          return readRange(v);
        case 'select':
          return options.get(split(v)[0]!.toLowerCase())!.id;
        case 'multi_select':
          return [...new Set(split(v).map((o) => options.get(o.toLowerCase())!.id))];
        case 'files':
          return r.files.get(i)!.flatMap((f) => {
            const stored = opts.fileId(f.fileId);
            return stored ? [{ fileId: stored.id, name: stored.name }] : [];
          });
        default:
          return v.slice(0, MAX_TEXT);
      }
    };
    return { id: property.id, name: label, i, value };
  });

  return rows.map((r) => {
    const values = Object.fromEntries(columns.map((c) => [c.id, c.value(r)]));
    const { row } = createRow(ctx, { dataSourceId: sourceId, title: r.cells[0]?.slice(0, MAX_TITLE) ?? '', values });
    // more text than a cell holds: all of it goes on the row's page
    const long = columns.filter((c) => (r.cells[c.i] ?? '').trim().length > MAX_TEXT);
    const extra = long.flatMap((c): NewBlock[] => [
      { type: 'heading', props: { level: 3 }, content: [{ type: 'text', text: c.name }], children: [] },
      { type: 'paragraph', props: {}, content: [{ type: 'text', text: r.cells[c.i]! }], children: [] },
    ]);
    return { id: row.id, page: r, extra };
  });
}

function writeBody(ctx: Ctx, pageId: string, blocks: NewBlock[], ids: Map<string, string>, fileId: (path: string) => StoredFile | null): Changes {
  const stored = listBlocks(ctx, pageId); // only the lines of its sub-pages, which createPage put there
  const own = new Map(stored.map((b) => [b.refPageId, b]));
  const pageOf = (key: string): string | null => ids.get(key.slice(PAGE_KEY.length)) ?? null;

  const inline = (nodes: InlineNode[]): InlineNode[] =>
    nodes.flatMap((n): InlineNode[] => {
      if (n.type === 'mention') {
        const id = pageOf(n.pageId);
        return id === null ? [] : [{ type: 'mention', pageId: id }];
      }
      if (n.type !== 'link') return [n];
      if (!n.href.startsWith(PAGE_KEY)) return [{ ...n, content: inline(n.content) }];
      const id = pageOf(n.href);
      return id === null ? inline(n.content) : [{ type: 'link', href: `notesapp://page/${id}`, content: inline(n.content) }];
    });
  const content = (c: BlockContent): BlockContent => (Array.isArray(c) ? inline(c) : { type: 'table', rows: c.rows.map((r) => r.map(inline)) });

  const out: BlockInput[] = [];
  const walk = (list: NewBlock[], parentBlockId: string | null): void => {
    const made: Omit<BlockInput, 'position'>[] = [];
    const inside: [NewBlock[], string | null][] = [];
    for (const b of list) {
      if (b.type === 'link_to_page') {
        const target = pageOf(b.refPageId ?? '');
        const child = own.get(target);
        if (child && child.refPageId !== null) {
          // the page's own sub-page: its line goes here, once
          own.delete(target);
          made.push({ id: child.id, parentBlockId, type: child.type, props: child.props, content: child.content, refPageId: child.refPageId });
        } else if (target !== null) made.push({ id: uuidv7(), parentBlockId, type: 'link_to_page', props: {}, content: [], refPageId: target });
        continue;
      }
      let props = b.props;
      let body = content(b.content);
      let type = b.type;
      if (typeof b.props.fileId === 'string') {
        const f = fileId(b.props.fileId);
        if (f === null) {
          // too large or not readable: its name stays, so that it can be looked for
          made.push({ id: uuidv7(), parentBlockId, type: 'paragraph', props: {}, content: [{ type: 'text', text: String(b.props.name) }] });
          continue;
        }
        props = { ...b.props, fileId: f.id, name: f.name };
        body = [];
        type = f.kind;
      }
      const id = uuidv7();
      made.push({ id, parentBlockId, type, props, content: body });
      if (b.children.length > 0) inside.push([b.children, id]);
    }
    if (parentBlockId === null) topLevel.push(...made);
    else {
      const keys = keysBetween(null, null, made.length);
      made.forEach((b, i) => out.push({ ...b, position: keys[i]! }));
    }
    for (const [kids, id] of inside) walk(kids, id);
  };
  const topLevel: Omit<BlockInput, 'position'>[] = [];
  walk(blocks, null);
  // sub-pages the text does not name
  for (const b of own.values()) topLevel.push({ id: b.id, parentBlockId: null, type: b.type, props: b.props, content: b.content, refPageId: b.refPageId });
  const keys = keysBetween(null, null, topLevel.length);
  const revision = ctx.db.prepare('select revision from pages where id = ?').get<{ revision: number }>(pageId)!.revision;
  return saveBlocks(ctx, { pageId, baseRevision: revision, upserts: [...topLevel.map((b, i) => ({ ...b, position: keys[i]! })), ...out], deletes: [] }).changes;
}
