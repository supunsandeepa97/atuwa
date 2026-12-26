import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { openDatabase } from '../data/db.ts';
import { NOTES_MISSING, startProblem } from './startProblem.ts';

test('a damaged notes file gives words that say where the backups are', () => {
  const dir = mkdtempSync(join(tmpdir(), 'atuwa-start-'));
  writeFileSync(join(dir, 'notes.db'), 'this is not a database, only some text that is long enough to be read as a header');
  let err: unknown;
  try {
    openDatabase(join(dir, 'notes.db')).close();
  } catch (e) {
    err = e;
  }
  assert.ok(err, 'opening it fails');
  const p = startProblem(err, dir);
  assert.match(p.message, /damaged/);
  assert.match(p.detail, /newest backup/);
  assert.equal(p.recover, true);
  assert.equal(startProblem(Object.assign(new Error('x'), { code: NOTES_MISSING }), dir).startEmpty, true);
  assert.ok(p.detail.includes(dir));
});

test('newer version, locked, read-only, full disk and anything else each say what to do', () => {
  const say = (e: unknown): string => startProblem(e, 'D:/notes').message;
  assert.match(say(new Error('This notes file was written by a newer version of the app (schema 9).')), /newer version/);
  assert.match(say(new Error('database is locked')), /Another program/);
  assert.match(say(new Error('attempt to write a readonly database')), /cannot write/);
  assert.match(say(new Error('unable to open database file')), /cannot write/);
  assert.match(say(Object.assign(new Error('no'), { code: 'EPERM' })), /cannot write/);
  assert.match(say(new Error('database or disk is full')), /disk is full/);
  assert.match(startProblem(new Error('odd thing'), 'D:/notes').detail, /odd thing/);
});

test('a read-only or busy notes file never offers to put a backup in its place', () => {
  for (const text of ['attempt to write a readonly database', 'database is locked', 'unable to open database file']) {
    const p = startProblem(new Error(text), 'D:\\notes');
    assert.equal(p.recover, undefined, text);
    assert.ok(!/damaged/.test(p.message), text);
  }
});
