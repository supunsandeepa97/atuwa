// The way from the last public version to this one, on a real notes file.
//   node try-upgrade.mjs write <notes.db>   after the old version ran once: puts a note in its file
//   node try-upgrade.mjs check <notes.db>   after the new version ran on it: the note and the safety copy are there
import { readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const [mode, file] = process.argv.slice(2);
const NEW_VERSION = 4;
const versions = (db) => db.prepare('select max(version) as v from schema_migrations').get().v;
const need = (ok, what) => {
  if (!ok) throw new Error(what);
};
const db = new DatabaseSync(file);
if (mode === 'write') {
  need(versions(db) < NEW_VERSION, `the old version already has schema ${versions(db)}`);
  const now = new Date().toISOString();
  db.prepare("insert into pages (id, title, position, created_at, updated_at) values ('0190-upgrade', 'Written in the old version', 'zz', ?, ?)").run(now, now);
} else {
  const title = (d) => d.prepare("select title from pages where id = '0190-upgrade'").get()?.title;
  need(versions(db) === NEW_VERSION, `the notes are at schema ${versions(db)}`);
  need(title(db) === 'Written in the old version', 'the note is gone');
  need(db.prepare('pragma integrity_check').get().integrity_check === 'ok', 'the file is damaged');
  const backups = join(dirname(file), 'backups');
  const copy = readdirSync(backups).find((n) => n.startsWith('notes-before-migration-004-'));
  need(copy, 'no safety copy was made');
  const old = new DatabaseSync(join(backups, copy), { readOnly: true });
  need(title(old) === 'Written in the old version', 'the safety copy does not hold the note');
  old.close();
}
db.close();
console.log(`${mode}: fine`);
