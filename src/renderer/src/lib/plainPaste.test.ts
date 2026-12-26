import { test } from 'node:test';
import assert from 'node:assert/strict';
import { markdownToHTML } from '@blocknote/core';
import { isBareAddress, listAsMarkdown, pasteKind, splitLines } from './plainPaste.ts';

/** The words a reader would see. */
const seen = (md: string): string =>
  markdownToHTML(md)
    .replace(/<\/(p|li|h\d)>/g, '\n')
    .replace(/<[a-z/][^>]*>/g, '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/\n+/g, '\n')
    .trim();

test('ordinary text is plain, whatever stars and brackets it holds', () => {
  for (const s of ['one\ntwo', 'x*y*z', 'C:\\Users\\*new*\\dir\nz', 'Hello <name>\nsecond', 'a_b_c 2 * 3 * 4', '2**3**4', 'Total:\n    12', '#tag', 'a - b', '5.5 litres']) assert.equal(pasteKind(s), 'plain', s);
});

test('lists and Markdown are told apart', () => {
  for (const s of ['- a\n- b', 'Buy:\n* milk', '1. one\n2) two', '[ ] do it', '- [x] done']) assert.equal(pasteKind(s), 'list', s);
  for (const s of ['# Title\ntext', 'a **bold** word', '```\ncode\n```', '| a | b |\n|---|---|\n| 1 | 2 |', '> said', 'see [this](https://example.com)']) assert.equal(pasteKind(s), 'markdown', s);
});

test('a pasted list keeps every character of its text', () => {
  const lines = ['x*y*z and a_b_c', 'Hello <name> & "co"', 'C:\\Users\\*new*\\dir', '`tick` [link](x) ~no~ #1 | $5 = 5!', "it's 1. fine - ok", '<!-- note --> &amp; &lt;'];
  assert.equal(seen(listAsMarkdown(lines.map((l) => `- ${l}`).join('\n'))), lines.join('\n'));
  assert.equal(seen(listAsMarkdown(['1. first', ...lines].join('\n'))), ['first', ...lines].join('\n'));
  assert.ok(!markdownToHTML(listAsMarkdown('- a\n    indented')).includes('<pre'), 'no code block');
});

test('Markdown keeps a word in angle brackets', () => {
  assert.equal(seen(splitLines('**Dear** <name>,\nuse Vec<String> or `<b>`')), 'Dear <name>,\nuse Vec<String> or <b>');
});

test('splitLines: every line becomes its own paragraph; fences, tables and quotes stay together', () => {
  assert.equal(splitLines('one\ntwo\r\nthree'), 'one\n\ntwo\n\nthree');
  assert.equal(splitLines('one\n\n\ntwo\n'), 'one\n\ntwo');
  assert.equal(splitLines('before\n```\na = 1\nb = 2\n```\nafter'), 'before\n\n```\na = 1\nb = 2\n```\n\nafter');
  assert.equal(splitLines('| a | b |\n|---|---|\n| 1 | 2 |\nafter'), '| a | b |\n|---|---|\n| 1 | 2 |\n\nafter');
  assert.equal(splitLines('> one\n> two\nplain'), '> one\n> two\n\nplain');
});

test('one web address is left to the editor', () => {
  assert.equal(isBareAddress('https://example.com/a?b=1\n'), true);
  assert.equal(isBareAddress('see https://example.com'), false);
});
