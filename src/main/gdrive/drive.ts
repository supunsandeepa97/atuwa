// A small hand-written Google Drive v3 REST client: only what the backup needs, all inside the
// app's hidden app-data folder. Node's fetch, no googleapis package. Pure Node, unit tested
// against a fake server.
import { createWriteStream } from 'node:fs';
import { open, stat } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream as WebReadableStream } from 'node:stream/web';
import type { Endpoints } from './endpoints.ts';

export interface DriveFile {
  id: string;
  name: string;
  /** bytes stored in Drive */
  size: number;
  createdTime: string;
  appProperties: Record<string, string>;
}

export type DriveErrorKind = 'offline' | 'auth' | 'http' | 'not_found' | 'aborted';
export class DriveError extends Error {
  kind: DriveErrorKind;
  status: number;
  constructor(kind: DriveErrorKind, message: string, status = 0) {
    super(message);
    this.name = 'DriveError';
    this.kind = kind;
    this.status = status;
  }
}

export interface DriveOptions {
  endpoints: Endpoints;
  /** An access token; `force` asks for a new one (after a 401). */
  token: (force: boolean) => Promise<string>;
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  /** Waits between tries of one request when offline, 5xx or 429 (D24). */
  retryDelays?: number[];
  pageSize?: number;
  /** Upload chunk size: a multiple of 256 KiB (Google's rule). */
  chunkSize?: number;
  signal?: AbortSignal;
}

export interface DriveClient {
  about(): Promise<{ email: string | null }>;
  list(): Promise<DriveFile[]>;
  upload(path: string, meta: { name: string; appProperties: Record<string, string> }): Promise<DriveFile>;
  download(id: string, dest: string): Promise<void>;
  remove(id: string): Promise<void>;
}

const FIELDS = 'id,name,size,createdTime,appProperties';
export const CHUNK = 8 * 1024 * 1024;

function toFile(raw: Record<string, unknown>): DriveFile {
  const props = raw.appProperties && typeof raw.appProperties === 'object' ? (raw.appProperties as Record<string, string>) : {};
  return {
    id: String(raw.id ?? ''),
    name: String(raw.name ?? ''),
    size: Number(raw.size ?? 0) || 0,
    createdTime: String(raw.createdTime ?? ''),
    appProperties: { ...props },
  };
}

async function drain(res: Response): Promise<void> {
  await res.body?.cancel().catch(() => undefined);
}

export function createDriveClient(o: DriveOptions): DriveClient {
  const fetchImpl = o.fetchImpl ?? fetch;
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const delays = o.retryDelays ?? [2000, 8000, 30_000];
  const pageSize = o.pageSize ?? 1000;
  const chunkSize = o.chunkSize ?? CHUNK;
  if (chunkSize % (256 * 1024) !== 0) throw new Error('chunkSize must be a multiple of 256 KiB');

  const aborted = (): boolean => o.signal?.aborted === true;

  async function raw(url: string, init: RequestInit): Promise<Response> {
    if (aborted()) throw new DriveError('aborted', 'Stopped.');
    try {
      return await fetchImpl(url, { ...init, redirect: 'manual', ...(o.signal ? { signal: o.signal } : {}) });
    } catch {
      if (aborted()) throw new DriveError('aborted', 'Stopped.');
      throw new DriveError('offline', 'No connection to Google Drive.');
    }
  }

  /** One request with the access token; a 401 gets one new token and one more try. */
  async function send(url: string, init: RequestInit = {}): Promise<Response> {
    const withAuth = (token: string): RequestInit => ({ ...init, headers: { ...(init.headers as Record<string, string> | undefined), authorization: `Bearer ${token}` } });
    let res = await raw(url, withAuth(await o.token(false)));
    if (res.status === 401) {
      await drain(res);
      res = await raw(url, withAuth(await o.token(true)));
    }
    return res;
  }

  async function check(res: Response, what: string): Promise<Response> {
    if (res.ok) return res;
    await drain(res);
    if (res.status === 401) throw new DriveError('auth', 'Google Drive refused the sign-in.', 401);
    if (res.status === 404) throw new DriveError('not_found', `${what}: not found in Google Drive.`, 404);
    throw new DriveError('http', `Google Drive answered ${res.status} (${what}).`, res.status);
  }

  const retryable = (e: unknown): boolean =>
    e instanceof DriveError && (e.kind === 'offline' || (e.kind === 'http' && (e.status >= 500 || e.status === 429)));

  async function retrying<T>(fn: () => Promise<T>): Promise<T> {
    for (let i = 0; ; i += 1) {
      try {
        return await fn();
      } catch (err) {
        if (!retryable(err) || i >= delays.length || aborted()) throw err;
        await sleep(delays[i]!);
      }
    }
  }

  async function about(): Promise<{ email: string | null }> {
    const res = await retrying(async () => check(await send(`${o.endpoints.api}/about?fields=${encodeURIComponent('user(emailAddress)')}`), 'about'));
    const body = (await res.json()) as { user?: { emailAddress?: unknown } };
    const email = body.user?.emailAddress;
    return { email: typeof email === 'string' && email !== '' ? email : null };
  }

  async function list(): Promise<DriveFile[]> {
    const out: DriveFile[] = [];
    let pageToken: string | undefined;
    do {
      const u = new URL(`${o.endpoints.api}/files`);
      u.searchParams.set('spaces', 'appDataFolder');
      u.searchParams.set('pageSize', String(pageSize));
      u.searchParams.set('fields', `nextPageToken,files(${FIELDS})`);
      if (pageToken) u.searchParams.set('pageToken', pageToken);
      const res = await retrying(async () => check(await send(u.toString()), 'list'));
      const body = (await res.json()) as { files?: Record<string, unknown>[]; nextPageToken?: unknown };
      for (const f of body.files ?? []) out.push(toFile(f));
      pageToken = typeof body.nextPageToken === 'string' && body.nextPageToken !== '' ? body.nextPageToken : undefined;
    } while (pageToken);
    return out;
  }

  /** Bytes Google holds of an upload, from a 308's Range header ("bytes=0-N"). */
  function heldBytes(res: Response): number {
    const m = /bytes=0-(\d+)/.exec(res.headers.get('range') ?? '');
    return m ? Number(m[1]) + 1 : 0;
  }

  async function startSession(size: number, meta: { name: string; appProperties: Record<string, string> }): Promise<string> {
    return retrying(async () => {
      const res = await check(
        await send(`${o.endpoints.upload}/files?uploadType=resumable&fields=${encodeURIComponent(FIELDS)}`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json; charset=UTF-8',
            'x-upload-content-type': 'application/octet-stream',
            'x-upload-content-length': String(size),
          },
          body: JSON.stringify({ name: meta.name, parents: ['appDataFolder'], appProperties: meta.appProperties }),
        }),
        'upload',
      );
      const location = res.headers.get('location');
      await drain(res);
      if (!location) throw new DriveError('http', 'Google Drive gave no upload address.', res.status);
      return location;
    });
  }

  /** Resumable upload in chunks; after a dropped chunk it asks how much arrived and goes on from there. */
  async function upload(path: string, meta: { name: string; appProperties: Record<string, string> }): Promise<DriveFile> {
    const size = (await stat(path)).size;
    for (let session = 0; session < 2; session += 1) {
      const location = await startSession(size, meta);
      const fh = await open(path, 'r');
      try {
        let offset = 0;
        let failures = 0;
        const buf = Buffer.alloc(Math.max(1, Math.min(chunkSize, size)));
        let restart = false;
        while (!restart) {
          let res: Response;
          if (size === 0) {
            res = await send(location, { method: 'PUT', headers: { 'content-range': 'bytes */0' }, body: new Uint8Array(0) });
          } else {
            const end = Math.min(offset + chunkSize, size);
            const { bytesRead } = await fh.read(buf, 0, end - offset, offset);
            const body = new Uint8Array(buf.buffer, buf.byteOffset, bytesRead);
            try {
              res = await send(location, { method: 'PUT', headers: { 'content-range': `bytes ${offset}-${end - 1}/${size}` }, body });
            } catch (err) {
              if (!retryable(err) || failures >= delays.length) throw err;
              await sleep(delays[failures]!);
              failures += 1;
              res = await send(location, { method: 'PUT', headers: { 'content-range': `bytes */${size}` }, body: new Uint8Array(0) });
            }
          }
          if (res.status === 308) {
            offset = heldBytes(res);
            await drain(res);
            continue;
          }
          if (res.status === 200 || res.status === 201) return toFile((await res.json()) as Record<string, unknown>);
          await drain(res);
          if (res.status === 404 || res.status === 410) {
            restart = true; // the upload address expired: start a new one
            continue;
          }
          if ((res.status >= 500 || res.status === 429) && failures < delays.length) {
            await sleep(delays[failures]!);
            failures += 1;
            const status = await send(location, { method: 'PUT', headers: { 'content-range': `bytes */${size}` }, body: new Uint8Array(0) });
            if (status.status === 200 || status.status === 201) return toFile((await status.json()) as Record<string, unknown>);
            if (status.status === 308) {
              offset = heldBytes(status);
              await drain(status);
              continue;
            }
            await drain(status);
            if (status.status === 404 || status.status === 410) {
              restart = true;
              continue;
            }
            throw new DriveError('http', `Google Drive answered ${status.status} (upload).`, status.status);
          }
          throw new DriveError(res.status === 401 ? 'auth' : 'http', `Google Drive answered ${res.status} (upload).`, res.status);
        }
      } finally {
        await fh.close();
      }
    }
    throw new DriveError('http', 'Google Drive kept losing the upload. The app will try again later.');
  }

  async function download(id: string, dest: string): Promise<void> {
    await retrying(async () => {
      const res = await check(await send(`${o.endpoints.api}/files/${encodeURIComponent(id)}?alt=media`), 'download');
      if (!res.body) throw new DriveError('http', 'Google Drive sent an empty answer.', res.status);
      try {
        await pipeline(Readable.fromWeb(res.body as unknown as WebReadableStream<Uint8Array>), createWriteStream(dest));
      } catch {
        if (aborted()) throw new DriveError('aborted', 'Stopped.');
        throw new DriveError('offline', 'The download from Google Drive was cut off.');
      }
    });
  }

  async function remove(id: string): Promise<void> {
    await retrying(async () => {
      const res = await send(`${o.endpoints.api}/files/${encodeURIComponent(id)}`, { method: 'DELETE' });
      if (res.status === 404) {
        await drain(res);
        return; // already gone
      }
      await check(res, 'delete');
      await drain(res);
    });
  }

  return { about, list, upload, download, remove };
}
