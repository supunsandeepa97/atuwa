// Decides where notes.db lives. Pure (no Electron import) so it can be unit tested.
//
//   packaged app      -> <Roaming>\Atuwa             (the real data; nothing else may use it)
//                        or <Roaming>\NotesApp when notes from before the app got its name are there
//                        (or, only to try a new build safely, the throwaway folder named in
//                        NOTESAPP_TEST_DATA_DIR: never a real folder, never a synced one)
//   dev and tests     -> <Roaming>\NotesApp-dev, or the folder in NOTESAPP_DATA_DIR
//
// A dev or test run can never be pointed at a real folder, and no run may use a synced
// folder: sync tools copy a live SQLite file mid-write and corrupt it.
import { join, resolve, sep } from 'node:path';

export const REAL_FOLDER = 'Atuwa';
/** The folder used before the app had its name. Kept in place when it holds notes; never moved. */
export const LEGACY_FOLDER = 'NotesApp';
export const DEV_FOLDER = 'NotesApp-dev';

const SYNCED = [/onedrive/i, /google ?drive/i, /my drive/i, /dropbox/i, /icloud/i];

export function looksSynced(dir: string): boolean {
  const parts = resolve(dir).split(sep);
  return parts.some((part) => SYNCED.some((re) => re.test(part)));
}

/** True when `dir` is `parent` or anything inside it. */
function within(dir: string, parent: string): boolean {
  const d = resolve(dir).toLowerCase();
  const p = resolve(parent).toLowerCase();
  return d === p || d.startsWith(p + sep);
}

export function resolveDataDir(opts: {
  roaming: string;
  packaged: boolean;
  /** <Roaming>\NotesApp\notes.db exists. */
  legacyInUse?: boolean;
  override?: string | undefined;
  testOverride?: string | undefined;
}): string {
  const real = [REAL_FOLDER, LEGACY_FOLDER].map((name) => join(opts.roaming, name));
  if (opts.packaged) {
    // NOTESAPP_DATA_DIR (the dev and test variable) is ignored on purpose in the installed app.
    // A separate, explicit variable lets a new build be started once on a throwaway folder.
    if (!opts.testOverride || opts.testOverride.trim() === '') return opts.legacyInUse ? real[1]! : real[0]!;
  }
  const chosen = opts.packaged ? opts.testOverride : opts.override;
  const dir = chosen && chosen.trim() !== '' ? resolve(chosen) : join(opts.roaming, DEV_FOLDER);
  if (real.some((r) => within(dir, r))) {
    throw new Error('A development or test run may not use the real notes folder.');
  }
  if (looksSynced(dir)) {
    throw new Error(`The data folder must not be inside a synced folder: ${dir}`);
  }
  return dir;
}
