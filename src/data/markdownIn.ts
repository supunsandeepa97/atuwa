// Markdown to blocks: CommonMark with tables and task lists, and what Notion and Obsidian add
// (<aside>, <details>, $formulas$, [[page links]], > [!note]). Pure. Nothing is thrown away: HTML
// that has no meaning here is kept as a piece of code.
import { Marked } from 'marked';
import type { Token, Tokens, TokenizerAndRendererExtension } from 'marked';
import type { BlockContent, BlockType, InlineNode } from './types.ts';

/** A block before it has an id. */
export interface NewBlock {
  type: BlockType;
  props: Record<string, unknown>;
  content: BlockContent;
  refPageId?: string | null;
  children: NewBlock[];
}

/** What a link or picture address stands for. `page` and `file` are the caller's own keys. */
export type Target = { page: string; title: string } | { file: string; name: string; kind: 'image' | 'video' | 'audio' | 'pdf' | 'file' } | { web: string } | null;

export interface Resolver {
  /** An address as written in a link. */
  link: (address: string) => Target;
  /** A name as written in [[ ]]. */
  wiki: (name: string) => Target;
}

/** Links to pages that have no id yet; importTree.ts puts the id in. */
export const PAGE_KEY = 'import-page:';

const CODE_NAMES: Record<string, string> = {
  txt: 'text', plain: 'text', plaintext: 'text', 'plain text': 'text', sh: 'bash', shell: 'bash', zsh: 'bash', 'c++': 'cpp', cs: 'csharp', 'c#': 'csharp', js: 'javascript', jsx: 'javascript',
  md: 'markdown', ps1: 'powershell', py: 'python', rb: 'ruby', rs: 'rust', ts: 'typescript', tsx: 'typescript', vb: 'vba', yml: 'yaml', golang: 'go', htm: 'html', kt: 'kotlin',
};
const CODE_LANGUAGES = new Set(['text', 'bash', 'c', 'cpp', 'csharp', 'css', 'go', 'html', 'java', 'javascript', 'json', 'kotlin', 'markdown', 'php', 'powershell', 'python', 'ruby', 'rust', 'sql', 'swift', 'typescript', 'vba', 'xml', 'yaml']);

function codeLanguage(text: string | undefined): string {
  const lang = (text ?? '').trim().toLowerCase().split(/\s+/).slice(0, 2).join(' ');
  const one = CODE_NAMES[lang] ?? CODE_NAMES[lang.split(' ')[0]!] ?? lang.split(' ')[0]!;
  return CODE_LANGUAGES.has(one) ? one : 'text';
}

const ENTITIES: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0', copy: '©', reg: '®', trade: '™', hellip: '…', mdash: '—', ndash: '–', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”',
  bull: '•', middot: '·', times: '×', deg: '°', euro: '€', pound: '£', yen: '¥', cent: '¢', sect: '§', para: '¶', laquo: '«', raquo: '»', rarr: '→', larr: '←', plusmn: '±', frac12: '½',
};

export function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|\w{2,8});/gi, (all, name: string) => {
    if (name[0] !== '#') return Object.hasOwn(ENTITIES, name) ? ENTITIES[name]! : all;
    const code = name[1] === 'x' || name[1] === 'X' ? parseInt(name.slice(2), 16) : Number(name.slice(1));
    return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : all;
  });
}

const EXTENSIONS: TokenizerAndRendererExtension[] = [
  {
    name: 'blockMath',
    level: 'block',
    start: (src) => /(?:^|\n)\$\$/.exec(src)?.index,
    tokenizer(src) {
      const m = /^\$\$[ \t]*\n?([\s\S]+?)\n?[ \t]*\$\$[ \t]*(?:\n|$)/.exec(src);
      return m ? { type: 'blockMath', raw: m[0], text: m[1]!.trim() } : undefined;
    },
  },
  {
    name: 'inlineMath',
    level: 'inline',
    start: (src) => {
      const i = src.indexOf('$');
      return i < 0 ? undefined : i;
    },
    tokenizer(src) {
      const m = /^\$\$([^$\n]+)\$\$|^\$(?![\s$])([^$\n]*[^\s$\\]|[^\s$\\])\$(?!\d)/.exec(src);
      return m ? { type: 'inlineMath', raw: m[0], text: (m[1] ?? m[2]!).trim() } : undefined;
    },
  },
  {
    name: 'wiki',
    level: 'inline',
    start: (src) => /!?\[\[/.exec(src)?.index,
    tokenizer(src) {
      const m = /^(!?)\[\[([^[\]\n|]+)(?:\|([^[\]\n]*))?\]\]/.exec(src);
      return m ? { type: 'wiki', raw: m[0], embed: m[1] === '!', target: m[2]!.trim(), text: m[3]?.trim() ?? '' } : undefined;
    },
  },
];

const marked = new Marked({ gfm: true, extensions: EXTENSIONS });

type Styles = Record<string, boolean | string>;

const TAG_STYLE: Record<string, string> = { b: 'bold', strong: 'bold', i: 'italic', em: 'italic', u: 'underline', ins: 'underline', s: 'strike', strike: 'strike', del: 'strike', code: 'code', kbd: 'code' };

/** The tags that shape text. Anything else in < > (List<String>, <your name>) is what the person wrote. */
const TAGS = new Set(
  ('a abbr address article aside b bdi bdo big blockquote br button caption center cite code col colgroup dd del details dfn div dl dt em figcaption figure font footer h1 h2 h3 h4 h5 h6 header hr i ' +
    'img ins kbd li main mark nav ol p picture pre q rp rt ruby s samp section small span strike strong sub summary sup table tbody td tfoot th thead tr tt u ul wbr').split(' '),
);
/** Tags of web pages whose names people also write as "fill this in": alone, as in <title>, they are words. */
const PAGE_TAGS = new Set(
  ('area base body button canvas data datalist dialog fieldset form g head hgroup html input label legend link map menu meta meter noscript object optgroup option output param path picture progress ' +
    'rect circle line polygon script search select slot style svg symbol template textarea time title track use').split(' '),
);
/** Tags that show something from an address. */
const MEDIA = new Set(['img', 'video', 'audio', 'source', 'iframe', 'embed']);

/** An address that led nowhere, as text. A place on the same page says nothing here. */
function lost(address: string): string {
  const a = address.trim();
  if (a === '' || a.startsWith('#')) return '';
  return /^data:/i.test(a) ? `[${/^data:([^;,]*)/i.exec(a)![1] || 'data'}]` : a;
}

/** Collects one run of text: marks from both Markdown and HTML, and pictures that must stand on their own. */
class Line {
  nodes: InlineNode[] = [];
  /** Pictures and files found in the text: they become blocks after it. */
  after: NewBlock[] = [];
  private open: { tag: string; style: string | null }[] = [];
  private links: { nodes: InlineNode[]; address: string }[] = [];
  private r: Resolver;

  constructor(r: Resolver) {
    this.r = r;
  }

  private styles(extra: Styles): Styles | undefined {
    const all: Styles = { ...extra };
    for (const o of this.open) if (o.style !== null) all[o.style] = true;
    if (all.code === true) return { code: true }; // the editor has no bold or slanted code
    return Object.keys(all).length > 0 ? all : undefined;
  }

  text(text: string, extra: Styles = {}): void {
    if (text === '') return;
    const styles = this.styles(extra);
    const last = this.nodes.at(-1);
    if (last?.type === 'text' && JSON.stringify(last.styles) === JSON.stringify(styles)) last.text += text;
    else this.nodes.push(styles ? { type: 'text', text, styles } : { type: 'text', text });
  }

  private startLink(address: string): void {
    this.links.push({ nodes: this.nodes, address });
    this.nodes = [];
  }

  private endLink(): void {
    const l = this.links.pop();
    if (!l) return;
    const inner = this.nodes;
    this.nodes = l.nodes;
    this.put(this.r.link(l.address), inner, l.address);
  }

  /** A link with its text. A link to a file keeps the text here and puts the file after the line. */
  private put(target: Target, inner: InlineNode[], address: string): void {
    // a link holds text only: what a picture inside it stands for is said in words
    const text = inner.flatMap((n) => (n.type === 'link' ? n.content : [n])).map((n): InlineNode => (n.type === 'equation' ? { type: 'text', text: n.expression } : n.type === 'text' && n.styles?.code === true ? { type: 'text', text: n.text } : n)); // nor code that is a link
    const words = text.map((n) => (n.type === 'text' ? n.text : '')).join('');
    if (target === null) {
      this.nodes.push(...inner);
      const where = lost(address);
      if (where !== '' && !words.includes(where)) this.text(words.trim() === '' ? where : ` (${where})`);
    } else if ('web' in target) this.nodes.push({ type: 'link', href: target.web, content: words.trim() === '' ? [{ type: 'text', text: target.web }] : text });
    else if (this.links.length > 0) this.nodes.push(...text); // inside another link
    else if ('page' in target && words.trim() === '') this.nodes.push({ type: 'mention', pageId: PAGE_KEY + target.page });
    else if ('page' in target) this.nodes.push(words.trim() === target.title.trim() ? { type: 'mention', pageId: PAGE_KEY + target.page } : { type: 'link', href: PAGE_KEY + target.page, content: text });
    else {
      this.nodes.push(...inner);
      // a small picture that links to itself is one picture
      if (this.after.at(-1)?.props.fileId !== target.file) this.after.push(fileBlock(target, ''));
    }
  }

  image(address: string, alt: string): void {
    const target = this.r.link(address);
    if (target === null) {
      const where = lost(address);
      this.text(alt === '' || where === '' ? alt || where : `${alt} (${where})`);
    }
    else if ('file' in target) this.after.push(fileBlock(target, alt));
    else if ('web' in target) this.nodes.push({ type: 'link', href: target.web, content: [{ type: 'text', text: alt || target.web }] }); // never fetched
    else this.put(target, [{ type: 'text', text: alt || target.title }], address);
  }

  tag(html: string): void {
    const m = /^<(\/?)([a-z][a-z0-9]*)((?:[\s/][\s\S]*)?)>$/i.exec(html.trim());
    const tag = m?.[2]!.toLowerCase() ?? '';
    const page = m !== null && PAGE_TAGS.has(tag) && (m[1] === '/' || m[3]!.trim() !== '');
    if (!m || !(TAGS.has(tag) || MEDIA.has(tag) || page)) {
      if (!html.startsWith('<!--')) this.text(decodeEntities(html));
      return;
    }
    const closing = m[1] === '/';
    if (tag === 'br') this.text('\n');
    else if (MEDIA.has(tag)) {
      const src = attribute(m[3]!, 'src');
      if (src !== null) this.image(src, attribute(m[3]!, 'alt') ?? '');
    } else if (tag === 'a') {
      if (closing) this.endLink();
      else this.startLink(attribute(m[3]!, 'href') ?? '');
    } else if (closing) {
      const i = this.open.findLastIndex((o) => o.tag === tag);
      if (i >= 0) this.open.splice(i, 1);
    } else if (!m[3]!.endsWith('/')) this.open.push({ tag, style: TAG_STYLE[tag] ?? null });
  }

  /** Text that is HTML, not Markdown. */
  html(html: string): void {
    for (const part of html.replace(/<!--[\s\S]*?-->/g, '').split(/(<\/?[a-z][^>]*>)/i)) {
      if (/^<\/?[a-z]/i.test(part)) this.tag(part);
      else this.text(decodeEntities(part.replace(/\s*\n\s*/g, ' ')));
    }
  }

  tokens(list: Token[], extra: Styles = {}): void {
    for (const token of list) {
      const t = token as Tokens.Generic;
      switch (t.type) {
        case 'text':
          if (Array.isArray(t.tokens) && t.tokens.length > 0) this.tokens(t.tokens, extra);
          else this.text(decodeEntities(String(t.text)), extra);
          break;
        case 'escape':
          this.text(decodeEntities(String(t.text)), extra);
          break;
        case 'strong':
          this.tokens(t.tokens ?? [], { ...extra, bold: true });
          break;
        case 'em':
          this.tokens(t.tokens ?? [], { ...extra, italic: true });
          break;
        case 'del':
          this.tokens(t.tokens ?? [], { ...extra, strike: true });
          break;
        case 'codespan':
          this.text(String(t.text), { ...extra, code: true });
          break;
        case 'br':
          this.text('\n', extra);
          break;
        case 'link':
          this.startLink(String(t.href));
          this.tokens(t.tokens ?? [], extra);
          this.endLink();
          break;
        case 'image':
          this.image(String(t.href), decodeEntities(String(t.text ?? '')));
          break;
        case 'inlineMath':
          this.nodes.push({ type: 'equation', expression: String(t.text) });
          break;
        case 'wiki': {
          const target = this.r.wiki(String(t.target));
          const label = String(t.text) || String(t.target);
          if (target !== null && 'file' in target) this.after.push(fileBlock(target, /^\d+(x\d+)?$/.test(String(t.text)) ? '' : String(t.text)));
          else if (target === null) this.text(label, extra);
          else this.put(target, [{ type: 'text', text: String(t.text) || ('page' in target ? target.title : label) }], String(t.target));
          break;
        }
        case 'html':
          this.tag(String(t.text));
          break;
        case 'checkbox':
          break;
        default:
          this.text(String(t.text ?? t.raw ?? ''), extra);
      }
    }
  }

  done(): InlineNode[] {
    while (this.links.length > 0) this.endLink(); // an <a> never closed
    return trimmed(this.nodes);
  }
}

/** Without spaces and empty lines at both ends. A no-break space was put there on purpose. */
function trimmed(nodes: InlineNode[]): InlineNode[] {
  const out = nodes.map((n) => ({ ...n }));
  const first = out[0];
  if (first?.type === 'text') first.text = first.text.replace(/^[ \t\n]+/, '');
  const last = out.at(-1);
  if (last?.type === 'text') last.text = last.text.replace(/[ \t\n]+$/, '');
  return out.filter((n) => n.type !== 'text' || n.text !== '');
}

function attribute(attributes: string, name: string): string | null {
  const m = new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))`, 'i').exec(attributes);
  return m ? decodeEntities(m[1] ?? m[2] ?? m[3] ?? '') : null;
}

function fileBlock(file: { file: string; name: string; kind: string }, caption: string): NewBlock {
  // Notion and Atuwa put the file's name where there is no caption
  const said = caption.trim() === file.name || caption.trim() === file.name.replace(/\.\w+$/, '') ? '' : caption.trim();
  return { type: file.kind as BlockType, props: { fileId: file.file, name: file.name, caption: said }, content: [], children: [] };
}

const block = (type: BlockType, content: BlockContent = [], props: Record<string, unknown> = {}, children: NewBlock[] = []): NewBlock => ({ type, props, content, children });

function paragraph(tokens: Token[], r: Resolver): NewBlock[] {
  const line = new Line(r);
  line.tokens(tokens);
  const nodes = line.done();
  const only = nodes[0];
  // a line that is nothing but a link to a page: that page's own line
  if (nodes.length === 1 && line.after.length === 0 && only !== undefined) {
    const key = only.type === 'mention' ? only.pageId : only.type === 'link' && only.href.startsWith(PAGE_KEY) ? only.href : null;
    if (key !== null) return [{ ...block('link_to_page'), refPageId: key }];
  }
  // a line that is nothing but a link to a file: the file says its own name
  const file = line.after[0];
  if (line.after.length === 1 && file !== undefined && only?.type === 'text' && nodes.length === 1 && only.text === file.props.name) return line.after;
  return [...(nodes.length > 0 ? [block('paragraph', nodes)] : []), ...line.after];
}

const ALERTS: Record<string, string> = { note: '📝', info: 'ℹ️', tip: '💡', hint: '💡', important: '❗', warning: '⚠️', caution: '⚠️', danger: '⛔', error: '⛔', bug: '🐞', example: '📋', quote: '💬', success: '✅', check: '✅', done: '✅', question: '❓', help: '❓', faq: '❓', todo: '☑️', abstract: '📄', summary: '📄' };

/** The first line of text becomes the block's own text; the rest goes inside it. */
function withText(type: BlockType, inside: NewBlock[], props: Record<string, unknown> = {}): NewBlock {
  const first = inside[0];
  if (first?.type === 'paragraph') return block(type, first.content, props, [...first.children, ...inside.slice(1)]);
  return block(type, [], props, inside);
}

function callout(inside: NewBlock[]): NewBlock {
  const first = inside[0];
  let emoji = '💡';
  if (first?.type === 'paragraph' && Array.isArray(first.content) && first.content[0]?.type === 'text') {
    const m = /^(\p{Extended_Pictographic}(?:\uFE0F|\u200D\p{Extended_Pictographic}|[\u{1F3FB}-\u{1F3FF}])*|\p{Regional_Indicator}{2})\s*/u.exec(first.content[0].text);
    if (m) {
      emoji = m[1]!;
      first.content[0].text = first.content[0].text.slice(m[0].length);
      first.content = trimmed(first.content);
    }
  }
  return withText('callout', inside, { emoji });
}

function quote(t: Tokens.Blockquote, r: Resolver): NewBlock {
  const inner = (t.tokens ?? []) as Token[];
  const alert = /^\s*\[!(\w+)\][+-]?[ \t]*(.*)(?:\n|$)/.exec(t.text);
  if (alert) {
    const kind = alert[1]!.toLowerCase();
    const rest = blocksOf(marked.lexer(t.text.slice(alert[0].length)), r);
    const title = alert[2]!.trim();
    if (title !== '') rest.unshift(...paragraph(marked.Lexer.lexInline(title, marked.defaults), r));
    return withText('callout', rest, { emoji: Object.hasOwn(ALERTS, kind) ? ALERTS[kind] : '💡' });
  }
  const inside = blocksOf(inner, r);
  // paragraphs only: one quote with empty lines between them
  if (inside.length > 1 && inside.every((b) => b.type === 'paragraph' && b.children.length === 0)) {
    return block('quote', inside.flatMap((b, i): InlineNode[] => [...(i > 0 ? [{ type: 'text' as const, text: '\n\n' }] : []), ...(b.content as InlineNode[])]));
  }
  return withText('quote', inside);
}

function list(t: Tokens.List, r: Resolver): NewBlock[] {
  return t.items.map((item, i) => {
    const inside = blocksOf(item.tokens, r);
    // a to-do with no words yet: Markdown itself does not count that as a task
    const empty = item.task ? null : /^\s*\[([ xX])\][ \t]*(?:\n|$)/.exec(item.text);
    const first = inside[0];
    if (empty && first?.type === 'paragraph' && Array.isArray(first.content) && first.content[0]?.type === 'text') {
      first.content[0].text = first.content[0].text.replace(/^\[[ xX]\]/, '');
      first.content = trimmed(first.content);
    }
    const task = item.task || empty !== null;
    const props: Record<string, unknown> = task ? { checked: item.checked === true || (empty !== null && empty[1] !== ' ') } : {};
    if (!task && t.ordered && i === 0 && typeof t.start === 'number' && t.start !== 1) props.start = t.start;
    return withText(task ? 'to_do' : t.ordered ? 'numbered_list_item' : 'bulleted_list_item', inside, props);
  });
}

function cellNodes(tokens: Token[], r: Resolver, after: NewBlock[]): InlineNode[] {
  const line = new Line(r);
  line.tokens(tokens);
  after.push(...line.after);
  return line.done();
}

/** Text between an opening and its own closing tag, over as many tokens as it takes. */
function element(tokens: Token[], at: number, tag: string, depths: Map<string, number[]>): { inner: string; next: number } | null {
  // counted once for all tokens: a file with thousands of tags that are never closed must not take minutes
  let change = depths.get(tag);
  if (!change) {
    const open = new RegExp(`<${tag}\\b[^>]*>`, 'gi');
    const shut = new RegExp(`</${tag}\\s*>`, 'gi');
    // code between them may show the same tags: only real HTML counts
    depths.set(tag, (change = tokens.map((t) => (t.type === 'html' ? (t.raw.match(open)?.length ?? 0) - (t.raw.match(shut)?.length ?? 0) : 0))));
  }
  let depth = 0;
  for (let i = at; i < tokens.length; i += 1) {
    depth += change[i]!;
    if (tokens[i]!.type !== 'html' || depth > 0) continue;
    const raw = tokens.slice(at, i + 1).map((t) => t.raw).join('');
    const end = raw.toLowerCase().lastIndexOf(`</${tag}`);
    if (end < 0) return null;
    const tail = raw.slice(end).replace(/^<\/[^>]*>/, '');
    return { inner: raw.slice(raw.indexOf('>') + 1, end) + (tail.trim() === '' ? '' : `\n\n${tail}`), next: i + 1 };
  }
  return null;
}

function rawHtml(text: string, r: Resolver): NewBlock[] {
  const lines = text.replace(/<!--[\s\S]*?-->/g, '').replace(/<(style|script)\b[\s\S]*?<\/\1\s*>/gi, '').split(/<\/(?:p|div|h[1-6]|li|tr|section|article|blockquote|ul|ol|table)\s*>|<hr\s*\/?>/i);
  const out = lines.flatMap((l) => {
    const line = new Line(r);
    line.html(l);
    const nodes = line.done();
    return [...(nodes.length > 0 ? [block('paragraph', nodes)] : []), ...line.after];
  });
  if (out.length > 0 || text.replace(/<!--[\s\S]*?-->/g, '').replace(/<\/[^>]*>/g, '').trim() === '') return out;
  return [block('code', [{ type: 'text', text: text.trim() }], { language: 'html' })];
}

const labelKey = (label: string): string => label.replace(/\s+/g, ' ').trim().toLowerCase();

function countLabels(tokens: Token[]): Map<string, number> {
  const out = new Map<string, number>();
  for (const m of tokens.map((t) => t.raw).join('').matchAll(/\[([^[\]]+)\]/g)) out.set(labelKey(m[1]!), (out.get(labelKey(m[1]!)) ?? 0) + 1);
  return out;
}

function blocksOf(tokens: Token[], r: Resolver): NewBlock[] {
  const out: NewBlock[] = [];
  const depths = new Map<string, number[]>();
  let labels: Map<string, number> | null = null;
  for (let i = 0; i < tokens.length; i += 1) {
    const t = tokens[i] as Tokens.Generic;
    switch (t.type) {
      case 'space':
      case 'checkbox':
        break;
      case 'def': {
        // "[1]: https://..." belongs to a link in the text. One that no link uses is a line the person wrote.
        labels ??= countLabels(tokens);
        if ((labels.get(labelKey(String(t.raw).slice(String(t.raw).indexOf('[') + 1).split(']')[0]!)) ?? 0) < 2) out.push(block('paragraph', [{ type: 'text', text: String(t.raw).trim() }]));
        break;
      }
      case 'heading': {
        const line = new Line(r);
        line.tokens(t.tokens ?? []);
        const nodes = line.done();
        if (nodes.length > 0) out.push(block('heading', nodes, { level: Math.min(3, Number(t.depth) || 1) }));
        out.push(...line.after);
        break;
      }
      case 'paragraph':
      case 'text':
        out.push(...paragraph(t.tokens ?? [{ type: 'text', raw: t.raw, text: t.text } as Token], r));
        break;
      case 'list':
        out.push(...list(t as Tokens.List, r));
        break;
      case 'blockquote':
        out.push(quote(t as Tokens.Blockquote, r));
        break;
      case 'code':
        out.push(block('code', String(t.text) === '' ? [] : [{ type: 'text', text: String(t.text) }], { language: codeLanguage(t.lang as string | undefined) }));
        break;
      case 'hr':
        out.push(block('divider'));
        break;
      case 'blockMath':
        out.push(block('equation', [{ type: 'equation', expression: String(t.text) }]));
        break;
      case 'table': {
        const table = t as Tokens.Table;
        const after: NewBlock[] = [];
        const rows = [table.header, ...table.rows].map((row) => row.map((c) => cellNodes(c.tokens, r, after)));
        out.push(block('table', { type: 'table', rows }, { headerRows: 1 }), ...after);
        break;
      }
      case 'html': {
        const tag = /^\s*<(details|aside)\b/i.exec(String(t.text))?.[1]?.toLowerCase();
        const el = tag === undefined ? null : element(tokens, i, tag, depths);
        if (el === null) {
          out.push(...rawHtml(String(t.text), r));
          break;
        }
        i = el.next - 1;
        if (tag === 'aside') {
          out.push(callout(blocksOf(marked.lexer(el.inner.trim()), r)));
          break;
        }
        const m = /^\s*<summary\b[^>]*>([\s\S]*?)<\/summary\s*>/i.exec(el.inner);
        const line = new Line(r);
        line.html(m?.[1] ?? '');
        out.push(block('toggle', line.done(), {}, [...line.after, ...blocksOf(marked.lexer(el.inner.slice(m?.[0].length ?? 0).trim()), r)]));
        break;
      }
      default:
        out.push(block('paragraph', [{ type: 'text', text: String(t.text ?? t.raw ?? '') }]));
    }
  }
  return out;
}

export function readMarkdown(text: string, resolver: Resolver): NewBlock[] {
  let src = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const front: NewBlock[] = [];
  const m = /^---\n([\s\S]*?)\n---[ \t]*(?:\n|$)/.exec(src);
  // settings at the top of a file (Obsidian and others): kept, as what they are
  if (m && /^[\w-]+[ \t]*:/m.test(m[1]!)) {
    front.push(block('code', [{ type: 'text', text: m[1]! }], { language: 'yaml' }));
    src = src.slice(m[0].length);
  }
  let body: NewBlock[];
  try {
    body = blocksOf(marked.lexer(src), resolver);
  } catch (err) {
    if (!(err instanceof RangeError)) throw err;
    // lists or quotes nested a thousand deep: the text as it is, rather than no import at all
    body = [block('code', [{ type: 'text', text: src }], { language: 'markdown' })];
  }
  return body[0]?.type === 'heading' ? [body[0], ...front, ...body.slice(1)] : [...front, ...body];
}
