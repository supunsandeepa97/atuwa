// What differs between Windows, macOS and Linux in the main process. No Electron import, unit tested.

/** The system's name in a sentence. */
export function systemName(platform: NodeJS.Platform = process.platform): string {
  return platform === 'darwin' ? 'macOS' : platform === 'win32' ? 'Windows' : 'Linux';
}

/** What to do when the system has no safe place for a password: only Linux can lack one. */
export function noSafeHint(platform: NodeJS.Platform = process.platform): string {
  return platform === 'linux' ? ' Install GNOME Keyring or KWallet, then sign in to the computer again.' : '';
}

/**
 * Whether Electron's safeStorage really protects what it seals. On Linux without a password store it
 * falls back to a fixed key that anyone can read, which is no protection.
 */
export function sealsSafely(available: boolean, backend: string, platform: NodeJS.Platform = process.platform): boolean {
  if (platform !== 'linux') return available;
  return available && backend !== 'basic_text' && backend !== 'unknown';
}

/** The mark macOS puts on a file that came from the internet, so Gatekeeper checks it when it is opened. */
export function quarantineMark(now: Date): string {
  return `0081;${Math.floor(now.getTime() / 1000).toString(16)};Atuwa;`;
}
