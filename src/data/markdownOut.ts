// A page as Markdown (CommonMark with tables, task lists and ~~strike~~). Pure.
// What Markdown has no words for is written as the nearest thing: columns one after the other,
// colours left out, a toggle as <details> and a callout as <aside> (Notion's way), which
// markdownIn.ts reads back.
import type { Links, Node } from './exportPlan.ts';
import { inlineHtml } from './htmlOut.ts';
import type { BlockContent, InlineNode } from './types.ts';

const isPunct = (ch: string): boolean => /[\p{P}\p{S}]/u.test(ch);
const isWord = (ch: string): boolean => ch !== '' && !/\s/u.test(ch) && !isPunct(ch);
/** `$x$` as the reader (markdownIn.ts) and other apps take it for a formula. */
const MATH = /\$(?!\s)[^$\n]*[^\s$]\$(?!\d)/;

function escape(text: string): string {
  let out = text.replace(/[\\`*[\]<~]/g, '\\$&').replace(/(?<![\p{L}\p{N}])_|_(?![\p{L}\p{N}])/gu, '\\_').replace(/&(?=#?\w+;)/g, '\\&');
  if (MATH.test(text)) out = out.replace(/\$/g, '\\$');
  return out;
}

function codeSpan(text: string): string {
  const longest = Math.max(0, ...[...text.matchAll(/`+/g)].map((m) => m[0].length));
  const fence = '`'.repeat(longest + 1);
  const pad = /^`|`$|^ .*[^ ].* $/.test(text) ? ' ' : '';
  return `${fence}${pad}${text.replace(/\n/g, ' ')}${pad}${fence}`;
}

/** Marks around a piece of text; HTML tags where the stars would not be read as marks. */
function wrap(inner: string, mark: string, tag: string, before: string, after: string): string {
  const first = [...inner][0] ?? '';
  const last = [...inner].at(-1) ?? '';
  const unclear = before === mark[0] || (isWord(before) && isPunct(first)) || (isWord(after) && isPunct(last));
  return unclear ? `<${tag}>${inner}</${tag}>` : `${mark}${inner}${mark}`;
}

function href(address: string): string {
  const a = address.replace(/[\s<>\\]/g, (c) => encodeURIComponent(c));
  return /[()]/.test(a) ? `<${a}>` : a; // brackets are part of some addresses
}

export function inlineMarkdown(nodes: InlineNode[], links: Links): string {
  let out = '';
  nodes.forEach((node, i) => {
    switch (node.type) {
      case 'text': {
        const s = node.styles ?? {};
        const [, lead = '', core = '', trail = ''] = /^(\s*)([\s\S]*?)(\s*)$/u.exec(node.text) ?? [];
        if (core === '') {
          out += node.text;
          return;
        }
        const next = nodes[i + 1];
        const after = trail[0] ?? (next?.type === 'text' ? (next.text[0] ?? '') : '');
        let t = s.code === true ? codeSpan(core) : escape(core);
        const before = (): string => lead.at(-1) ?? out.at(-1) ?? '';
        if (s.strike === true) t = wrap(t, '~~', 'del', before(), after);
        if (s.italic === true) t = wrap(t, '*', 'em', before(), after);
        if (s.bold === true) t = t.startsWith('*') ? `<strong>${t}</strong>` : wrap(t, '**', 'strong', before(), after);
        if (s.underline === true) t = `<u>${t}</u>`;
        out += lead + t + trail;
        return;
      }
      case 'link': {
        const text = inlineMarkdown(node.content, links);
        const page = /^notesapp:\/\/page\/([\w-]+)/.exec(node.href)?.[1];
        const to = page === undefined ? href(node.href) : links.page(page);
        out += to === null || to === '' ? text : `[${text}](${to})`;
        return;
      }
      case 'mention':
        out += pageLink(node.pageId, links);
        return;
      case 'date':
        out += escape(node.date);
        return;
      case 'equation':
        out += `$${node.expression.replace(/\s*\n\s*/g, ' ').trim()}$`;
        return;
      default:
        node satisfies never;
    }
  });
  return out;
}

function pageLink(pageId: string | null, links: Links): string {
  if (pageId === null) return '';
  const title = escape(links.title(pageId) || 'Untitled');
  const to = links.page(pageId);
  return to === null ? title : `[${title}](${to})`;
}

/** Signs at the start of a line that would make it something else than text. */
function safeStart(line: string): string {
  return line
    .replace(/^( +|\t+)/, (s) => '&nbsp;'.repeat(s.length))
    .replace(/^([#>]|[+-](?=\s|$)|-(?=-*\s*$)|=(?==*\s*$))/, '\\$1')
    .replace(/^(\d{1,9})([.)])(?=\s|$)/, '$1\\$2');
}

function lines(text: string): string {
  return text.replace(/\s+$/u, '').split('\n').map(safeStart).join('  \n');
}

function oneLine(content: BlockContent, links: Links): string {
  return Array.isArray(content) ? inlineMarkdown(content, links).replace(/\s*\n\s*/g, ' ').trim() : '';
}

function textOf(content: BlockContent, links: Links): string {
  return Array.isArray(content) ? lines(inlineMarkdown(content, links)) : '';
}

function indent(text: string, by: string): string {
  return text.replace(/\n(?=[^\n])/g, `\n${by}`);
}

const cell = (text: string): string => text.trim().replace(/\\?\|/g, '\\|').replace(/\s*\n\s*/g, '<br>');

export function markdownTable(rows: string[][]): string {
  const width = Math.max(1, ...rows.map((r) => r.length));
  const line = (r: string[]): string => `| ${Array.from({ length: width }, (_, i) => cell(r[i] ?? '')).join(' | ')} |`;
  return [line(rows[0] ?? []), `|${' --- |'.repeat(width)}`, ...rows.slice(1).map(line)].join('\n');
}

const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const LISTS = new Set(['bulleted_list_item', 'numbered_list_item', 'to_do']);

export function blocksMarkdown(nodes: Node[], links: Links): string {
  let out = '';
  let count = 0;
  let before: string | null = null;
  const add = (text: string, type: string): void => {
    if (text === '') return;
    // items of one list stay together; everything else is set apart by an empty line
    out += out === '' ? text : `${LISTS.has(type) && before !== null && LISTS.has(before) && type === before ? '\n' : '\n\n'}${text}`;
    before = type;
  };
  for (const { block: b, children } of nodes) {
    if (b.type === 'numbered_list_item') count = typeof b.props.start === 'number' ? b.props.start : before === 'numbered_list_item' ? count + 1 : 1;
    const inside = children.length > 0 ? blocksMarkdown(children, links) : '';
    const item = (mark: string, text: string): string => {
      const by = ' '.repeat(mark.length);
      const kids = inside === '' ? '' : `\n${LISTS.has(children[0]!.block.type) ? '' : '\n'}${by}${indent(inside, by)}`;
      return `${mark}${indent(text, by)}${kids}`;
    };
    const quoted = (text: string): string => [text, inside].filter((x) => x !== '').join('\n\n').split('\n').map((l) => (l === '' ? '>' : `> ${l}`)).join('\n');
    const flat = (text: string): void => {
      add(text, b.type);
      add(inside, 'inside');
    };
    const file = (): { href: string; name: string } | null => {
      const f = links.file(str(b.props.fileId));
      return f ? { href: f.href, name: str(b.props.name) || f.name } : null;
    };
    switch (b.type) {
      case 'paragraph':
        flat(textOf(b.content, links));
        break;
      case 'heading':
        flat(`${'#'.repeat(Math.min(6, Math.max(1, Number(b.props.level) || 1)))} ${oneLine(b.content, links)}`.trimEnd());
        break;
      case 'bulleted_list_item':
        add(item('- ', textOf(b.content, links)), b.type);
        break;
      case 'numbered_list_item':
        add(item(`${count}. `, textOf(b.content, links)), b.type);
        break;
      case 'to_do':
        // the box is part of the text: what is inside the item lines up with the "-"
        add(item('- ', `[${b.props.checked === true ? 'x' : ' '}] ${textOf(b.content, links)}`), b.type);
        break;
      case 'quote':
        add(quoted(textOf(b.content, links)), b.type);
        break;
      case 'callout':
        add(['<aside>', `${str(b.props.emoji)} ${textOf(b.content, links)}`.trim(), inside, '</aside>'].filter((x) => x !== '').join('\n\n'), b.type);
        break;
      case 'toggle': {
        // this line is HTML to every reader, so its marks are too
        const summary = Array.isArray(b.content) ? inlineHtml(b.content.map((n) => (n.type === 'equation' ? { type: 'text' as const, text: n.expression, styles: { code: true } } : n)), links) : '';
        add([`<details>\n<summary>${summary}</summary>`, inside, '</details>'].filter((x) => x !== '').join('\n\n'), b.type);
        break;
      }
      case 'divider':
        flat('---');
        break;
      case 'code': {
        const code = Array.isArray(b.content) ? b.content.map((n) => (n.type === 'text' ? n.text : '')).join('') : '';
        const fence = '`'.repeat(Math.max(3, ...[...code.matchAll(/`{3,}/g)].map((m) => m[0].length + 1)));
        const lang = str(b.props.language);
        flat(`${fence}${lang === 'text' ? '' : lang.replace(/[`\s]/g, '')}\n${code}\n${fence}`);
        break;
      }
      case 'equation':
        flat(`$$\n${Array.isArray(b.content) ? b.content.map((n) => (n.type === 'equation' ? n.expression : n.type === 'text' ? n.text : '')).join('').trim() : ''}\n$$`);
        break;
      case 'table':
        flat(Array.isArray(b.content) ? '' : markdownTable(b.content.rows.map((r) => r.map((c) => inlineMarkdown(c, links)))));
        break;
      case 'child_page':
      case 'child_database':
      case 'link_to_page':
        flat(pageLink(b.refPageId, links));
        break;
      case 'image': {
        const f = file();
        flat(f ? `![${escape(str(b.props.caption) || str(b.props.alt) || f.name).replace(/\s*\n\s*/g, ' ')}](${f.href})` : escape(str(b.props.caption)));
        break;
      }
      case 'video':
      case 'audio':
      case 'file':
      case 'pdf': {
        const f = file();
        flat(f ? `[${escape(f.name)}](${f.href})` : escape(str(b.props.name)));
        if (str(b.props.caption) !== '') add(lines(escape(str(b.props.caption))), 'caption');
        break;
      }
      case 'bookmark': {
        const url = str(b.props.url);
        flat(url === '' ? '' : `[${escape(str(b.props.title) || url).replace(/\s*\n\s*/g, ' ')}](${href(url)})`);
        break;
      }
      case 'column_list':
      case 'column':
        add(inside, 'inside');
        break;
      case 'table_of_contents':
      case 'breadcrumb':
        flat(''); // worked out by the app, not part of the text
        break;
      default:
        b.type satisfies never;
    }
  }
  return out;
}

export function pageMarkdown(page: { title: string; properties: { name: string; value: string }[] }, nodes: Node[], links: Links): string {
  const props = page.properties.map((p) => `${escape(p.name)}: ${escape(p.value.replace(/\s*\n\s*/g, ' '))}`).join('  \n');
  return `${[`# ${escape(page.title).replace(/\s*\n\s*/g, ' ') || 'Untitled'}`, props, blocksMarkdown(nodes, links)].filter((x) => x !== '').join('\n\n')}\n`;
}
