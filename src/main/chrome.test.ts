import { test } from 'node:test';
import assert from 'node:assert/strict';
import { over, parseColour, titleBarColours } from './chrome.ts';

const tokens = { color: { surface: '#f5f6f8', text: '#1b1f26', dark: { surface: '#1c1f25', text: '#e8ebf0' } }, scrim: { light: 'rgba(15,20,30,.35)', dark: 'rgba(0,0,0,.55)' } };

test('colours are read from hex and rgba forms', () => {
  assert.deepEqual(parseColour('#fff'), [255, 255, 255, 1]);
  assert.deepEqual(parseColour('#F5F6F8'), [245, 246, 248, 1]);
  assert.deepEqual(parseColour('rgba(15,20,30,.35)'), [15, 20, 30, 0.35]);
  assert.deepEqual(parseColour('rgb(1, 2, 3)'), [1, 2, 3, 1]);
  assert.deepEqual(parseColour('nonsense'), [0, 0, 0, 1]);
});

test('a see-through colour over an opaque one gives the colour the eye sees', () => {
  assert.equal(over('#ffffff', 'rgba(0,0,0,.5)'), '#808080');
  assert.equal(over('#f5f6f8', 'rgba(15,20,30,.35)'), '#a5a7ac');
  assert.equal(over('#123456', 'rgba(0,0,0,0)'), '#123456');
  assert.equal(over('#123456', '#abcdef'), '#abcdef');
});

test('the caption strip is plain normally and takes the scrim while a dialog is open, in both themes', () => {
  assert.deepEqual(titleBarColours(tokens, false, false), { color: '#f5f6f8', symbolColor: '#1b1f26' });
  assert.deepEqual(titleBarColours(tokens, false, true), { color: '#a5a7ac', symbolColor: '#171b23' });
  assert.deepEqual(titleBarColours(tokens, true, false), { color: '#1c1f25', symbolColor: '#e8ebf0' });
  assert.deepEqual(titleBarColours(tokens, true, true), { color: '#0d0e11', symbolColor: '#686a6c' });
  // dimmed symbols stay readable on the dimmed strip (at least 3:1 for these large glyphs)
  const lum = (hex: string): number => {
    const [r, g, b] = parseColour(hex).slice(0, 3).map((v) => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; });
    return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
  };
  for (const dark of [false, true]) {
    const c = titleBarColours(tokens, dark, true);
    const [hi, lo] = [lum(c.color), lum(c.symbolColor)].sort((a, b) => b - a);
    assert.ok((hi! + 0.05) / (lo! + 0.05) >= 3, `contrast in ${dark ? 'dark' : 'light'}`);
  }
});
