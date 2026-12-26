// Plain text pasted into a page (bug hunt, 30 Nov 2026).
//
// BlockNote reads pasted plain text as Markdown, where lines without a blank line between them
// are one paragraph: a 400-line document became ONE block with 400 line breaks. A person expects
// one block per line. Each single line break outside a fenced code block becomes a paragraph
// break, so the Markdown reading still turns "# ", "- " and "1. " lines into headings and lists.
// Lines of a pipe table or a "> " quote are kept together.

/** True when the pasted text has line breaks that the Markdown reading would fold into one block. */
export function needsLineSplit(text: string): boolean {
  return /\r?\n/.test(text.trim());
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
    out.push(line, '');
  }
  return out.join('\n').trimEnd();
}
