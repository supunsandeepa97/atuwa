// Colours for the strip Windows draws over the top right of the window (minimise, maximise, close).
// Windows paints that strip itself, above the page, so the page's own dimming (the scrim behind a
// dialog) never reaches it: while a dialog is open the strip must be given the dimmed colour by hand,
// or it shows as a bright box on a dimmed window. Pure: no Electron import, unit tested.

type Rgba = [number, number, number, number];

/** Reads "#rgb", "#rrggbb", "rgb(...)" or "rgba(...)". Anything else is opaque black. */
export function parseColour(value: string): Rgba {
  const v = value.trim().toLowerCase();
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/.exec(v);
  if (hex) {
    const h = hex[1]!.length === 3 ? [...hex[1]!].map((c) => c + c).join('') : hex[1]!;
    return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16), 1];
  }
  const fn = /^rgba?\(([^)]+)\)$/.exec(v);
  if (fn) {
    const p = fn[1]!.split(/[\s,/]+/).filter((x) => x !== '').map(Number);
    if (p.length >= 3 && p.slice(0, 3).every((n) => Number.isFinite(n))) {
      const a = p.length >= 4 && Number.isFinite(p[3]!) ? Math.min(1, Math.max(0, p[3]!)) : 1;
      return [p[0]!, p[1]!, p[2]!, a];
    }
  }
  return [0, 0, 0, 1];
}

/** The opaque colour seen when `top` (which may be see-through) lies over the opaque `base`. */
export function over(base: string, top: string): string {
  const [br, bg, bb] = parseColour(base);
  const [tr, tg, tb, a] = parseColour(top);
  const mix = (b: number, t: number): string => Math.round(b * (1 - a) + t * a).toString(16).padStart(2, '0');
  return `#${mix(br, tr)}${mix(bg, tg)}${mix(bb, tb)}`;
}

export interface ChromeTokens {
  color: { surface: string; text: string; dark: { surface: string; text: string } };
  scrim: { light: string; dark: string };
}

/** The strip's fill and symbol colours for a theme, plain or under the dialog scrim. */
export function titleBarColours(tokens: ChromeTokens, dark: boolean, dimmed: boolean): { color: string; symbolColor: string } {
  const c = dark ? tokens.color.dark : tokens.color;
  if (!dimmed) return { color: c.surface, symbolColor: c.text };
  const scrim = dark ? tokens.scrim.dark : tokens.scrim.light;
  return { color: over(c.surface, scrim), symbolColor: over(c.text, scrim) };
}
