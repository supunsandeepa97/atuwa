// A folder the person picks (a USB stick, a network drive, or a folder that OneDrive, Dropbox or
// Google Drive for desktop keeps in sync) in place of Google's servers. It answers the same calls as
// the Drive client (drive.ts), so the encryption, pruning and restore in sync.ts are shared.
//
//   <picked>\Atuwa backup\atuwa-key-<key id>                     the passphrase check
//                        \files\atuwa-file-<hmac>.enc            attached files, each once
//                        \copies\<device>\atuwa-notes-<stamp>…   database copies, by PC
//
// What Drive keeps as properties is in the names, so no second file can go missing. A file is written
// under a temporary name and renamed when whole: a stick pulled out half way leaves no broken copy.
import { systemName } from '../system.ts';
import { randomUUID } from 'node:crypto';
import { copyFile, mkdir, open, readdir, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { DriveError } from './drive.ts';
import type { DriveClient, DriveFile } from './drive.ts';

export const FOLDER_NAME = 'Atuwa backup';
const README = 'READ ME.txt';
const README_TEXT = [
  'Atuwa keeps encrypted copies of your notes here.',
  '',
  'To get them back: in Atuwa, open Settings, Backups, "Backup folder", choose the folder that holds this one, type your backup passphrase, then choose a copy to restore.',
  '',
  'Please do not rename or move single files in here.',
  '',
].join('\r\n');

const KEY_FILE = /^atuwa-key-([0-9a-f]{8,64})$/;
const FILE_FILE = /^atuwa-file-[0-9a-f]{64}\.enc$/;
// strict on purpose: a sync tool's "(1)" or "conflicted copy" twin is not a copy of ours
const DB_FILE = /^atuwa-notes-(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})(?:-\d+)?\.db\.gz\.enc$/;
const DEVICE = /^[0-9a-f-]{8,64}$/;
const PART = '.part';
const DAY = 24 * 60 * 60_000;

const GONE = 'The backup folder cannot be reached. If it is on a USB stick or a network drive, connect it. The app will try again later.';

/** A disk problem in plain words. */
function failure(err: unknown): DriveError {
  if (err instanceof DriveError) return err;
  const code = (err as NodeJS.ErrnoException | null)?.code ?? '';
  if (code === 'ENOSPC' || code === 'EDQUOT') return new DriveError('http', 'The backup folder is full. Make some room there.');
  if (code === 'EACCES' || code === 'EPERM' || code === 'EROFS') return new DriveError('http', `${systemName()} does not let Atuwa write in the backup folder.`);
  if (code === 'EBUSY') return new DriveError('http', 'Another program is using the backup folder.');
  return new DriveError('offline', GONE);
}

async function isFolder(path: string): Promise<boolean> {
  return stat(path).then((s) => s.isDirectory(), () => false);
}

/** Checks a picked folder, makes "Atuwa backup" in it and proves it can be written. Answers its path. */
export async function prepareFolder(picked: string, dataDir: string): Promise<string> {
  if (!(await isFolder(picked))) throw new DriveError('http', 'That folder cannot be opened.');
  const real = (await realpath(picked).catch(() => resolve(picked))).toLowerCase();
  const own = (await realpath(dataDir).catch(() => resolve(dataDir))).toLowerCase();
  if (real === own || real.startsWith(own + sep)) throw new DriveError('http', 'That is where Atuwa keeps your notes. Choose a folder somewhere else.');
  // the backup folder itself was picked, not the one around it
  const root = basename(picked).toLowerCase() === FOLDER_NAME.toLowerCase() ? picked : join(picked, FOLDER_NAME);
  try {
    await mkdir(join(root, 'files'), { recursive: true });
    await mkdir(join(root, 'copies'), { recursive: true });
    const probe = join(root, `${randomUUID()}${PART}`);
    await writeFile(probe, 'test');
    await rm(probe, { force: true });
    await writeFile(join(root, README), README_TEXT);
  } catch (err) {
    throw failure(err);
  }
  return root;
}

export function createFolderClient(root: string, signal: AbortSignal): DriveClient {
  const check = async (): Promise<void> => {
    if (signal.aborted) throw new DriveError('aborted', 'Stopped.');
    // never made again here: with the stick out, the same path could be another disk
    if (!(await isFolder(root))) throw new DriveError('offline', GONE);
  };
  const full = (id: string): string => join(root, ...id.split('/'));

  async function read(dir: string, names: RegExp, props: (m: RegExpExecArray) => { name: string; createdTime?: string; appProperties: Record<string, string> }): Promise<DriveFile[]> {
    const at = dir === '' ? root : full(dir);
    const entries = await readdir(at, { withFileTypes: true }).catch((err: NodeJS.ErrnoException) => {
      if (err.code === 'ENOENT') return []; // a sync tool may not have brought it here yet
      throw err;
    });
    const out: DriveFile[] = [];
    for (const e of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
      if (!e.isFile()) continue;
      const path = join(at, e.name);
      if (e.name.endsWith(PART)) {
        // left by a run that was cut off; a fresh one may be another PC's, still being written
        const age = await stat(path).then((s) => Date.now() - s.mtimeMs, () => 0);
        if (age > DAY) await rm(path, { force: true }).catch(() => undefined);
        continue;
      }
      const m = names.exec(e.name);
      if (!m) continue;
      const s = await stat(path).catch(() => null);
      if (s === null || s.size === 0) continue;
      const p = props(m);
      out.push({ id: dir === '' ? e.name : `${dir}/${e.name}`, name: p.name, size: s.size, createdTime: p.createdTime ?? s.mtime.toISOString(), appProperties: p.appProperties });
    }
    return out;
  }

  async function list(): Promise<DriveFile[]> {
    await check();
    try {
      const out = await read('', KEY_FILE, (m) => ({ name: 'atuwa-key', appProperties: { atuwa: 'key', keyId: m[1]! } }));
      out.push(...(await read('files', FILE_FILE, (m) => ({ name: m[0], appProperties: { atuwa: 'file' } }))));
      const devices = await readdir(join(root, 'copies'), { withFileTypes: true }).catch(() => []);
      for (const d of devices) {
        if (!d.isDirectory() || !DEVICE.test(d.name)) continue;
        out.push(
          ...(await read(`copies/${d.name}`, DB_FILE, (m) => {
            const createdAt = `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}.000Z`;
            return { name: m[0], createdTime: createdAt, appProperties: { atuwa: 'db', device: d.name, createdAt } };
          })),
        );
      }
      return out;
    } catch (err) {
      throw failure(err);
    }
  }

  async function upload(path: string, meta: { name: string; appProperties: Record<string, string> }): Promise<DriveFile> {
    await check();
    const p = meta.appProperties;
    const id = p.atuwa === 'key' ? `atuwa-key-${p.keyId}` : p.atuwa === 'file' ? `files/${meta.name}` : `copies/${p.device}/${meta.name}`;
    const target = full(id);
    const part = `${target}.${randomUUID().slice(0, 8)}${PART}`;
    try {
      await mkdir(dirname(target), { recursive: true });
      await copyFile(path, part);
      // on the disk, not only in Windows' memory, before it gets its real name
      const h = await open(part, 'r+');
      try {
        // some network and cloud drives cannot do this; a full or failing disk is a real problem
        await h.sync().catch((err: NodeJS.ErrnoException) => {
          if (['ENOSPC', 'EDQUOT', 'EIO'].includes(err.code ?? '')) throw err;
        });
      } finally {
        await h.close();
      }
      const size = (await stat(part)).size;
      if (size !== (await stat(path)).size) throw new DriveError('http', 'The copy in the backup folder is not whole.');
      if (signal.aborted) throw new DriveError('aborted', 'Stopped.');
      await rename(part, target);
      return { id, name: meta.name, size, createdTime: p.createdAt ?? new Date().toISOString(), appProperties: p };
    } catch (err) {
      await rm(part, { force: true }).catch(() => undefined);
      throw failure(err);
    }
  }

  async function download(id: string, dest: string): Promise<void> {
    await check();
    try {
      await copyFile(full(id), dest);
    } catch (err) {
      throw failure(err);
    }
  }

  async function remove(id: string): Promise<void> {
    await check();
    try {
      await rm(full(id), { force: true });
    } catch (err) {
      throw failure(err);
    }
  }

  return { about: () => Promise.resolve({ email: null }), list, upload, download, remove };
}
