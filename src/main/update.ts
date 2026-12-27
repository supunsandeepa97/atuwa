// Tells the person about a newer Atuwa. It asks GitHub for the address of the latest release and
// reads the version from it, once a day; it sends nothing about the notes, downloads nothing and
// can be switched off in Settings.
export const RELEASES = 'https://github.com/supunsandeepa97/atuwa/releases';
export const UPDATE_KEYS = { on: 'updates.check', last: 'updates.last' } as const;
const DAY_MS = 86_400_000;
const TIMEOUT_MS = 10_000;

export interface LastCheck {
  at: string;
  /** The newest version seen, e.g. "0.3.1". */
  version: string | null;
}

function parts(version: string): [number, number, number] | null {
  const m = /^(\d{1,5})\.(\d{1,5})\.(\d{1,5})$/.exec(version);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

export function isNewer(version: unknown, current: string): boolean {
  const a = typeof version === 'string' ? parts(version) : null;
  const b = parts(current.replace(/[-+].*$/, ''));
  if (!a || !b) return false;
  const i = a.findIndex((n, k) => n !== b[k]);
  return i >= 0 && a[i]! > b[i]!;
}

/** The address the check goes to: GitHub for the installed app, a local test server in tests, else none. */
export function updateAddress(opts: { packaged: boolean; testServer: string | undefined }): string | null {
  if (opts.packaged) return `${RELEASES}/latest`;
  return opts.testServer !== undefined && /^http:\/\/127\.0\.0\.1:\d+$/.test(opts.testServer) ? `${opts.testServer}/releases/latest` : null;
}

export function isDue(last: LastCheck | null, now: Date): boolean {
  const age = last ? now.getTime() - Date.parse(last.at) : NaN;
  return !(age >= 0 && age < DAY_MS); // also when the clock was set back, or the note is unreadable
}

/** The version of the latest release, or null when it cannot be told (offline, no release, a changed site). */
export async function latestVersion(address: string): Promise<string | null> {
  try {
    const res = await fetch(address, { redirect: 'manual', credentials: 'omit', headers: { 'user-agent': 'Atuwa' }, signal: AbortSignal.timeout(TIMEOUT_MS) });
    await res.body?.cancel().catch(() => undefined);
    const version = /\/releases\/tag\/v(\d{1,5}\.\d{1,5}\.\d{1,5})$/.exec(res.headers.get('location') ?? '')?.[1];
    return version ?? null;
  } catch {
    return null;
  }
}
