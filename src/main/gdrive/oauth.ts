// Google sign-in for an installed app: the system browser, PKCE (S256) and a one-shot listener on
// 127.0.0.1 at a random port. Pure Node (the browser opener is passed in), unit tested.
//
// Never logs or puts into an error message anything Google sends back except its `error` code.
import { createHash, randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { SCOPE } from './endpoints.ts';
import type { Endpoints } from './endpoints.ts';

export class OAuthError extends Error {
  /** Google's error code (invalid_grant, access_denied ...) or ours (offline, timeout, cancelled). */
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = 'OAuthError';
    this.code = code;
  }
}

export interface Client {
  clientId: string;
  /** Sent when present. */
  clientSecret?: string | undefined;
}

export function makePkce(): { verifier: string; challenge: string } {
  const verifier = randomBytes(48).toString('base64url'); // 64 characters, inside 43..128
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  return { verifier, challenge };
}

export function authorizationUrl(ep: Endpoints, o: { clientId: string; redirectUri: string; challenge: string; state: string }): string {
  const u = new URL(ep.auth);
  u.searchParams.set('client_id', o.clientId);
  u.searchParams.set('redirect_uri', o.redirectUri);
  u.searchParams.set('response_type', 'code');
  u.searchParams.set('scope', SCOPE);
  u.searchParams.set('code_challenge', o.challenge);
  u.searchParams.set('code_challenge_method', 'S256');
  u.searchParams.set('state', o.state);
  // a lasting sign-in, and a new refresh token on every Connect
  u.searchParams.set('access_type', 'offline');
  u.searchParams.set('prompt', 'consent');
  return u.toString();
}

const PAGE = (text: string): string =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Atuwa</title></head>` +
  `<body style="font-family: system-ui, sans-serif; margin: 3rem; color: #222"><p>${text}</p></body></html>`;

export interface Loopback {
  redirectUri: string;
  /** The authorisation code, once the browser comes back with the right state. */
  code: Promise<string>;
  close(): void;
}

/** Starts the one-shot listener on 127.0.0.1, port chosen by the system. */
export function listenLoopback(state: string, timeoutMs: number, signal?: AbortSignal): Promise<Loopback> {
  return new Promise((resolveListen, rejectListen) => {
    let settle: { resolve: (c: string) => void; reject: (e: Error) => void } | null = null;
    const code = new Promise<string>((resolve, reject) => {
      settle = { resolve, reject };
    });
    code.catch(() => undefined); // the caller awaits it; this only stops an unhandled-rejection warning
    let done = false;
    const finish = (err: Error | null, value?: string): void => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (err) settle!.reject(err);
      else settle!.resolve(value!);
      setImmediate(close);
    };
    const server = createServer((req, res) => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      const send = (status: number, text: string): void => {
        res.writeHead(status, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'" });
        res.end(PAGE(text));
      };
      if (req.method !== 'GET' || url.pathname !== '/') {
        send(404, 'Not found.');
        return;
      }
      if (url.searchParams.get('state') !== state) {
        // not our answer (a stale tab, another program): ignored, keep waiting
        send(400, 'This sign-in page is out of date. Go back to Atuwa and press Connect again.');
        return;
      }
      const error = url.searchParams.get('error');
      if (error) {
        send(200, 'Sign-in was cancelled. You can close this tab and go back to Atuwa.');
        finish(new OAuthError(error, error === 'access_denied' ? 'Sign-in was cancelled in the browser.' : `Google refused the sign-in (${error}).`));
        return;
      }
      const got = url.searchParams.get('code');
      if (!got) {
        send(400, 'Google sent no sign-in code. Go back to Atuwa and press Connect again.');
        return;
      }
      send(200, 'Signed in. You can close this tab and go back to Atuwa.');
      finish(null, got);
    });
    const close = (): void => {
      server.close();
      server.closeAllConnections();
    };
    const timer = setTimeout(() => finish(new OAuthError('timeout', 'Sign-in took too long. Press Connect to try again.')), timeoutMs);
    timer.unref();
    signal?.addEventListener('abort', () => finish(new OAuthError('cancelled', 'Sign-in was cancelled.')), { once: true });
    server.once('error', (err) => {
      clearTimeout(timer);
      rejectListen(err);
    });
    server.listen(0, '127.0.0.1', () => {
      const port = (server.address() as AddressInfo).port;
      resolveListen({
        redirectUri: `http://127.0.0.1:${port}`,
        code,
        close: () => finish(new OAuthError('cancelled', 'Sign-in was cancelled.')),
      });
    });
  });
}

interface TokenReply {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
  error?: string;
}

async function tokenRequest(ep: Endpoints, params: Record<string, string>, fetchImpl: typeof fetch): Promise<TokenReply> {
  let res: Response;
  try {
    res = await fetchImpl(ep.token, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(params).toString(),
      signal: AbortSignal.timeout(30_000),
    });
  } catch {
    throw new OAuthError('offline', 'Could not reach Google. Check the internet connection.');
  }
  let body: TokenReply = {};
  try {
    body = (await res.json()) as TokenReply;
  } catch {
    body = {};
  }
  if (!res.ok || typeof body.access_token !== 'string') {
    const code = typeof body.error === 'string' ? body.error : `http_${res.status}`;
    if (code === 'invalid_grant') throw new OAuthError(code, 'Google refused the saved sign-in. Press Connect to sign in again.');
    if (code === 'invalid_client' || code === 'unauthorized_client') {
      throw new OAuthError(code, 'Google did not accept the client ID or client secret. Check them in the Google Cloud console.');
    }
    throw new OAuthError(code, `Google refused the request (${code}).`);
  }
  return body;
}

function withSecret(c: Client, params: Record<string, string>): Record<string, string> {
  return c.clientSecret ? { ...params, client_secret: c.clientSecret } : params;
}

export interface SignInResult {
  refreshToken: string;
  accessToken: string;
  /** ms since 1970 */
  expiresAt: number;
}

/** The whole sign-in: listener, browser, code, token exchange. */
export async function signIn(o: {
  endpoints: Endpoints;
  client: Client;
  openBrowser: (url: string) => Promise<void>;
  timeoutMs?: number;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
  now?: () => number;
}): Promise<SignInResult> {
  const fetchImpl = o.fetchImpl ?? fetch;
  const { verifier, challenge } = makePkce();
  const state = randomBytes(32).toString('base64url');
  const lb = await listenLoopback(state, o.timeoutMs ?? 5 * 60_000, o.signal);
  try {
    await o.openBrowser(authorizationUrl(o.endpoints, { clientId: o.client.clientId, redirectUri: lb.redirectUri, challenge, state }));
    const code = await lb.code;
    const tok = await tokenRequest(
      o.endpoints,
      withSecret(o.client, { grant_type: 'authorization_code', code, code_verifier: verifier, client_id: o.client.clientId, redirect_uri: lb.redirectUri }),
      fetchImpl,
    );
    if (typeof tok.refresh_token !== 'string' || tok.refresh_token === '') {
      throw new OAuthError('no_refresh_token', 'Google did not give a lasting sign-in. Press Connect to try again.');
    }
    const now = o.now ? o.now() : Date.now();
    return { refreshToken: tok.refresh_token, accessToken: tok.access_token!, expiresAt: now + (Number(tok.expires_in) || 3600) * 1000 };
  } finally {
    lb.close();
  }
}

/** A fresh access token from the refresh token. */
export async function refreshAccess(
  ep: Endpoints,
  client: Client,
  refreshToken: string,
  fetchImpl: typeof fetch = fetch,
  now: () => number = Date.now,
): Promise<{ accessToken: string; expiresAt: number }> {
  const tok = await tokenRequest(ep, withSecret(client, { grant_type: 'refresh_token', refresh_token: refreshToken, client_id: client.clientId }), fetchImpl);
  return { accessToken: tok.access_token!, expiresAt: now() + (Number(tok.expires_in) || 3600) * 1000 };
}

/** Best effort: tells Google to forget the sign-in. Offline is fine (the token is deleted here anyway). */
export async function revokeToken(ep: Endpoints, token: string, fetchImpl: typeof fetch = fetch): Promise<boolean> {
  try {
    const res = await fetchImpl(ep.revoke, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ token }).toString(),
      signal: AbortSignal.timeout(10_000),
    });
    await res.body?.cancel().catch(() => undefined);
    return res.ok;
  } catch {
    return false;
  }
}
