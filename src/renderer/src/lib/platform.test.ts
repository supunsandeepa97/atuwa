import assert from 'node:assert/strict';
import { test } from 'node:test';
import { keys, mainKey, systemOf } from './platform.ts';

test('the system is read from the browser name', () => {
  assert.equal(systemOf('Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/150'), 'windows');
  assert.equal(systemOf('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/150'), 'mac');
  assert.equal(systemOf('Mozilla/5.0 (X11; Linux x86_64) Chrome/150'), 'linux');
});

test('shortcuts are written the way the system writes them', () => {
  assert.equal(keys('Ctrl+Shift+N', false), 'Ctrl+Shift+N');
  assert.equal(keys('Ctrl+Shift+N', true), '⇧⌘N');
  assert.equal(keys('Ctrl+\\', true), '⌘\\');
  assert.equal(keys('Ctrl+click', true), '⌘click');
  assert.equal(keys('Alt+Left', true), '⌘[');
  assert.equal(keys('Alt+Left', false), 'Alt+Left');
});

test('the main key is Command on a Mac and Ctrl elsewhere', () => {
  assert.equal(mainKey({ ctrlKey: true, metaKey: false }, false), true);
  assert.equal(mainKey({ ctrlKey: false, metaKey: true }, false), false);
  assert.equal(mainKey({ ctrlKey: false, metaKey: true }, true), true);
  assert.equal(mainKey({ ctrlKey: true, metaKey: false }, true), false);
});
