// Maps between the editor's document (a tree of BlockNote blocks) and the stored block
// shape in data/types.ts (flat rows with a parent id and an order key), and finds what changed.
//
// Pure: no BlockNote import, no DOM, no database. The editor's blocks are described by the
// small EditorBlock shape below, which BlockNote's own Block type satisfies.
import { keysBetween } from '../../../data/order.ts';
import type { Block, BlockContent, BlockInput, BlockType, InlineNode } from '../../../data/types.ts';

export interface EditorBlock {
  id: string;
  type: string;
  props: Record<string, unknown>;
  /** Inline content for text blocks; undefined for blocks without text (the sub-page block). */
  content?: unknown;
  children?: EditorBlock[];
}

/** Editor type name -> stored type name. A type missing here cannot be used in the editor's schema. */
const TO_STORED: Record<string, BlockType> = {
  paragraph: 'paragraph',
  heading: 'heading',
  bulletListItem: 'bulleted_list_item',
  numberedListItem: 'numbered_list_item',
  checkListItem: 'to_do',
  quote: 'quote',
  childPage: 'child_page',
  childDatabase: 'child_database',
  toggleListItem: 'toggle',
  codeBlock: 'code',
  divider: 'divider',
  table: 'table',
  callout: 'callout',
  equation: 'equation',
  tableOfContents: 'table_of_contents',
  columnList: 'column_list',
  column: 'column',
  image: 'image',
  video: 'video',
  audio: 'audio',
  file: 'file',
  pdf: 'pdf',
  bookmark: 'bookmark',
  linkToPage: 'link_to_page',
};

/** Editor types that hold no text of their own (BlockNote content "none"); they may hold nested blocks. */
const NO_CONTENT = new Set(['childPage', 'childDatabase', 'divider', 'equation', 'tableOfContents', 'columnList', 'column', 'image', 'video', 'audio', 'file', 'pdf', 'bookmark', 'linkToPage']);

/** Table settings kept in the stored block's props (the stored table content holds only the cell text). */
const TABLE_PROP_KEYS = ['columnWidths', 'headerRows', 'headerCols', 'cellProps'] as const;

const TO_EDITOR = new Map<string, string>(Object.entries(TO_STORED).map(([editor, stored]) => [stored, editor]));

export const EDITOR_BLOCK_TYPES: readonly string[] = Object.keys(TO_STORED);

type Rec = Record<string, unknown>;

function isRec(value: unknown): value is Rec {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

// ---------- inline content ----------

function stylesToStored(styles: unknown): Record<string, boolean | string> | undefined {
  if (!isRec(styles)) return undefined;
  const out: Record<string, boolean | string> = {};
  for (const key of Object.keys(styles).sort()) {
    const v = styles[key];
    if (typeof v === 'boolean' || typeof v === 'string') out[key] = v;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

export function inlineToStored(content: unknown): InlineNode[] {
  if (typeof content === 'string') return content === '' ? [] : [{ type: 'text', text: content }];
  if (!Array.isArray(content)) return [];
  const out: InlineNode[] = [];
  for (const node of content) {
    if (typeof node === 'string') {
      if (node !== '') out.push({ type: 'text', text: node });
    } else if (!isRec(node)) {
      continue;
    } else if (node.type === 'text') {
      const styles = stylesToStored(node.styles);
      const text = typeof node.text === 'string' ? node.text : '';
      out.push(styles ? { type: 'text', text, styles } : { type: 'text', text });
    } else if (node.type === 'link') {
      out.push({ type: 'link', href: typeof node.href === 'string' ? node.href : '', content: inlineToStored(node.content) });
    } else if (node.type === 'pageMention') {
      const pageId = isRec(node.props) && typeof node.props.pageId === 'string' ? node.props.pageId : '';
      out.push({ type: 'mention', pageId });
    } else if (node.type === 'dateMention') {
      const date = isRec(node.props) && typeof node.props.date === 'string' ? node.props.date : '';
      out.push({ type: 'date', date });
    }
  }
  return out;
}

export function inlineToEditor(nodes: InlineNode[]): unknown[] {
  const out: unknown[] = [];
  for (const node of nodes) {
    switch (node.type) {
      case 'text':
        // the editor refuses a page where code is also bold, coloured or anything else
        out.push({ type: 'text', text: node.text, styles: node.styles?.code === true ? { code: true } : { ...(node.styles ?? {}) } });
        break;
      case 'link':
        // code in a link, or a link in a link, would stop the whole page from opening
        out.push({ type: 'link', href: node.href, content: inlineToEditor(node.content.flatMap((n) => (n.type === 'link' ? n.content : [n])).map((n) => (n.type === 'text' && n.styles?.code === true ? { type: 'text', text: n.text } : n))) });
        break;
      case 'mention':
        out.push({ type: 'pageMention', props: { pageId: node.pageId } });
        break;
      case 'date':
        out.push({ type: 'dateMention', props: { date: node.date } });
        break;
      case 'equation':
        // Inline equations have no editor item yet: they show as text.
        out.push({ type: 'text', text: node.expression, styles: {} });
        break;
    }
  }
  return out;
}

// ---------- block types with their own content shape ----------

function equationOf(content: BlockContent): string {
  if (!Array.isArray(content)) return '';
  return content.map((n) => (n.type === 'equation' ? n.expression : n.type === 'text' ? n.text : '')).join('');
}

/** Props and content of a non-sub-page block in stored form. */
function blockToStored(block: EditorBlock): { props: Rec; content: BlockContent } {
  if (block.type === 'equation') {
    const { expression, ...rest } = block.props;
    const expr = typeof expression === 'string' ? expression : '';
    return { props: rest, content: expr === '' ? [] : [{ type: 'equation', expression: expr }] };
  }
  if (NO_CONTENT.has(block.type)) return { props: { ...block.props }, content: [] };
  if (block.type === 'table') return tableToStored(block.content, block.props);
  return { props: { ...block.props }, content: inlineToStored(block.content) };
}

function tableToStored(content: unknown, blockProps: Rec): { props: Rec; content: BlockContent } {
  const props: Rec = { ...blockProps };
  const rows: InlineNode[][][] = [];
  const cellProps: Rec[][] = [];
  if (isRec(content)) {
    const rawRows = Array.isArray(content.rows) ? content.rows : [];
    for (const row of rawRows) {
      const cells = isRec(row) && Array.isArray(row.cells) ? row.cells : [];
      const textRow: InlineNode[][] = [];
      const propRow: Rec[] = [];
      for (const cell of cells) {
        if (isRec(cell) && cell.type === 'tableCell') {
          textRow.push(inlineToStored(cell.content));
          propRow.push(isRec(cell.props) ? stableProps(cell.props) : {});
        } else {
          textRow.push(inlineToStored(cell));
          propRow.push({});
        }
      }
      rows.push(textRow);
      cellProps.push(propRow);
    }
    if (Array.isArray(content.columnWidths)) props.columnWidths = content.columnWidths.map((w) => (typeof w === 'number' ? w : null));
    if (typeof content.headerRows === 'number') props.headerRows = content.headerRows;
    if (typeof content.headerCols === 'number') props.headerCols = content.headerCols;
  }
  props.cellProps = cellProps;
  return { props, content: { type: 'table', rows } };
}

function stableProps(p: Rec): Rec {
  const out: Rec = {};
  for (const key of Object.keys(p).sort()) if (p[key] !== undefined) out[key] = p[key];
  return out;
}

function tableToEditor(content: BlockContent, stored: Rec): { props: Rec; content: unknown } {
  const props: Rec = { ...stored };
  for (const key of TABLE_PROP_KEYS) delete props[key];
  const rows = Array.isArray(content) ? [] : content.rows;
  const cellProps = Array.isArray(stored.cellProps) ? (stored.cellProps as unknown[]) : [];
  const widths = Array.isArray(stored.columnWidths) ? (stored.columnWidths as unknown[]) : null;
  const width = rows.reduce((m, r) => Math.max(m, r.length), 0);
  const table: Rec = {
    type: 'tableContent',
    columnWidths: widths ? widths.map((w) => (typeof w === 'number' ? w : undefined)) : new Array<undefined>(width).fill(undefined),
    rows: rows.map((row, r) => ({
      cells: row.map((cell, c) => {
        const pr = Array.isArray(cellProps[r]) ? (cellProps[r] as unknown[])[c] : undefined;
        return { type: 'tableCell', props: isRec(pr) ? { ...pr } : {}, content: inlineToEditor(cell) };
      }),
    })),
  };
  if (typeof stored.headerRows === 'number') table.headerRows = stored.headerRows;
  if (typeof stored.headerCols === 'number') table.headerCols = stored.headerCols;
  return { props, content: table };
}

// ---------- stored -> editor ----------

/**
 * Builds the editor's tree from stored rows (any order; siblings are sorted by position, then id).
 * A stored type the editor cannot show yet is left out and listed in `skipped`: it is not
 * loaded, so it is never part of a save and stays in the database untouched.
 */
export function toEditorBlocks(blocks: Block[]): { blocks: EditorBlock[]; skipped: string[] } {
  const byParent = new Map<string | null, Block[]>();
  for (const b of blocks) {
    const list = byParent.get(b.parentBlockId);
    if (list) list.push(b);
    else byParent.set(b.parentBlockId, [b]);
  }
  for (const list of byParent.values()) {
    list.sort((a, b) => (a.position < b.position ? -1 : a.position > b.position ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  }
  const skipped: string[] = [];
  const build = (parentId: string | null): EditorBlock[] => {
    const out: EditorBlock[] = [];
    for (const b of byParent.get(parentId) ?? []) {
      const type = TO_EDITOR.get(b.type);
      if (type === undefined || Array.isArray(b.content) === (b.type === 'table')) {
        skipped.push(b.id);
        continue;
      }
      if (b.type === 'child_page') {
        out.push({ id: b.id, type, props: { pageId: b.refPageId ?? '' }, children: [] });
      } else if (b.type === 'child_database') {
        out.push({ id: b.id, type, props: { databaseId: b.refPageId ?? '' }, children: [] });
      } else if (b.type === 'link_to_page') {
        // the page it points at lives in refPageId (so backlinks find it), not in props
        out.push({ id: b.id, type, props: { pageId: b.refPageId ?? '' }, children: build(b.id) });
      } else if (NO_CONTENT.has(type)) {
        const props: Rec = { ...b.props };
        if (type === 'equation') props.expression = equationOf(b.content);
        out.push({ id: b.id, type, props, children: build(b.id) });
      } else if (type === 'table') {
        const t = tableToEditor(b.content, b.props);
        out.push({ id: b.id, type, props: t.props, content: t.content, children: build(b.id) });
      } else {
        out.push({ id: b.id, type, props: { ...b.props }, content: inlineToEditor(b.content as InlineNode[]), children: build(b.id) });
      }
    }
    return out;
  };
  return { blocks: build(null), skipped };
}

// ---------- editor -> stored ----------

export class UnmappedBlockError extends Error {
  blockId: string;
  blockType: string;

  constructor(blockId: string, blockType: string) {
    super(`The editor holds a block type that cannot be stored: ${blockType}`);
    this.name = 'UnmappedBlockError';
    this.blockId = blockId;
    this.blockType = blockType;
  }
}

/**
 * Order keys for a list of siblings. A block keeps its known key when the keys still read in
 * order; only new and moved blocks get a new key, made between their neighbours' keys.
 * So typing a new block in the middle of a page changes one row, not every row after it.
 */
export function assignPositions(ids: string[], known: ReadonlyMap<string, string>): string[] {
  const keys = ids.map((id) => known.get(id));
  // longest strictly increasing run of known keys: those blocks stay put
  const tails: number[] = []; // tails[len-1] = index of the smallest last key of a run of that length
  const prev: number[] = new Array<number>(ids.length).fill(-1);
  for (let i = 0; i < keys.length; i += 1) {
    const key = keys[i];
    if (key === undefined) continue;
    let lo = 0;
    let hi = tails.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if ((keys[tails[mid]!] as string) < key) lo = mid + 1;
      else hi = mid;
    }
    if (lo > 0) prev[i] = tails[lo - 1]!;
    tails[lo] = i;
  }
  const keep = new Array<boolean>(ids.length).fill(false);
  for (let i = tails.length > 0 ? tails[tails.length - 1]! : -1; i >= 0; i = prev[i]!) keep[i] = true;

  const out = new Array<string>(ids.length);
  let before: string | null = null;
  let i = 0;
  while (i < ids.length) {
    if (keep[i]) {
      before = keys[i] as string;
      out[i] = before;
      i += 1;
      continue;
    }
    let j = i;
    while (j < ids.length && !keep[j]) j += 1;
    const after = j < ids.length ? (keys[j] as string) : null;
    const made = keysBetween(before, after, j - i);
    for (let k = i; k < j; k += 1) out[k] = made[k - i]!;
    i = j;
  }
  return out;
}

function isEmptyParagraph(block: EditorBlock): boolean {
  if (block.type !== 'paragraph') return false;
  if ((block.children ?? []).length > 0) return false;
  return inlineToStored(block.content).every((n) => n.type === 'text' && n.text === '');
}

/**
 * The editor's tree as flat rows ready for blocks.save.
 * `known` holds the order key each stored block has now (block id -> key).
 *  - The empty paragraph the editor keeps at the end of every page is not a block of the page:
 *    it is left out unless it is already stored.
 *  - Nothing can be stored inside a sub-page block, so anything nested under one is lifted out
 *    to follow it.
 */
export function toBlockInputs(doc: EditorBlock[], known: ReadonlyMap<string, string>): BlockInput[] {
  const out: BlockInput[] = [];
  const walk = (siblings: EditorBlock[], parentId: string | null): void => {
    const flat: EditorBlock[] = [];
    for (const block of siblings) {
      flat.push(block);
      if (block.type === 'childPage' || block.type === 'childDatabase') for (const lifted of block.children ?? []) flat.push(lifted);
    }
    if (parentId === null && flat.length > 0) {
      const last = flat[flat.length - 1]!;
      if (isEmptyParagraph(last) && !known.has(last.id)) flat.pop();
    }
    const positions = assignPositions(flat.map((b) => b.id), known);
    flat.forEach((block, index) => {
      const type = TO_STORED[block.type];
      if (type === undefined) throw new UnmappedBlockError(block.id, block.type);
      const position = positions[index]!;
      if (type === 'child_page') {
        const pageId = typeof block.props.pageId === 'string' && block.props.pageId !== '' ? block.props.pageId : null;
        out.push({ id: block.id, parentBlockId: parentId, type, props: {}, content: [], refPageId: pageId, position });
        return;
      }
      if (type === 'child_database') {
        const databaseId = typeof block.props.databaseId === 'string' && block.props.databaseId !== '' ? block.props.databaseId : null;
        out.push({ id: block.id, parentBlockId: parentId, type, props: {}, content: [], refPageId: databaseId, position });
        return;
      }
      if (type === 'link_to_page') {
        const pageId = typeof block.props.pageId === 'string' && block.props.pageId !== '' ? block.props.pageId : null;
        out.push({ id: block.id, parentBlockId: parentId, type, props: {}, content: [], refPageId: pageId, position });
        walk(block.children ?? [], block.id);
        return;
      }
      const stored = blockToStored(block);
      out.push({ id: block.id, parentBlockId: parentId, type, props: stored.props, content: stored.content, refPageId: null, position });
      walk(block.children ?? [], block.id);
    });
  };
  walk(doc, null);
  return out;
}

// ---------- what changed ----------

function stable(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stable);
  if (isRec(value)) {
    const out: Rec = {};
    for (const key of Object.keys(value).sort()) out[key] = stable(value[key]);
    return out;
  }
  return value;
}

/** One text that is equal for two blocks exactly when a save of one over the other would change nothing. */
export function fingerprint(b: Pick<BlockInput, 'parentBlockId' | 'type' | 'props' | 'content' | 'position'> & { refPageId?: string | null }): string {
  return JSON.stringify([b.parentBlockId, b.type, stable(b.props), stable(b.content), b.refPageId ?? null, b.position]);
}

export interface Diff {
  upserts: BlockInput[];
  deletes: string[];
}

/** `base`: block id -> fingerprint of what is stored. Returns only the blocks that differ. */
export function diffBlocks(base: ReadonlyMap<string, string>, next: BlockInput[]): Diff {
  const upserts: BlockInput[] = [];
  const seen = new Set<string>();
  for (const block of next) {
    seen.add(block.id);
    if (base.get(block.id) !== fingerprint(block)) upserts.push(block);
  }
  const deletes: string[] = [];
  for (const id of base.keys()) if (!seen.has(id)) deletes.push(id);
  return { upserts, deletes };
}
