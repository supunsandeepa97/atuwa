import { test } from 'node:test';
import assert from 'node:assert/strict';
import { holdKey } from './earlyKeys.ts';
import type { KeyLike } from './earlyKeys.ts';

const k = (key: string, more: Partial<KeyLike> = {}): KeyLike => ({ key, ctrlKey: false, altKey: false, metaKey: false, isComposing: false, ...more });

test('letters, spaces and a later Enter are held in order', () => {
  let held: string[] = [];
  for (const key of [' ', 'a', 'Enter', 'b']) held = holdKey(held, k(key)) ?? held;
  assert.deepEqual(held, [' ', 'a', 'Enter', 'b']);
});

test('Backspace takes back a held key; Enter and Backspace alone are not held', () => {
  assert.deepEqual(holdKey(['a', 'b'], k('Backspace')), ['a']);
  assert.equal(holdKey([], k('Backspace')), null);
  assert.equal(holdKey([], k('Enter')), null);
});

test('shortcuts, arrows and keys of an input method are left alone', () => {
  assert.equal(holdKey(['a'], k('p', { ctrlKey: true })), null);
  assert.equal(holdKey(['a'], k('ArrowLeft', { altKey: true })), null);
  assert.equal(holdKey(['a'], k('ArrowDown')), null);
  assert.equal(holdKey([], k('ක', { isComposing: true })), null);
});
