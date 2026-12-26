import { test } from 'node:test';
import assert from 'node:assert/strict';
import { needsLineSplit, splitLines } from './plainPaste.ts';

test('splitLines: every line of pasted plain text becomes its own paragraph', () => {
  assert.equal(splitLines('one\ntwo\r\nthree'), 'one\n\ntwo\n\nthree');
  assert.equal(splitLines('one\n\n\ntwo\n'), 'one\n\ntwo');
});

test('splitLines: lines inside a fenced code block stay together', () => {
  assert.equal(splitLines('before\n```\na = 1\nb = 2\n```\nafter'), 'before\n\n```\na = 1\nb = 2\n```\n\nafter');
});

test('needsLineSplit: one line is left to the default paste', () => {
  assert.equal(needsLineSplit('just one line\n'), false);
  assert.equal(needsLineSplit('a\nb'), true);
});

test('splitLines: a pipe table and a quote that span lines stay together', () => {
  assert.equal(splitLines('| a | b |\n|---|---|\n| 1 | 2 |\nafter'), '| a | b |\n|---|---|\n| 1 | 2 |\n\nafter');
  assert.equal(splitLines('> one\n> two\nplain'), '> one\n> two\n\nplain');
});
