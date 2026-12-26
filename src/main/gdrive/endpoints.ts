// Google's addresses for sign-in and Drive, or a local fake server's, only when that is allowed.
// Pure Node (no Electron import) so it is unit tested.
//
// NOTESAPP_GDRIVE_TEST_SERVER points every Google address at a fake server for tests. It is honoured
// only when the app is NOT packaged (dev and `npm run test:e2e`), and only for a loopback http
// address. The installed app always talks to Google. It is never a setting the window can change.

export interface Endpoints {
  /** The page the browser opens to sign in. */
  auth: string;
  token: string;
  revoke: string;
  /** Drive v3 metadata calls. */
  api: string;
  /** Drive v3 uploads. */
  upload: string;
}

/** The only scope asked for: the app's own hidden folder in the user's Drive (non-sensitive). */
export const SCOPE = 'https://www.googleapis.com/auth/drive.appdata';

export const GOOGLE: Endpoints = {
  auth: 'https://accounts.google.com/o/oauth2/v2/auth',
  token: 'https://oauth2.googleapis.com/token',
  revoke: 'https://oauth2.googleapis.com/revoke',
  api: 'https://www.googleapis.com/drive/v3',
  upload: 'https://www.googleapis.com/upload/drive/v3',
};

export function testEndpoints(origin: string): Endpoints {
  return {
    auth: `${origin}/o/oauth2/v2/auth`,
    token: `${origin}/token`,
    revoke: `${origin}/revoke`,
    api: `${origin}/drive/v3`,
    upload: `${origin}/upload/drive/v3`,
  };
}

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]']);

export function resolveEndpoints(opts: { packaged: boolean; testServer?: string | undefined }): { endpoints: Endpoints; test: boolean } {
  const raw = opts.testServer?.trim() ?? '';
  if (opts.packaged || raw === '') return { endpoints: GOOGLE, test: false };
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error('NOTESAPP_GDRIVE_TEST_SERVER is not an address.');
  }
  if (url.protocol !== 'http:' || !LOOPBACK.has(url.hostname)) {
    throw new Error('NOTESAPP_GDRIVE_TEST_SERVER must be a local http address (127.0.0.1).');
  }
  return { endpoints: testEndpoints(url.origin), test: true };
}
