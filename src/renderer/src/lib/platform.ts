// Which system the window runs on, for the few things that differ: the main key (Ctrl, or Command
// on a Mac), how shortcuts are written, and the system's name in a sentence.
export type System = 'windows' | 'mac' | 'linux';

export function systemOf(userAgent: string): System {
  if (/Macintosh/.test(userAgent)) return 'mac';
  return /Linux/.test(userAgent) ? 'linux' : 'windows';
}

export const SYSTEM: System = systemOf(typeof navigator === 'undefined' ? '' : navigator.userAgent);
export const isMac = SYSTEM === 'mac';
export const systemName = { windows: 'Windows', mac: 'macOS', linux: 'Linux' }[SYSTEM];

/** The key that goes with letters for a command: Ctrl, or Command on a Mac. */
export function mainKey(e: { ctrlKey: boolean; metaKey: boolean }, mac: boolean = isMac): boolean {
  return mac ? e.metaKey && !e.ctrlKey : e.ctrlKey;
}

const MAC_KEYS: Record<string, string> = { Alt: '⌥', Shift: '⇧', Ctrl: '⌘' };

/** A shortcut as this system writes it: "Ctrl+Shift+N" is "⇧⌘N" on a Mac. */
export function keys(shortcut: string, mac: boolean = isMac): string {
  if (!mac) return shortcut;
  // on a Mac, Option with an arrow moves the caret by a word, so back and forward are Command and a bracket
  if (shortcut === 'Alt+Left') return '⌘[';
  if (shortcut === 'Alt+Right') return '⌘]';
  const parts = shortcut.split('+');
  const word = parts.pop() ?? '';
  const last = word === 'plus' ? '+' : word === 'minus' ? '−' : word;
  return ['Alt', 'Shift', 'Ctrl'].filter((k) => parts.includes(k)).map((k) => MAC_KEYS[k]).join('') + last;
}
