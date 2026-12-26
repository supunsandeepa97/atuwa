import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { looksSynced, resolveDataDir } from './dataDir.ts';

/** An absolute path starts with a drive on Windows and with a slash elsewhere. */
const DISK = process.platform === 'win32' ? 'C:' : '';

const roaming = `${DISK}/Users/someone/AppData/Roaming`;
const at = (...parts: string[]): string => join(roaming, ...parts);

test('the installed app uses Roaming/Atuwa and ignores any override', () => {
  assert.equal(resolveDataDir({ roaming, packaged: true }), at('Atuwa'));
  assert.equal(resolveDataDir({ roaming, packaged: true, override: `${DISK}/Temp/elsewhere` }), at('Atuwa'));
});

test('notes from before the app had its name stay where they are', () => {
  assert.equal(resolveDataDir({ roaming, packaged: true, legacyInUse: true }), at('NotesApp'));
  // a dev run never follows them
  assert.equal(resolveDataDir({ roaming, packaged: false, legacyInUse: true }), at('NotesApp-dev'));
});

test('the installed app takes NOTESAPP_TEST_DATA_DIR only, never the real folder or a synced one', () => {
  assert.equal(resolveDataDir({ roaming, packaged: true, testOverride: `${DISK}/Temp/notesapp-try` }), join(`${DISK}/Temp/notesapp-try`));
  assert.equal(resolveDataDir({ roaming, packaged: true, testOverride: '  ' }), at('Atuwa'));
  assert.throws(() => resolveDataDir({ roaming, packaged: true, testOverride: at('NotesApp') }), /real notes folder/);
  assert.throws(() => resolveDataDir({ roaming, packaged: true, testOverride: 'G:/My Drive/try' }), /synced folder/);
  // the dev variable alone still does nothing in the installed app
  assert.equal(resolveDataDir({ roaming, packaged: true, override: `${DISK}/Temp/x`, testOverride: undefined }), at('Atuwa'));
});

test('a dev run uses Roaming/NotesApp-dev, or the override', () => {
  assert.equal(resolveDataDir({ roaming, packaged: false }), at('NotesApp-dev'));
  assert.equal(resolveDataDir({ roaming, packaged: false, override: '' }), at('NotesApp-dev'));
  assert.equal(resolveDataDir({ roaming, packaged: false, override: `${DISK}/Temp/notesapp-e2e-1` }), join(`${DISK}/Temp/notesapp-e2e-1`));
});

test('a dev or test run can never be pointed at the real data folder', () => {
  assert.throws(() => resolveDataDir({ roaming, packaged: false, override: at('NotesApp') }), /real notes folder/);
  assert.throws(() => resolveDataDir({ roaming, packaged: false, override: at('notesapp') }), /real notes folder/);
  assert.throws(() => resolveDataDir({ roaming, packaged: false, override: at('NotesApp', 'inner') }), /real notes folder/);
  assert.throws(() => resolveDataDir({ roaming, packaged: false, override: at('atuwa', 'inner') }), /real notes folder/);
  // a different folder that merely starts with the same letters is fine
  assert.equal(resolveDataDir({ roaming, packaged: false, override: at('NotesApp-other') }), at('NotesApp-other'));
});

test('a synced folder is refused', () => {
  for (const dir of ['G:/My Drive/notes', `${DISK}/Users/someone/OneDrive/notes`, `${DISK}/Users/someone/OneDrive - Company/notes`, 'D:/Dropbox/notes', `${DISK}/Users/someone/Google Drive/notes`]) {
    assert.equal(looksSynced(dir), true, dir);
    assert.throws(() => resolveDataDir({ roaming, packaged: false, override: dir }), /synced folder/);
  }
  assert.equal(looksSynced(`${DISK}/Users/someone/AppData/Roaming/NotesApp-dev`), false);
  assert.equal(looksSynced(`${DISK}/Users/someone/AppData/Local/Temp/notesapp-e2e-abc`), false);
});
