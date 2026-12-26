// Plain text pasted into a page.
//
// BlockNote reads pasted plain text as Markdown. For ordinary text that loses characters: x*y*z
// turned "y" italic, <name> vanished, C:\Users\*new* lost a backslash, and a text of many lines
// became one block. So the text is looked at first:
//   plain     one paragraph per line, every character as it was
//   list      lines that start with "- ", "1. " or "[ ]" become list items; their text stays literal
//   markdown  text that is clearly Markdown (headings, fences, tables, **bold**, links) is read as such

export type PasteKind = 'plain' | 'list' | 'markdown';

const MARKDOWN = [
  /^\s*(```|~~~)/m, // a fence
  /^#{1,6} +\S/m, // a heading
  /^\s*\|?(\s*:?-{3,}:?\s*\|)+/m, // the rule under a table's header
  /^> ?\S/m, // a quote
  /(^|[\s(])\*\*[^\s*]([^*\n]*[^\s*])?\*\*(?=[\s).,;:!?]|$)/m, // **bold**
  /\[[^\]\n]+\]\(https?:\/\/[^)\s]+\)/, // [text](https://...)
];
const MARKER = /^(\s*)((?:[-*+]|\d{1,4}[.)])(?: +\[[ xX]\])?|\[[ xX]?\])( +)(?=\S)/;

export function pasteKind(text: string): PasteKind {
  const t = text.replace(/\r\n?/g, '\n');
  if (MARKDOWN.some((re) => re.test(t))) return 'markdown';
  if (t.split('\n').some((line) => MARKER.test(line))) return 'list';
  return 'plain';
}

/** One web address and nothing else: left to the editor, which makes a link of it. */
export function isBareAddress(text: string): boolean {
  return /^https?:\/\/\S+$/i.test(text.trim());
}

/** Every character that could mean something in Markdown, marked as literal. */
function literal(text: string): string {
  return text.replace(/[\\`*_{}[\]<>()#+\-.!|~]/g, (c) => `\\${c}`);
}

/** Spaces at the start of a line, kept (four plain ones would make a code block). */
function indent(space: string): string {
  return '\u00a0'.repeat(space.replace(/\t/g, '    ').length);
}

/** List text as Markdown: the markers count, everything else is literal. */
export function listAsMarkdown(text: string): string {
  const out: string[] = [];
  for (const line of text.replace(/\r\n?/g, '\n').split('\n')) {
    if (line.trim() === '') continue;
    const m = MARKER.exec(line);
    if (m) {
      const mark = m[2]!.startsWith('[') ? `- ${m[2] === '[]' ? '[ ]' : m[2]}` : m[2]!;
      out.push(`${m[1]!.replace(/\t/g, '    ')}${mark} ${literal(line.slice(m[0].length))}`, '');
    } else {
      const space = /^\s*/.exec(line)![0];
      out.push(indent(space) + literal(line.slice(space.length)), '');
    }
  }
  return out.join('\n').trimEnd();
}

/** A "<" that does not start a web address is text, not a tag; inside `code` it is left alone. */
function keepAngles(line: string): string {
  return line
    .split(/(`+[^`]*`+)/)
    .map((part, i) => (i % 2 === 1 ? part : part.replace(/(^|[^\\])<(?!https?:\/\/)/g, '$1\\<')))
    .join('');
}

/** Doubles every single line break outside ``` fences, so each line becomes its own block. */
export function splitLines(text: string): string {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const out: string[] = [];
  let fenced = false;
  for (const line of lines) {
    const isFence = /^\s*(```|~~~)/.test(line);
    if (fenced || isFence) {
      out.push(line);
      if (isFence) {
        fenced = !fenced;
        if (!fenced) out.push(''); // a blank line after the closing fence
      }
      continue;
    }
    if (line.trim() === '') continue; // blank lines are already breaks; keep one
    // Markdown that spans lines stays together: a pipe table, a quote
    const group = /^\s*\|/.test(line) ? '|' : /^\s*>/.test(line) ? '>' : null;
    const prev = out.length >= 2 ? out[out.length - 2]! : null;
    const prevGroup = prev === null ? null : /^\s*\|/.test(prev) ? '|' : /^\s*>/.test(prev) ? '>' : null;
    if (group !== null && group === prevGroup && out[out.length - 1] === '') out.pop();
    out.push(keepAngles(line), '');
  }
  return out.join('\n').trimEnd();
}
