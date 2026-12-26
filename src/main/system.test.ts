import assert from 'node:assert/strict';
import { test } from 'node:test';
import { noSafeHint, quarantineMark, sealsSafely, systemName } from './system.ts';

test('each system is called by its own name', () => {
  assert.deepEqual((['win32', 'darwin', 'linux'] as const).map((p) => systemName(p)), ['Windows', 'macOS', 'Linux']);
  assert.equal(noSafeHint('win32'), '');
  assert.match(noSafeHint('linux'), /GNOME Keyring/);
});

test('Linux without a password store does not count as safe', () => {
  assert.equal(sealsSafely(true, 'basic_text', 'linux'), false);
  assert.equal(sealsSafely(true, 'unknown', 'linux'), false);
  assert.equal(sealsSafely(true, 'gnome_libsecret', 'linux'), true);
  assert.equal(sealsSafely(false, 'gnome_libsecret', 'linux'), false);
  assert.equal(sealsSafely(true, '', 'win32'), true);
  assert.equal(sealsSafely(false, '', 'darwin'), false);
});

test('the quarantine mark holds the time in hex', () => {
  assert.equal(quarantineMark(new Date(0x65000000 * 1000)), '0081;65000000;Atuwa;');
});
