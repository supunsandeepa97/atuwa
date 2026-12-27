// Pure helpers for block content (no database): plain text for search, page references for
// backlinks, and a shape check for what the editor sends.
import type { BlockContent, InlineNode, TableContent } from './types.ts';
import { isId } from './ids.ts';

const PAGE_HREF = 'notesapp://page/';

function isTable(content: BlockContent): content is TableContent {
  return !Array.isArray(content);
}

function inlineText(nodes: InlineNode[]): string {
  let out = '';
  for (const node of nodes) {
    switch (node.type) {
      case 'text':
        out += node.text;
        break;
      case 'link':
        out += inlineText(node.content);
        break;
      case 'date':
        out += node.date;
        break;
      case 'equation':
        out += node.expression;
        break;
      default:
        break; // mention: the page title is not stored
    }
  }
  return out;
}

/** Text of a block without formatting, for the search index. */
export function plainText(content: BlockContent): string {
  if (isTable(content)) {
    return content.rows.map((row) => row.map((cell) => inlineText(cell)).join(' ')).join('\n');
  }
  return inlineText(content);
}

export type PageRef = { pageId: string; kind: 'mention' | 'text_link' };

function collectRefs(nodes: InlineNode[], out: PageRef[], seen: Set<string>): void {
  for (const node of nodes) {
    if (node.type === 'mention') {
      add(out, seen, node.pageId, 'mention');
    } else if (node.type === 'link') {
      if (typeof node.href === 'string' && node.href.startsWith(PAGE_HREF)) {
        const id = node.href.slice(PAGE_HREF.length);
        if (isId(id)) add(out, seen, id, 'text_link');
      }
      collectRefs(node.content, out, seen);
    }
  }
}

function add(out: PageRef[], seen: Set<string>, pageId: string, kind: PageRef['kind']): void {
  const key = `${kind}:${pageId}`;
  if (seen.has(key)) return;
  seen.add(key);
  out.push({ pageId, kind });
}

/** Pages a block's rich text points at: mentions and links to notesapp://page/<id>. De-duplicated. */
export function pageRefs(content: BlockContent): PageRef[] {
  const out: PageRef[] = [];
  const seen = new Set<string>();
  if (isTable(content)) {
    for (const row of content.rows) for (const cell of row) collectRefs(cell, out, seen);
  } else {
    collectRefs(content, out, seen);
  }
  return out;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isInlineNode(value: unknown): boolean {
  if (!isRecord(value)) return false;
  switch (value.type) {
    case 'text': {
      if (typeof value.text !== 'string') return false;
      if (value.styles === undefined) return true;
      if (!isRecord(value.styles)) return false;
      return Object.values(value.styles).every((v) => typeof v === 'boolean' || typeof v === 'string');
    }
    case 'link':
      return typeof value.href === 'string' && isInlineList(value.content) && !(value.content as unknown[]).some((n) => isRecord(n) && n.type === 'link'); // the editor cannot draw a link in a link
    case 'mention':
      return typeof value.pageId === 'string';
    case 'date':
      return (
        typeof value.date === 'string' &&
        (value.remind === undefined || value.remind === null || typeof value.remind === 'string')
      );
    case 'equation':
      return typeof value.expression === 'string';
    default:
      return false;
  }
}

function isInlineList(value: unknown): boolean {
  return Array.isArray(value) && value.every(isInlineNode);
}

/** True when `value` has the shape of BlockContent in types.ts. */
export function isValidContent(value: unknown): boolean {
  if (Array.isArray(value)) return isInlineList(value);
  if (!isRecord(value) || value.type !== 'table') return false;
  const rows = value.rows;
  return Array.isArray(rows) && rows.every((row) => Array.isArray(row) && row.every(isInlineList));
}
