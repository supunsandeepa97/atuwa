// Preferences that change how the whole window looks: colour scheme and reading text size, plus
// what to open at start. Stored with settings.set; applied at once on the root element
// (data-theme, data-text-size), which tokens.css and styles.css read. Other windows are told by the
// main process (settings.changed) and apply the same.
import { useSyncExternalStore } from 'react';
import { call, onEvent } from './bridge.ts';

export type Theme = 'light' | 'dark' | 'system';
export type TextSize = 'small' | 'default' | 'large' | 'larger';
export type Startup = 'last' | 'home';

export const THEMES: readonly Theme[] = ['light', 'dark', 'system'];
export const TEXT_SIZES: readonly TextSize[] = ['small', 'default', 'large', 'larger'];
export const STARTUPS: readonly Startup[] = ['last', 'home'];

export const KEYS = { theme: 'appearance.theme', textSize: 'reading.textSize', startup: 'startup.open' } as const;

export interface Prefs {
  theme: Theme;
  textSize: TextSize;
  startup: Startup;
}

let prefs: Prefs = { theme: 'light', textSize: 'default', startup: 'last' };
const listeners = new Set<() => void>();

function pick<T extends string>(list: readonly T[], value: unknown, fallback: T): T {
  return list.includes(value as T) ? (value as T) : fallback;
}

function apply(next: Prefs): void {
  prefs = next;
  const root = document.documentElement;
  root.dataset.theme = next.theme;
  root.dataset.textSize = next.textSize;
  for (const l of listeners) l();
}

export function getPrefs(): Prefs {
  return prefs;
}

export function usePrefs(): Prefs {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => prefs,
  );
}

let wired = false;
/** Reads the stored preferences and applies them. Call once at start, before drawing pages. */
export async function loadPrefs(): Promise<Prefs> {
  const read = async (key: string, fallback: string): Promise<unknown> => {
    try {
      return await call('settings.get', { key, fallback });
    } catch {
      return fallback;
    }
  };
  const [theme, textSize, startup] = await Promise.all([read(KEYS.theme, 'light'), read(KEYS.textSize, 'default'), read(KEYS.startup, 'last')]);
  apply({ theme: pick(THEMES, theme, 'light'), textSize: pick(TEXT_SIZES, textSize, 'default'), startup: pick(STARTUPS, startup, 'last') });
  if (!wired) {
    wired = true;
    onEvent('settings.changed', ({ key, value }) => {
      if (key === KEYS.theme) apply({ ...prefs, theme: pick(THEMES, value, prefs.theme) });
      else if (key === KEYS.textSize) apply({ ...prefs, textSize: pick(TEXT_SIZES, value, prefs.textSize) });
      else if (key === KEYS.startup) apply({ ...prefs, startup: pick(STARTUPS, value, prefs.startup) });
    });
  }
  return prefs;
}

async function store(key: string, value: string): Promise<void> {
  await call('settings.set', { key, value });
}

export async function setTheme(theme: Theme): Promise<void> {
  apply({ ...prefs, theme });
  await store(KEYS.theme, theme);
}

export async function setTextSize(textSize: TextSize): Promise<void> {
  apply({ ...prefs, textSize });
  await store(KEYS.textSize, textSize);
}

export async function setStartup(startup: Startup): Promise<void> {
  apply({ ...prefs, startup });
  await store(KEYS.startup, startup);
}
