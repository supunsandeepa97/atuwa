// TEST ONLY: a local stand-in for Google's sign-in, token and Drive v3 endpoints, as far as the
// backup uses them. Unit tests and e2e\gdrive.spec.ts start it on 127.0.0.1 at a random port; the
// app reaches it only through NOTESAPP_GDRIVE_TEST_SERVER, which a packaged app ignores.
// Never imported by the app itself.
import { createHash, randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

export interface FakeObject {
  id: string;
  name: string;
  appProperties: Record<string, string>;
  createdTime: string;
  data: Buffer;
}

interface Session {
  meta: { name: string; appProperties: Record<string, string> };
  total: number;
  received: Buffer;
}

export interface FakeDrive {
  url: string;
  objects: Map<string, FakeObject>;
  /** Every request as "METHOD path" (tests check what was called, and that nothing was). */
  requests: string[];
  clientId: string;
  clientSecret: string;
  email: string | null;
  /** Answer the next n Drive calls with 503. */
  failNext(n: number): void;
  /** The next chunk PUT is dropped mid-way (connection destroyed), then uploads go on. */
  dropNextChunk(): void;
  /** Downloads have one byte flipped. */
  corruptDownloads: boolean;
  /** Refresh tokens are refused with invalid_grant (the 7-day Testing limit, a revoke). */
  refuseRefresh: boolean;
  /** Largest page a list returns, whatever pageSize asks. */
  maxPage: number;
  revoked: string[];
  /** Stops listening (offline); start() listens again on the same port. */
  stop(): Promise<void>;
  start(): Promise<void>;
  close(): Promise<void>;
}

function readBody(req: IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const parts: Buffer[] = [];
    req.on('data', (c: Buffer) => parts.push(c));
    req.on('end', () => resolve(Buffer.concat(parts)));
    req.on('error', reject);
  });
}

function json(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  res.writeHead(status, { 'content-type': 'application/json', ...headers });
  res.end(JSON.stringify(body));
}

const meta = (o: FakeObject) => ({ id: o.id, name: o.name, size: String(o.data.length), createdTime: o.createdTime, appProperties: o.appProperties });

export async function startFakeDrive(opts: { clientId?: string; clientSecret?: string; email?: string | null; port?: number } = {}): Promise<FakeDrive> {
  const codes = new Map<string, { challenge: string; redirectUri: string }>();
  const refreshTokens = new Set<string>();
  const accessTokens = new Set<string>();
  const sessions = new Map<string, Session>();
  let failCount = 0;
  let dropChunk = false;
  let seq = 0;
  let server: Server | null = null;
  let port = opts.port ?? 0;

  const fake: FakeDrive = {
    url: '',
    objects: new Map(),
    requests: [],
    clientId: opts.clientId ?? 'test-client.apps.googleusercontent.com',
    clientSecret: opts.clientSecret ?? 'test-secret',
    email: opts.email === undefined ? 'someone@example.com' : opts.email,
    failNext: (n) => {
      failCount = n;
    },
    dropNextChunk: () => {
      dropChunk = true;
    },
    corruptDownloads: false,
    refuseRefresh: false,
    maxPage: 1000,
    revoked: [],
    stop: async () => {
      if (!server) return;
      const s = server;
      server = null;
      s.closeAllConnections();
      await new Promise<void>((r) => s.close(() => r()));
    },
    start: async () => {
      if (server) return;
      server = createServer((req, res) => {
        handle(req, res).catch(() => {
          if (!res.headersSent) json(res, 500, { error: 'internal' });
          else res.destroy();
        });
      });
      await new Promise<void>((r) => server!.listen(port, '127.0.0.1', () => r()));
      port = (server.address() as AddressInfo).port;
      fake.url = `http://127.0.0.1:${port}`;
    },
    close: async () => fake.stop(),
  };

  const issueAccess = (): string => {
    const t = `ya29.fake-${randomBytes(12).toString('hex')}`;
    accessTokens.add(t);
    return t;
  };

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', fake.url);
    const path = url.pathname;
    fake.requests.push(`${req.method} ${path}`);

    // --- sign-in: the browser lands here and is sent straight back to the app's loopback address
    if (req.method === 'GET' && path === '/o/oauth2/v2/auth') {
      const q = url.searchParams;
      const redirectUri = q.get('redirect_uri') ?? '';
      if (q.get('client_id') !== fake.clientId || q.get('code_challenge_method') !== 'S256' || !/^http:\/\/127\.0\.0\.1:\d+$/.test(redirectUri)) {
        json(res, 400, { error: 'invalid_request' });
        return;
      }
      if (!(q.get('scope') ?? '').split(' ').includes('https://www.googleapis.com/auth/drive.appdata') || q.get('access_type') !== 'offline') {
        json(res, 400, { error: 'invalid_scope' });
        return;
      }
      const code = `4/fake-${randomBytes(8).toString('hex')}`;
      codes.set(code, { challenge: q.get('code_challenge') ?? '', redirectUri });
      res.writeHead(302, { location: `${redirectUri}/?state=${encodeURIComponent(q.get('state') ?? '')}&code=${encodeURIComponent(code)}&scope=x` });
      res.end();
      return;
    }

    if (req.method === 'POST' && path === '/token') {
      const form = new URLSearchParams((await readBody(req)).toString('utf8'));
      if (form.get('client_id') !== fake.clientId || form.get('client_secret') !== fake.clientSecret) {
        json(res, 401, { error: 'invalid_client' });
        return;
      }
      if (form.get('grant_type') === 'authorization_code') {
        const c = codes.get(form.get('code') ?? '');
        codes.delete(form.get('code') ?? '');
        const verifier = form.get('code_verifier') ?? '';
        const challenge = createHash('sha256').update(verifier).digest('base64url');
        if (!c || c.challenge !== challenge || c.redirectUri !== form.get('redirect_uri')) {
          json(res, 400, { error: 'invalid_grant' });
          return;
        }
        const refresh = `1//fake-${randomBytes(16).toString('hex')}`;
        refreshTokens.add(refresh);
        json(res, 200, { access_token: issueAccess(), refresh_token: refresh, expires_in: 3599, token_type: 'Bearer' });
        return;
      }
      if (form.get('grant_type') === 'refresh_token') {
        if (fake.refuseRefresh || !refreshTokens.has(form.get('refresh_token') ?? '')) {
          json(res, 400, { error: 'invalid_grant', error_description: 'Token has been expired or revoked.' });
          return;
        }
        json(res, 200, { access_token: issueAccess(), expires_in: 3599, token_type: 'Bearer' });
        return;
      }
      json(res, 400, { error: 'unsupported_grant_type' });
      return;
    }

    if (req.method === 'POST' && path === '/revoke') {
      const form = new URLSearchParams((await readBody(req)).toString('utf8'));
      const t = form.get('token') ?? '';
      fake.revoked.push(t);
      refreshTokens.delete(t);
      json(res, 200, {});
      return;
    }

    // --- resumable upload session (Google does not ask for the token on these)
    const sessionMatch = /^\/upload\/session\/([a-z0-9]+)$/.exec(path);
    if (req.method === 'PUT' && sessionMatch) {
      const s = sessions.get(sessionMatch[1]!);
      if (!s) {
        json(res, 404, { error: 'gone' });
        return;
      }
      const range = req.headers['content-range'] ?? '';
      if (dropChunk && /^bytes \d+-/.test(range)) {
        dropChunk = false;
        await readBody(req).catch(() => Buffer.alloc(0));
        res.destroy(); // the connection drops: nothing of this chunk is kept
        return;
      }
      const body = await readBody(req);
      const m = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(range);
      if (m) {
        const start = Number(m[1]);
        if (start !== s.received.length) {
          json(res, 400, { error: 'bad_range' });
          return;
        }
        s.received = Buffer.concat([s.received, body]);
      }
      if (s.received.length >= s.total) {
        sessions.delete(sessionMatch[1]!);
        const id = `f${String(++seq).padStart(6, '0')}`;
        const obj: FakeObject = { id, name: s.meta.name, appProperties: s.meta.appProperties, createdTime: new Date(Date.now() + seq).toISOString(), data: s.received };
        fake.objects.set(id, obj);
        json(res, 200, meta(obj));
        return;
      }
      const headers: Record<string, string> = s.received.length > 0 ? { range: `bytes=0-${s.received.length - 1}` } : {};
      res.writeHead(308, headers);
      res.end();
      return;
    }

    // --- Drive calls need a valid access token
    const auth = req.headers.authorization ?? '';
    if (!auth.startsWith('Bearer ') || !accessTokens.has(auth.slice(7))) {
      json(res, 401, { error: { code: 401, message: 'Invalid Credentials' } });
      return;
    }
    if (failCount > 0) {
      failCount -= 1;
      json(res, 503, { error: { code: 503, message: 'Backend Error' } });
      return;
    }

    if (req.method === 'GET' && path === '/drive/v3/about') {
      json(res, 200, fake.email === null ? { user: {} } : { user: { emailAddress: fake.email } });
      return;
    }

    if (req.method === 'POST' && path === '/upload/drive/v3/files' && url.searchParams.get('uploadType') === 'resumable') {
      const m = JSON.parse((await readBody(req)).toString('utf8')) as { name?: string; parents?: string[]; appProperties?: Record<string, string> };
      if (!Array.isArray(m.parents) || m.parents[0] !== 'appDataFolder') {
        json(res, 403, { error: { code: 403, message: 'only appDataFolder in this fake' } });
        return;
      }
      const sid = randomBytes(8).toString('hex');
      sessions.set(sid, { meta: { name: m.name ?? '', appProperties: m.appProperties ?? {} }, total: Number(req.headers['x-upload-content-length'] ?? 0), received: Buffer.alloc(0) });
      res.writeHead(200, { location: `${fake.url}/upload/session/${sid}` });
      res.end();
      return;
    }

    if (req.method === 'GET' && path === '/drive/v3/files') {
      if (url.searchParams.get('spaces') !== 'appDataFolder') {
        json(res, 403, { error: { code: 403, message: 'only appDataFolder in this fake' } });
        return;
      }
      const all = [...fake.objects.values()].sort((a, b) => (a.id < b.id ? -1 : 1));
      const size = Math.min(Number(url.searchParams.get('pageSize') ?? 100) || 100, fake.maxPage);
      const from = Number(url.searchParams.get('pageToken') ?? 0) || 0;
      const page = all.slice(from, from + size);
      const next = from + size < all.length ? String(from + size) : undefined;
      json(res, 200, { files: page.map(meta), ...(next ? { nextPageToken: next } : {}) });
      return;
    }

    const fileMatch = /^\/drive\/v3\/files\/([A-Za-z0-9_-]+)$/.exec(path);
    if (fileMatch) {
      const obj = fake.objects.get(fileMatch[1]!);
      if (!obj) {
        json(res, 404, { error: { code: 404, message: 'File not found' } });
        return;
      }
      if (req.method === 'GET' && url.searchParams.get('alt') === 'media') {
        const data = Buffer.from(obj.data);
        if (fake.corruptDownloads && data.length > 0) {
          const at = Math.floor(data.length / 2);
          data[at] = data[at]! ^ 0x5a;
        }
        res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': String(data.length) });
        res.end(data);
        return;
      }
      if (req.method === 'DELETE') {
        fake.objects.delete(obj.id);
        res.writeHead(204);
        res.end();
        return;
      }
    }
    json(res, 404, { error: { code: 404, message: 'not in this fake' } });
  }

  await fake.start();
  return fake;
}
