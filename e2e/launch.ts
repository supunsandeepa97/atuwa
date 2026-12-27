// Starts the built app on its own throwaway data folder. No test ever touches
// Roaming\NotesApp (the real data) or Roaming\NotesApp-dev (the developer's data).
import { spawnSync } from 'node:child_process';
import { _electron as electron, test as base } from '@playwright/test';
import type { ElectronApplication, Page } from '@playwright/test';
import { mkdtempSync, writeFileSync } from 'node:fs';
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

/** The apps the running test started, for the pictures taken when it fails. */
const started = new Set<ElectronApplication>();
const said: string[] = [];

/** The test function of every spec: when a test fails, a picture and the text of each window are kept. */
export const test = base.extend<{ evidence: void }>({
  evidence: [
    async ({}, use, info) => {
      started.clear();
      said.length = 0;
      await use();
      if (info.status === info.expectedStatus) return;
      let n = 0;
      if (said.length > 0) console.log(`errors in the window:\n${said.slice(0, 20).join('\n').slice(0, 4000)}`);
      for (const app of started) {
        let child: ReturnType<ElectronApplication['process']>;
        try {
          child = app.process();
        } catch {
          continue; // closed by the test already
        }
        if (child.exitCode !== null) continue;
        const soon = <T>(job: Promise<T>): Promise<T | null> => Promise.race([job.catch(() => null), new Promise<null>((r) => setTimeout(() => r(null), 5000))]);
        for (const page of app.windows()) {
          n += 1;
          await soon(page.screenshot({ path: info.outputPath(`window-${n}.png`) }));
          const text = await soon(page.evaluate(() => `focus: ${document.activeElement?.outerHTML.slice(0, 300)}\n\n${document.body.innerText}`));
          writeFileSync(info.outputPath(`window-${n}.txt`), text ?? 'the window did not answer');
        }
        // a question on screen would keep it, and the next tests, waiting. With its helpers: the
        // process Playwright started may be a shell around the app.
        if (process.platform === 'win32' && child.pid !== undefined) spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F']);
        else child.kill();
      }
    },
    { auto: true },
  ],
});

/** The first picture of a window on a virtual Linux screen can come before the window is drawn: ask again. */
function patientPictures(page: Page): void {
  const take = page.screenshot.bind(page);
  page.screenshot = async (options) => {
    for (let i = 0; i < 5; i += 1) {
      try {
        return await take(options);
      } catch (err) {
        if (!String(err).includes('Unable to capture screenshot')) throw err;
        await new Promise((r) => setTimeout(r, 1000));
      }
    }
    return take(options);
  };
}

/**
 * The specs name the keys of Windows and Linux. On a Mac the same thing is done with other keys:
 * Command for Ctrl, Command with an arrow for Home and End in a text, and a bracket for back and forward.
 */
function macKeys(page: Page): void {
  const press = page.keyboard.press.bind(page.keyboard);
  const inText: Record<string, string> = {
    Home: 'Meta+ArrowLeft', End: 'Meta+ArrowRight', 'Shift+Home': 'Shift+Meta+ArrowLeft', 'Shift+End': 'Shift+Meta+ArrowRight',
    'Control+Home': 'Meta+ArrowUp', 'Control+End': 'Meta+ArrowDown',
  };
  const other: Record<string, string> = { 'Alt+ArrowLeft': 'Meta+BracketLeft', 'Alt+ArrowRight': 'Meta+BracketRight', 'Control+y': 'Shift+Meta+z' };
  page.keyboard.press = async (key, options) => {
    if (inText[key] !== undefined) {
      const typing = await page.evaluate(() => {
        const el = document.activeElement as HTMLElement | null;
        return el !== null && (el.isContentEditable || el.tagName === 'INPUT' || el.tagName === 'TEXTAREA');
      });
      return press(typing ? inText[key]! : key, options);
    }
    return press(other[key] ?? (key.endsWith('+Tab') ? key : key.replace('Control+', 'Meta+')), options);
  };
}

/**
 * Starts the app process on a data folder, without waiting for a window. `extraEnv` adds test-only
 * switches (NOTESAPP_GDRIVE_TEST_SERVER: the fake Google of e2e\gdrive.spec.ts).
 */
export async function start(dataDir: string, extraEnv: Record<string, string> = {}, switches: string[] = []): Promise<ElectronApplication> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && k !== 'ELECTRON_RUN_AS_NODE' && k !== 'NOTESAPP_GDRIVE_TEST_SERVER' && k !== 'NOTESAPP_UPDATE_TEST_SERVER') env[k] = v;
  // no test asks the real GitHub for a newer version (nothing listens on this port)
  env.NOTESAPP_UPDATE_TEST_SERVER = 'http://127.0.0.1:9';
  Object.assign(env, extraEnv);
  env.NOTESAPP_DATA_DIR = dataDir;
  const app = await electron.launch({ args: [...switches, APP_DIR], cwd: APP_DIR, env });
  started.add(app);
  if (process.platform === 'linux') {
    app.windows().forEach(patientPictures);
    app.on('window', patientPictures);
  }
  if (process.platform === 'darwin') {
    app.windows().forEach(macKeys);
    app.on('window', macKeys);
  }
  return app;
}

export async function launch(dataDir: string = freshDataDir(), extraEnv: Record<string, string> = {}, switches: string[] = []): Promise<Running> {
  const app = await start(dataDir, extraEnv, switches);
  const page = await app.firstWindow();
  const problems: string[] = [];
  const outside: string[] = [];
  page.on('console', (msg) => {
    if (msg.type() !== 'error') return;
    problems.push(`console: ${msg.text()}`);
    said.push(msg.text());
  });
  page.on('pageerror', (err) => {
    problems.push(`pageerror: ${err.message}`);
    said.push(String(err.stack ?? err.message));
  });
  page.on('request', (req) => {
    const url = req.url();
    if (!url.startsWith('file:') && !url.startsWith('data:') && !url.startsWith('blob:') && !url.startsWith('notesfile:')) outside.push(url);
  });
  await page.waitForLoadState('domcontentloaded');
  return { app, page, dataDir, problems, outside };
}

/** Answers the app's own question boxes from now on; gives back what they asked. */
export async function answerBoxes(run: Running, button: number): Promise<() => Promise<string[]>> {
  await run.app.evaluate(({ dialog }, response) => {
    const asked: string[] = [];
    (globalThis as { asked?: string[] }).asked = asked;
    dialog.showMessageBox = (async (_w: unknown, o: { message: string }) => {
      asked.push(o.message);
      return { response, checkboxChecked: false };
    }) as never;
  }, button);
  return () => run.app.evaluate(() => (globalThis as { asked?: string[] }).asked ?? []);
}

/** Closes the window the way a person does (the X button), so the save-before-close path runs. */
export async function closeApp(run: Running): Promise<void> {
  const exited = new Promise<void>((resolve) => run.app.process().once('exit', () => resolve()));
  await run.app.evaluate(({ BrowserWindow }) => {
    for (const w of BrowserWindow.getAllWindows()) w.close();
  });
  await exited;
}
