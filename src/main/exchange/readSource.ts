// Reads what the person picked for an import: a folder, a zip (also a Notion zip with zips in it),
// or one file. A zip is read in place and never unpacked to disk, so nothing in it can land outside.
import { isUtf8 } from 'node:buffer';
import { readdir, readFile, stat } from 'node:fs/promises';
import { basename, extname, join } from 'node:path';
import { buffer } from 'node:stream/consumers';
import yauzl from 'yauzl';
import type { Entry, ZipFile } from 'yauzl';
import { DataError } from '../../data/errors.ts';
import { isNoise, isText } from '../../data/importTree.ts';

export const MAX_ENTRIES = 50_000;
/** One Markdown or CSV file; more is not a note. */
export const MAX_TEXT_BYTES = 20 * 1024 * 1024;
const MAX_INNER_ZIP_BYTES = 2_000_000_000;

export interface Source {
  name: string;
  /** Path with "/" -> its size in bytes. */
  sizes: Map<string, number>;
  read: (path: string, max: number) => Promise<Buffer>;
  close: () => void;
}

const tooMany = (): DataError => new DataError('invalid', `There are more than ${MAX_ENTRIES.toLocaleString('en')} files in there. Import it in parts.`);
const badZip = (): DataError => new DataError('invalid', 'This zip file cannot be read. It may be damaged or not completely downloaded.');

async function folderSource(root: string): Promise<Source> {
  const sizes = new Map<string, number>();
  const todo = [''];
  let seen = 0;
  while (todo.length > 0) {
    const dir = todo.pop()!;
    for (const e of await readdir(join(root, dir), { withFileTypes: true })) {
      const path = dir === '' ? e.name : `${dir}/${e.name}`;
      if (isNoise(e.name)) continue;
      if ((seen += 1) > MAX_ENTRIES) throw tooMany();
      // links to other places are not followed: they could lead round in circles or out of the folder
      if (e.isDirectory()) todo.push(path);
      else if (e.isFile()) sizes.set(path, (await stat(join(root, path))).size);
    }
  }
  return { name: basename(root) || root, sizes, read: (path) => readFile(join(root, ...path.split('/'))), close: () => undefined };
}

const OPTIONS = { lazyEntries: true, autoClose: false, validateEntrySizes: true, decodeStrings: false } as const;

/** Many programs write UTF-8 names without saying so in the zip. */
function entryName(e: Entry): string {
  const utf8 = isUtf8(e.fileNameRaw) ? 0x800 : 0;
  return yauzl.getFileNameLowLevel(e.generalPurposeBitFlag | utf8, e.fileNameRaw, e.extraFields, false);
}

function entriesOf(open: (done: (err: Error | null, zip?: ZipFile) => void) => void): Promise<{ zip: ZipFile; entries: Entry[] }> {
  return new Promise((resolve, reject) => {
    open((err, zip) => {
      if (err || !zip) return reject(badZip());
      const entries: Entry[] = [];
      const stop = (e: Error): void => {
        zip.close();
        reject(e);
      };
      zip.on('error', () => stop(badZip()));
      zip.on('end', () => resolve({ zip, entries }));
      zip.on('entry', (e: Entry) => {
        if (entries.length >= MAX_ENTRIES) return stop(tooMany());
        e.fileName = entryName(e);
        if (yauzl.validateFileName(e.fileName) !== null) return stop(badZip());
        if (!e.fileName.endsWith('/')) entries.push(e);
        zip.readEntry();
      });
      zip.readEntry();
    });
  });
}

async function readEntry(zip: ZipFile, e: Entry, max: number): Promise<Buffer> {
  if (e.isEncrypted()) throw new DataError('invalid', 'This zip file has a password. Unpack it first and import the folder.');
  // the size is checked against the zip's own list; the stream stops by itself when it is longer
  if (e.uncompressedSize > max) throw new DataError('invalid', 'A file in the zip is too large.');
  try {
    return await new Promise<Buffer>((resolve, reject) => {
      zip.openReadStream(e, (err, stream) => {
        if (err || !stream) return reject(err ?? new Error('no stream'));
        buffer(stream).then(resolve, reject);
      });
    });
  } catch {
    throw badZip();
  }
}

async function zipSource(path: string): Promise<Source> {
  const zips: ZipFile[] = [];
  const close = (): void => {
    for (const z of zips) z.close();
  };
  try {
    const where = new Map<string, { zip: ZipFile; entry: Entry }>();
    const add = ({ zip, entries }: { zip: ZipFile; entries: Entry[] }): void => {
      zips.push(zip);
      for (const entry of entries) {
        if (isNoise(entry.fileName)) continue;
        if (where.size >= MAX_ENTRIES) throw tooMany();
        where.set(entry.fileName, { zip, entry });
      }
    };
    const outer = await entriesOf((done) => yauzl.open(path, OPTIONS, done));
    const real = outer.entries.filter((e) => !isNoise(e.fileName));
    // Notion packs a large export as zips inside one zip
    if (real.length > 0 && real.every((e) => /\.zip$/i.test(e.fileName))) {
      zips.push(outer.zip);
      for (const e of real) {
        const inner = await readEntry(outer.zip, e, MAX_INNER_ZIP_BYTES);
        add(await entriesOf((done) => yauzl.fromBuffer(inner, OPTIONS, done)));
      }
    } else add(outer);
    return {
      name: basename(path, extname(path)),
      sizes: new Map([...where].map(([p, x]) => [p, x.entry.uncompressedSize])),
      read: (p, max) => readEntry(where.get(p)!.zip, where.get(p)!.entry, max),
      close,
    };
  } catch (err) {
    close();
    throw err;
  }
}

export async function openSource(path: string): Promise<Source> {
  const s = await stat(path);
  if (s.isDirectory()) return folderSource(path);
  if (/\.zip$/i.test(path)) return zipSource(path);
  if (!isText(path)) throw new DataError('invalid', 'Pick a Markdown file, a CSV file, a zip file or a folder.');
  const name = basename(path);
  return { name: basename(path, extname(path)), sizes: new Map([[name, s.size]]), read: () => readFile(path), close: () => undefined };
}

/** Bytes as text: UTF-8 or UTF-16 with its mark, else UTF-8, else the old Windows letters. */
export function decodeText(bytes: Uint8Array): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder('windows-1252').decode(bytes);
  }
}
