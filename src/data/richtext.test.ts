import { test } from 'node:test';
import assert from 'node:assert/strict';
import { plainText, pageRefs, isValidContent } from './richtext.ts';
import type { BlockContent, InlineNode } from './types.ts';

const P1 = '01930000-0000-7000-8000-000000000001';
const P2 = '01930000-0000-7000-8000-000000000002';

const t = (text: string): InlineNode => ({ type: 'text', text });

test('plainText: text, links, mentions, dates, equations', () => {
  const content: BlockContent = [
    t('Hello '),
    { type: 'text', text: 'bold', styles: { bold: true } },
    t(' '),
    { type: 'link', href: 'https://example.com', content: [t('site'), { type: 'link', href: 'x', content: [t('!')] }] },
    { type: 'mention', pageId: P1 },
    { type: 'date', date: '2026-11-29' },
    { type: 'equation', expression: 'x^2' },
  ];
  assert.equal(plainText(content), 'Hello bold site!2026-11-29x^2');
  assert.equal(plainText([]), '');
});

test('plainText: a mention gives nothing', () => {
  assert.equal(plainText([{ type: 'mention', pageId: P1 }]), '');
});

test('plainText: a table joins cells with a space and rows with a newline', () => {
  const table: BlockContent = {
    type: 'table',
    rows: [
      [[t('a')], [t('b'), t('c')]],
      [[t('d')], []],
    ],
  };
  assert.equal(plainText(table), 'a bc\nd ');
});

test('pageRefs: mentions, page links, nested and table cells, de-duplicated', () => {
  const content: BlockContent = [
    { type: 'mention', pageId: P1 },
    { type: 'mention', pageId: P1 },
    { type: 'link', href: `notesapp://page/${P2}`, content: [{ type: 'link', href: `notesapp://page/${P1}`, content: [t('x')] }] },
    { type: 'link', href: `notesapp://page/${P2}`, content: [t('again')] },
    { type: 'link', href: 'https://example.com', content: [t('no')] },
    { type: 'link', href: `notesapp://page/${P2}/extra`, content: [t('no')] },
    { type: 'link', href: 'notesapp://page/not-an-id', content: [t('no')] },
    { type: 'link', href: ` notesapp://page/${P1}`, content: [t('no')] },
  ];
  assert.deepEqual(pageRefs(content), [
    { pageId: P1, kind: 'mention' },
    { pageId: P2, kind: 'text_link' },
    { pageId: P1, kind: 'text_link' },
  ]);

  const table: BlockContent = {
    type: 'table',
    rows: [[[{ type: 'mention', pageId: P2 }], [{ type: 'link', href: `notesapp://page/${P1}`, content: [t('l')] }]]],
  };
  assert.deepEqual(pageRefs(table), [
    { pageId: P2, kind: 'mention' },
    { pageId: P1, kind: 'text_link' },
  ]);
  assert.deepEqual(pageRefs([t('nothing')]), []);
});

test('isValidContent: accepts every node kind and tables', () => {
  assert.equal(isValidContent([]), true);
  assert.equal(
    isValidContent([
      t('a'),
      { type: 'text', text: 'b', styles: { bold: true, color: 'red' } },
      { type: 'link', href: 'h', content: [t('x')] },
      { type: 'mention', pageId: P1 },
      { type: 'date', date: '2026-01-01' },
      { type: 'date', date: '2026-01-01', remind: null },
      { type: 'date', date: '2026-01-01', remind: '2025-12-31' },
      { type: 'equation', expression: 'e' },
    ]),
    true,
  );
  assert.equal(isValidContent({ type: 'table', rows: [] }), true);
  assert.equal(isValidContent({ type: 'table', rows: [[[t('a')], []]] }), true);
});

test('isValidContent: refuses wrong shapes', () => {
  const bad: unknown[] = [
    null,
    undefined,
    'text',
    42,
    {},
    { type: 'paragraph' },
    [null],
    ['x'],
    [{ type: 'unknown' }],
    [{ type: 'text' }],
    [{ type: 'text', text: 5 }],
    [{ type: 'text', text: 'a', styles: 'bold' }],
    [{ type: 'text', text: 'a', styles: { bold: 1 } }],
    [{ type: 'text', text: 'a', styles: [] }],
    [{ type: 'link', href: 'h' }],
    [{ type: 'link', href: 5, content: [] }],
    [{ type: 'link', href: 'h', content: [{ type: 'text' }] }],
    [{ type: 'mention' }],
    [{ type: 'mention', pageId: 5 }],
    [{ type: 'date' }],
    [{ type: 'date', date: '2026-01-01', remind: 5 }],
    [{ type: 'equation' }],
    { type: 'table' },
    { type: 'table', rows: 'x' },
    { type: 'table', rows: [{}] },
    { type: 'table', rows: [[{}]] },
    { type: 'table', rows: [[[{ type: 'text' }]]] },
  ];
  for (const b of bad) assert.equal(isValidContent(b), false, JSON.stringify(b));
});
