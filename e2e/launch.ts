// Starts the built app on its own throwaway data folder. No test ever touches
// Roaming\NotesApp (the real data) or Roaming\NotesApp-dev (the developer's data).
import { _electron as electron } from '@playwright/test';
import type { ElectronApplication, Page } from '@playwright/test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const APP_DIR = join(dirname(fileURLToPath(import.meta.url)), '..');
export const SHOTS_DIR = join(APP_DIR, 'e2e', '.shots');

export function freshDataDir(): string {
  return mkdtempSync(join(tmpdir(), 'notesapp-e2e-'));
}

export interface Running {
  app: ElectronApplication;
  page: Page;
  dataDir: string;
  /** Console errors and failed requests seen so far. */
  problems: string[];
  /** Every request the window made that was not for one of the app's own files. */
  outside: string[];
}

/**
 * Starts the app process on a data folder, without waiting for a window. `extraEnv` adds test-only
 * switches (NOTESAPP_GDRIVE_TEST_SERVER: the fake Google of e2e\gdrive.spec.ts).
 */
export function start(dataDir: string, extraEnv: Record<string, string> = {}): Promise<ElectronApplication> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && k !== 'ELECTRON_RUN_AS_NODE' && k !== 'NOTESAPP_GDRIVE_TEST_SERVER') env[k] = v;
  Object.assign(env, extraEnv);
  env.NOTESAPP_DATA_DIR = dataDir;
  return electron.launch({ args: [APP_DIR], cwd: APP_DIR, env });
}

export async function launch(dataDir: string = freshDataDir(), extraEnv: Record<string, string> = {}): Promise<Running> {
  const app = await start(dataDir, extraEnv);
  const page = await app.firstWindow();
  const problems: string[] = [];
  const outside: string[] = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error') problems.push(`console: ${msg.text()}`);
  });
  page.on('pageerror', (err) => problems.push(`pageerror: ${err.message}`));
  page.on('request', (req) => {
    const url = req.url();
    if (!url.startsWith('file:') && !url.startsWith('data:') && !url.startsWith('blob:') && !url.startsWith('notesfile:')) outside.push(url);
  });
  await page.waitForLoadState('domcontentloaded');
  return { app, page, dataDir, problems, outside };
}

/** Closes the window the way a person does (the X button), so the save-before-close path runs. */
export async function closeApp(run: Running): Promise<void> {
  const exited = new Promise<void>((resolve) => run.app.process().once('exit', () => resolve()));
  await run.app.evaluate(({ BrowserWindow }) => {
    for (const w of BrowserWindow.getAllWindows()) w.close();
  });
  await exited;
}
