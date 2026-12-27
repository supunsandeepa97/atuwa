// A page as HTML, for a web browser and for making a PDF. Pure. Every text from the notes goes
// through esc(), every address through webHref(): an exported page never carries a script.
import katex from 'katex';
import type { Links, Node } from './exportPlan.ts';
import type { InlineNode } from './types.ts';

export function esc(text: string): string {
  return text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

/** Only addresses that open a page or a mail. */
export function webHref(address: string): string | null {
  try {
    const u = new URL(address.trim());
    return ['http:', 'https:', 'mailto:'].includes(u.protocol) ? u.toString() : null;
  } catch {
    return null;
  }
}

const COLOURS = new Set(['gray', 'brown', 'red', 'orange', 'yellow', 'green', 'blue', 'purple', 'pink']);
const str = (v: unknown): string => (typeof v === 'string' ? v : '');

function colourClass(text: unknown, back: unknown): string {
  return [COLOURS.has(str(text)) ? `c-${str(text)}` : '', COLOURS.has(str(back)) ? `b-${str(back)}` : ''].filter((x) => x !== '').join(' ');
}

function math(expression: string, displayMode: boolean): string {
  try {
    return katex.renderToString(expression, { displayMode, throwOnError: true, output: 'mathml', trust: false });
  } catch {
    return `<code>${esc(expression)}</code>`;
  }
}

function link(text: string, to: string | null): string {
  return to === null ? text : `<a href="${esc(to)}">${text}</a>`;
}

export function inlineHtml(nodes: InlineNode[], links: Links): string {
  return nodes
    .map((node): string => {
      switch (node.type) {
        case 'text': {
          const s = node.styles ?? {};
          let t = esc(node.text).replace(/\n/g, '<br>');
          if (s.code === true) t = `<code>${t}</code>`;
          if (s.strike === true) t = `<s>${t}</s>`;
          if (s.underline === true) t = `<u>${t}</u>`;
          if (s.italic === true) t = `<em>${t}</em>`;
          if (s.bold === true) t = `<strong>${t}</strong>`;
          const c = colourClass(s.textColor, s.backgroundColor);
          return c === '' ? t : `<span class="${c}">${t}</span>`;
        }
        case 'link': {
          const page = /^notesapp:\/\/page\/([\w-]+)/.exec(node.href)?.[1];
          return link(inlineHtml(node.content, links), page === undefined ? webHref(node.href) : links.page(page));
        }
        case 'mention':
          return link(esc(links.title(node.pageId) || 'Untitled'), links.page(node.pageId));
        case 'date':
          return `<time>${esc(node.date)}</time>`;
        case 'equation':
          return math(node.expression, false);
        default:
          return node satisfies never;
      }
    })
    .join('');
}

export interface HtmlOptions {
  /** A database shown inside its page. */
  database: (pageId: string) => string | null;
  /** False: other files than pictures are named, not linked (a PDF). */
  linkFiles?: boolean;
}

const LIST: Record<string, string> = { bulleted_list_item: 'ul', numbered_list_item: 'ol', to_do: 'ul class="todo"' };

export function blocksHtml(nodes: Node[], links: Links, opts: HtmlOptions): string {
  let out = '';
  let open: string | null = null;
  const close = (): void => {
    if (open !== null) out += `</${LIST[open]!.split(' ')[0]}>\n`;
    open = null;
  };
  for (const { block: b, children } of nodes) {
    const inside = children.length > 0 ? blocksHtml(children, links, opts) : '';
    const nested = inside === '' ? '' : `<div class="in">${inside}</div>`;
    const text = Array.isArray(b.content) ? inlineHtml(b.content, links) : '';
    const c = colourClass(b.props.textColor, b.props.backgroundColor);
    const align = ['center', 'right', 'justify'].includes(str(b.props.textAlignment)) ? ` style="text-align:${str(b.props.textAlignment)}"` : '';
    const attrs = `${c === '' ? '' : ` class="${c}"`}${align}`;
    if (LIST[b.type] !== undefined) {
      const start = b.type === 'numbered_list_item' && typeof b.props.start === 'number' ? b.props.start : null;
      if (open !== b.type || start !== null) {
        close();
        out += `<${LIST[b.type]}${start === null ? '' : ` start="${Math.trunc(start)}"`}>\n`;
        open = b.type;
      }
      const box = b.type === 'to_do' ? `<input type="checkbox" disabled${b.props.checked === true ? ' checked' : ''}> ` : '';
      out += `<li${attrs}>${box}${text}${inside}</li>\n`;
      continue;
    }
    close();
    const file = links.file(str(b.props.fileId));
    const name = esc(str(b.props.name) || file?.name || '');
    const caption = str(b.props.caption) === '' ? '' : `<figcaption>${esc(str(b.props.caption))}</figcaption>`;
    switch (b.type) {
      case 'paragraph':
        out += `<p${attrs}>${text === '' ? '<br>' : text}</p>\n${nested}`;
        break;
      case 'heading': {
        // the title of the page is the h1
        const level = Math.min(6, Math.max(1, Number(b.props.level) || 1) + 1);
        out += `<h${level}${attrs}>${text}</h${level}>\n${nested}`;
        break;
      }
      case 'toggle':
        out += `<details open${attrs}><summary>${text}</summary>${nested}</details>\n`;
        break;
      case 'quote':
        out += `<blockquote${attrs}>${text}${inside}</blockquote>\n`;
        break;
      case 'callout':
        out += `<div class="callout ${c}"><span>${esc(str(b.props.emoji))}</span><div>${text}${inside}</div></div>\n`;
        break;
      case 'divider':
        out += `<hr>\n${nested}`;
        break;
      case 'code':
        out += `<pre><code>${Array.isArray(b.content) ? esc(b.content.map((n) => (n.type === 'text' ? n.text : '')).join('')) : ''}</code></pre>\n${nested}`;
        break;
      case 'equation':
        out += `<div class="math">${math(Array.isArray(b.content) ? b.content.map((n) => (n.type === 'equation' ? n.expression : n.type === 'text' ? n.text : '')).join('') : '', true)}</div>\n${nested}`;
        break;
      case 'table': {
        const rows = Array.isArray(b.content) ? [] : b.content.rows;
        const heads = Number(b.props.headerRows) || 0;
        const cols = Number(b.props.headerCols) || 0;
        out += `<table>${rows.map((r, y) => `<tr>${r.map((cell, x) => (y < heads || x < cols ? `<th>${inlineHtml(cell, links)}</th>` : `<td>${inlineHtml(cell, links)}</td>`)).join('')}</tr>`).join('\n')}</table>\n${nested}`;
        break;
      }
      case 'child_database': {
        const table = b.refPageId === null ? null : opts.database(b.refPageId);
        if (table !== null) {
          out += `<h3>${link(esc(links.title(b.refPageId!) || 'Untitled'), links.page(b.refPageId!))}</h3>\n${table}`;
          break;
        }
        out += b.refPageId === null ? '' : `<p>${link(esc(links.title(b.refPageId) || 'Untitled'), links.page(b.refPageId))}</p>\n`;
        break;
      }
      case 'child_page':
      case 'link_to_page':
        out += b.refPageId === null ? nested : `<p>${link(esc(links.title(b.refPageId) || 'Untitled'), links.page(b.refPageId))}</p>\n${nested}`;
        break;
      case 'image': {
        const width = typeof b.props.width === 'number' && b.props.width > 0 ? ` style="width:${Math.round(b.props.width)}px"` : '';
        out += `<figure>${file ? `<img src="${esc(file.href)}" alt="${esc(str(b.props.alt))}"${width}>` : ''}${caption}</figure>\n${nested}`;
        break;
      }
      case 'video':
      case 'audio':
      case 'file':
      case 'pdf':
        out += `<figure>${link(name, file && opts.linkFiles !== false ? file.href : null)}${caption}</figure>\n${nested}`;
        break;
      case 'bookmark': {
        const url = str(b.props.url);
        const about = str(b.props.description);
        out += url === '' ? nested : `<p class="bookmark">${link(esc(str(b.props.title) || url), webHref(url))}${about === '' ? '' : `<br><small>${esc(about)}</small>`}</p>\n${nested}`;
        break;
      }
      case 'column_list':
        out += `<div class="columns">${inside}</div>\n`;
        break;
      case 'column':
        out += `<div>${inside}</div>\n`;
        break;
      case 'table_of_contents':
      case 'breadcrumb':
        out += nested; // worked out by the app, not part of the text
        break;
      default:
        out += '';
    }
  }
  close();
  return out;
}

export function tableHtml(table: { columns: string[]; rows: { pageId: string; cells: string[] }[] }, links: Links): string {
  const row = (r: { pageId: string; cells: string[] }): string =>
    `<tr>${r.cells.map((v, i) => `<td>${i === 0 ? link(esc(v || 'Untitled'), links.page(r.pageId)) : link(esc(v).replace(/\n/g, '<br>'), /^https?:\/\//i.test(v) ? webHref(v) : null)}</td>`).join('')}</tr>`;
  return `<table class="db"><thead><tr>${table.columns.map((c) => `<th>${esc(c)}</th>`).join('')}</tr></thead><tbody>\n${table.rows.map(row).join('\n')}\n</tbody></table>\n`;
}

export function sectionHtml(page: { id: string; title: string; icon: string | null; iconImage?: string | null; cover: string | null; font: string; properties: { name: string; value: string }[] }, body: string): string {
  const props = page.properties.length === 0 ? '' : `<table class="props">${page.properties.map((p) => `<tr><th>${esc(p.name)}</th><td>${esc(p.value).replace(/\n/g, '<br>')}</td></tr>`).join('')}</table>\n`;
  return `<article id="p-${esc(page.id)}" class="font-${page.font === 'serif' || page.font === 'mono' ? page.font : 'default'}">
${page.cover === null ? '' : `<img class="cover" src="${esc(page.cover)}" alt="">\n`}${page.iconImage ? `<div class="icon"><img src="${esc(page.iconImage)}" alt=""></div>\n` : page.icon === null ? '' : `<div class="icon">${esc(page.icon)}</div>\n`}<h1>${esc(page.title || 'Untitled')}</h1>
${props}${body}</article>
`;
}

const CSS = `
:root{color-scheme:light}
body{margin:0;background:#fff;color:#25231f;font:16px/1.55 system-ui,"Segoe UI",sans-serif}
article{max-width:44rem;margin:0 auto;padding:2.5rem 1.5rem 4rem;overflow-wrap:anywhere}
article.font-serif{font-family:Georgia,serif}article.font-mono{font-family:ui-monospace,Consolas,monospace}
h1{font-size:2.2rem;line-height:1.2;margin:.3em 0 .6em}h2{font-size:1.6rem}h3{font-size:1.3rem}h4{font-size:1.1rem}
h2,h3,h4{line-height:1.3;margin:1.4em 0 .4em}p{margin:.35em 0}
a{color:#1f5fa8}img{max-width:100%;height:auto}.cover{width:100%;max-height:14rem;object-fit:cover}.icon{font-size:3.2rem;line-height:1.1}.icon img{width:4rem;height:4rem;object-fit:cover}
figure{margin:.8em 0}figcaption,small{color:#6b675f;font-size:.875rem}
.in{padding-inline-start:1.5em}ul,ol{padding-inline-start:1.6em;margin:.35em 0}ul.todo{list-style:none;padding-inline-start:.2em}
blockquote{margin:.6em 0;padding:.1em 0 .1em 1em;border-inline-start:3px solid #25231f}
.callout{display:flex;gap:.7em;padding:.8em 1em;margin:.6em 0;border-radius:6px;background:#f3f1ec}.callout>div{flex:1;min-width:0}
pre{background:#f3f1ec;padding:1em;border-radius:6px;white-space:pre-wrap}code{font-family:ui-monospace,Consolas,monospace;font-size:.9em}
:not(pre)>code{background:#f3f1ec;padding:.1em .3em;border-radius:4px}
table{border-collapse:collapse;margin:.8em 0;max-width:100%}td,th{border:1px solid #d9d5cc;padding:.35em .6em;text-align:start;vertical-align:top}th{background:#f8f6f2;font-weight:600}
.props{font-size:.9rem}.props td,.props th{border:0;background:none;padding:.15em 1.2em .15em 0}.props th{color:#6b675f;font-weight:400}
.db{font-size:.9rem}.columns{display:flex;gap:2rem}.columns>div{flex:1;min-width:0}
hr{border:0;border-top:1px solid #d9d5cc;margin:1.2em 0}.math{margin:.8em 0;overflow:auto hidden}
.bookmark{border:1px solid #d9d5cc;border-radius:6px;padding:.6em .9em}
.c-gray{color:#6b675f}.c-brown{color:#7a4f33}.c-red{color:#b3322b}.c-orange{color:#b45d10}.c-yellow{color:#8a6a00}.c-green{color:#2f7044}.c-blue{color:#1f5fa8}.c-purple{color:#6e45a5}.c-pink{color:#a83a77}
.b-gray{background:#ecebe8}.b-brown{background:#f0e6df}.b-red{background:#fbe3e1}.b-orange{background:#fbe8d6}.b-yellow{background:#faf1cf}.b-green{background:#e1f0e5}.b-blue{background:#dfebf8}.b-purple{background:#ece3f6}.b-pink{background:#f8e2ee}
@media(max-width:40rem){.columns{display:block}}
@media print{.math{overflow:visible}article{max-width:none;padding:0;break-before:page}article:first-of-type{break-before:auto}pre,figure,tr,.callout{break-inside:avoid}h2,h3,h4{break-after:avoid}thead{display:table-header-group}body{-webkit-print-color-adjust:exact;print-color-adjust:exact}}
`;

export function documentStart(title: string): string {
  // the policy is a second lock: nothing in an exported page may run or call out
  return `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src 'self' file: data:; style-src 'unsafe-inline'">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title || 'Untitled')}</title>
<style>${CSS}</style>
</head>
<body>
`;
}

export function documentEnd(): string {
  return '</body>\n</html>\n';
}
