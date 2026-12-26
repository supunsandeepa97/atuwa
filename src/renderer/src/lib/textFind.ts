// Find on the page (F05): runs in the window on the open document, no command. Matches ignore
// case and accents (é finds e), and are drawn with the CSS Custom Highlight API, so the editor's
// own DOM is never wrapped or re-classed.

/**
 * Folds text for matching: lower case, and the Latin combining accents (U+0300 to U+036F) dropped
 * after NFD. Only that range is dropped, so Sinhala and Tamil vowel signs stay (they change the word).
 * `map[i]` is the index in the original text of folded character i.
 */
export function foldWithMap(text: string): { folded: string; map: number[]; ends: number[] } {
  let folded = '';
  const map: number[] = [];
  const ends: number[] = [];
  let i = 0;
  for (const ch of text) {
    const f = ch.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
    for (let k = 0; k < f.length; k++) {
      folded += f[k];
      map.push(i);
      ends.push(i + ch.length);
    }
    i += ch.length;
  }
  return { folded, map, ends };
}

export function fold(text: string): string {
  return foldWithMap(text).folded;
}

/** Start and end offsets (in the original text) of every match of `needle`, left to right, not overlapping. */
export function findAll(text: string, needle: string): [number, number][] {
  const q = fold(needle);
  if (q === '') return [];
  const { folded, map, ends } = foldWithMap(text);
  const out: [number, number][] = [];
  let from = 0;
  for (;;) {
    const at = folded.indexOf(q, from);
    if (at < 0) break;
    out.push([map[at]!, ends[at + q.length - 1]!]);
    from = at + q.length;
  }
  return out;
}

/** One Range per match inside each element's text (matches may cross styled runs of the same line). */
export function rangesIn(elements: Element[], needle: string): Range[] {
  const ranges: Range[] = [];
  for (const el of elements) {
    const nodes: Text[] = [];
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n !== null; n = walker.nextNode()) nodes.push(n as Text);
    if (nodes.length === 0) continue;
    const starts: number[] = [];
    let text = '';
    for (const n of nodes) {
      starts.push(text.length);
      text += n.data;
    }
    const locate = (offset: number, isEnd: boolean): [Text, number] => {
      for (let k = nodes.length - 1; k >= 0; k--) {
        const s = starts[k]!;
        if (offset > s || (offset === s && !isEnd)) return [nodes[k]!, offset - s];
      }
      return [nodes[0]!, 0];
    };
    for (const [a, b] of findAll(text, needle)) {
      const r = document.createRange();
      const [sn, so] = locate(a, false);
      const [en, eo] = locate(b, true);
      r.setStart(sn, so);
      r.setEnd(en, eo);
      ranges.push(r);
    }
  }
  return ranges;
}

type HighlightRegistry = { set(name: string, h: unknown): void; delete(name: string): void };
declare const Highlight: { new (...ranges: Range[]): unknown } | undefined;

function registry(): HighlightRegistry | null {
  const css = CSS as unknown as { highlights?: HighlightRegistry };
  return css.highlights ?? null;
}

/** Draws ranges under a highlight name (styled with ::highlight(name) in styles.css). */
export function paint(name: string, ranges: Range[]): void {
  const reg = registry();
  if (!reg || typeof Highlight === 'undefined') return;
  if (ranges.length === 0) reg.delete(name);
  else reg.set(name, new Highlight(...ranges));
}
