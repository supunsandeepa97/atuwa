// Comma-separated tables, as spreadsheets and Notion write and read them (RFC 4180). Pure.

function cell(text: string): string {
  return /[",\r\n]|^\s|\s$/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** With a byte order mark, or Excel shows every script but the Latin one as rubbish. */
export function writeCsv(rows: string[][]): string {
  return `\uFEFF${rows.map((r) => r.map(cell).join(',')).join('\r\n')}\r\n`;
}

/** Every row gets as many cells as the widest one. Lines with nothing at all are left out. */
export function readCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let value = '';
  let quoted = false;
  let started = false; // the cell began with a quote
  const endCell = (): void => {
    row.push(value);
    value = '';
    started = false;
  };
  const endRow = (): void => {
    endCell();
    if (row.length > 1 || row[0] !== '') rows.push(row);
    row = [];
  };
  for (let i = text.charCodeAt(0) === 0xfeff ? 1 : 0; i < text.length; i += 1) {
    const ch = text[i]!;
    if (quoted) {
      if (ch !== '"') value += ch;
      else if (text[i + 1] === '"') {
        value += '"';
        i += 1;
      } else quoted = false;
    } else if (ch === '"' && value === '' && !started) {
      quoted = true;
      started = true;
    } else if (ch === ',') endCell();
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i += 1;
      endRow();
    } else value += ch;
  }
  if (value !== '' || started || row.length > 0) endRow();
  // a title line above the table, or a line with more cells than the header: nothing is cut off
  let width = rows[0]?.length ?? 0;
  for (const r of rows) width = Math.max(width, r.findLastIndex((v) => v.trim() !== '') + 1);
  return rows.map((r) => (r.length === width ? r : Array.from({ length: width }, (_, i) => r[i] ?? '')));
}
