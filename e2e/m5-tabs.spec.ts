// Milestone M5: tabs in the window (keys, own history per tab, restored after a restart, one
// document for two tabs on one page) and several windows (read-only second window that follows the
// first; window size and place kept). Built app, throwaway data folder per test.
import { expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { closeApp, freshDataDir, launch, SHOTS_DIR, test } from './launch.ts';
import { newPage, readDb, saved } from './helpers.ts';

mkdirSync(SHOTS_DIR, { recursive: true });
const shot = (name: string): string => join(SHOTS_DIR, name);

const tabs = (page: Page) => page.getByTestId('tab');
const activeTitle = (page: Page) => page.locator('[data-testid="tab"][data-active="true"] [data-testid="tab-title"]');
const row = (page: Page, id: string) => page.locator(`[data-testid="tree-row"][data-page-id="${id}"]`);

async function shows(page: Page, title: string): Promise<void> {
  await expect(page.getByTestId('page-title')).toHaveValue(title);
}

test('tabs: keys, history per tab, one document for two tabs, restored after a restart', async () => {
  const dataDir = freshDataDir();
  let run = await launch(dataDir);
  let { page } = run;
  await expect(page.getByTestId('app')).toHaveAttribute('data-ready', 'true');
  await expect(tabs(page)).toHaveCount(1);

  const a = await newPage(page, 'Apples');
  await page.keyboard.type('Apple text.');
  await saved(page);
  const b = await newPage(page, 'Bananas');
  await page.keyboard.type('Banana text.');
  await saved(page);
  await expect(activeTitle(page)).toHaveText('Bananas');
  await expect(page).toHaveTitle('Bananas - Atuwa');

  // --- Ctrl+T: a new empty tab, shown at once ---
  await page.keyboard.press('Control+t');
  await expect(tabs(page)).toHaveCount(2);
  await expect(page.getByTestId('no-page')).toBeVisible();
  await row(page, a).click();
  await shows(page, 'Apples');
  await expect(activeTitle(page)).toHaveText('Apples');

  // --- Ctrl+click and middle-click in the sidebar open behind ---
  await row(page, b).click({ modifiers: ['ControlOrMeta'] });
  await expect(tabs(page)).toHaveCount(3);
  await shows(page, 'Apples');
  await row(page, a).click({ button: 'middle' });
  await expect(tabs(page)).toHaveCount(4);
  await expect(page.getByTestId('tab-title')).toHaveText(['Bananas', 'Apples', 'Apples', 'Bananas']);

  // --- Ctrl+1..9, Ctrl+Tab, Ctrl+Shift+Tab ---
  await page.keyboard.press('Control+1');
  await shows(page, 'Bananas');
  await page.keyboard.press('Control+Tab');
  await shows(page, 'Apples');
  await page.keyboard.press('Control+9');
  await shows(page, 'Bananas');
  await expect(tabs(page).nth(3)).toHaveAttribute('data-active', 'true');
  await page.keyboard.press('Control+Shift+Tab');
  await expect(tabs(page).nth(2)).toHaveAttribute('data-active', 'true');
  await shows(page, 'Apples');

  // --- two tabs on one page share one document: typed in one, seen in the other ---
  await page.locator('.bn-editor [data-content-type="paragraph"]').first().locator('.bn-inline-content').click();
  await page.keyboard.press('End');
  await page.keyboard.type(' More apples.');
  await page.keyboard.press('Control+2'); // the other tab on Apples: the page is saved before the switch
  await expect(tabs(page).nth(1)).toHaveAttribute('data-active', 'true');
  await expect(page.locator('.bn-editor')).toContainText('Apple text. More apples.');
  await expect(page.getByTestId('page-view')).toHaveCount(1); // one editor in the window
  await page.screenshot({ path: shot('S01-tabs.png') });

  // --- Ctrl+W closes the tab, not the window; Ctrl+Shift+T brings it back ---
  await page.keyboard.press('Control+w');
  await expect(tabs(page)).toHaveCount(3);
  expect(await run.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(1);
  await shows(page, 'Apples'); // the tab on its right
  await page.keyboard.press('Control+Shift+t');
  await expect(tabs(page)).toHaveCount(4);
  await expect(tabs(page).nth(2)).toHaveAttribute('data-active', 'true');
  // the close button closes that tab only
  await tabs(page).nth(3).hover();
  await tabs(page).nth(3).getByTestId('tab-close').click();
  await expect(tabs(page)).toHaveCount(3);

  // --- each tab keeps its own back and forward ---
  await page.keyboard.press('Control+1'); // the first tab: Apples -> Bananas so far
  await shows(page, 'Bananas');
  await row(page, a).click();
  await shows(page, 'Apples');
  await page.keyboard.press('Control+3');
  await shows(page, 'Apples');
  await page.keyboard.press('Alt+ArrowLeft'); // this tab came from the empty tab -> Apples: nothing before
  await shows(page, 'Apples');
  await page.keyboard.press('Control+1');
  await page.keyboard.press('Alt+ArrowLeft'); // the first tab went Bananas -> Apples
  await shows(page, 'Bananas');
  await page.keyboard.press('Alt+ArrowRight');
  await shows(page, 'Apples');
  await page.keyboard.press('Alt+ArrowLeft');
  await shows(page, 'Bananas');
  // leave the second tab active
  await page.keyboard.press('Control+2');
  await expect(tabs(page).nth(1)).toHaveAttribute('data-active', 'true');
  const before = await page.getByTestId('tab-title').allTextContents();

  await closeApp(run);
  expect(run.problems).toEqual([]);
  const stored = readDb<{ n: number }>(dataDir, 'select count(*) as n from tabs');
  expect(stored[0]!.n).toBe(3);

  // --- restart: the same tabs, the same active one, and the stored history ---
  run = await launch(dataDir);
  page = run.page;
  await expect(page.getByTestId('app')).toHaveAttribute('data-ready', 'true');
  await expect(page.getByTestId('tab-title')).toHaveText(before);
  await expect(tabs(page).nth(1)).toHaveAttribute('data-active', 'true');
  await page.keyboard.press('Control+1');
  await shows(page, 'Bananas');
  await page.keyboard.press('Alt+ArrowRight'); // forward history survived the restart
  await shows(page, 'Apples');
  await closeApp(run);
  expect(run.problems).toEqual([]);
});

test('several windows: the second window shows a page read-only and follows the first; size is kept', async () => {
  const dataDir = freshDataDir();
  let run = await launch(dataDir);
  let { page } = run;
  await expect(page.getByTestId('app')).toHaveAttribute('data-ready', 'true');
  const a = await newPage(page, 'Shared');
  await page.keyboard.type('First line.');
  await saved(page);

  // --- "Open in new window" from the row menu ---
  const opened = run.app.waitForEvent('window');
  await row(page, a).getByTestId('tree-row-menu').click();
  await page.locator('[data-testid="row-menu"] [data-item="newWindow"]').click();
  const second = await opened;
  await second.waitForLoadState('domcontentloaded');
  second.on('pageerror', (err) => run.problems.push(`second: ${err.message}`));
  await expect(second.getByTestId('app')).toHaveAttribute('data-ready', 'true');
  await shows(second, 'Shared');
  await expect(second.getByTestId('foreign-note')).toBeVisible();
  await expect(second.locator('.bn-editor')).toHaveAttribute('contenteditable', 'false');
  await expect(second.getByTestId('page-title')).toHaveJSProperty('readOnly', true);
  await expect(page.getByTestId('foreign-note')).toHaveCount(0);
  await second.screenshot({ path: shot('S01-second-window.png') });

  // --- the first window writes; the second follows ---
  await page.locator('.bn-editor [data-content-type="paragraph"]').first().locator('.bn-inline-content').click();
  await page.keyboard.press('End');
  await page.keyboard.type(' Added in the first window.');
  await saved(page);
  await expect(second.locator('.bn-editor')).toContainText('First line. Added in the first window.');

  // --- window size and place are stored and restored ---
  // the second window is closed first, so it leaves the stored session
  await second.evaluate(() => window.close());
  await expect.poll(() => run.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(1);
  expect(readDb<{ n: number }>(dataDir, 'select count(*) as n from windows')[0]!.n).toBe(1);
  await closeApp(run);

  run = await launch(dataDir);
  page = run.page;
  await expect(page.getByTestId('app')).toHaveAttribute('data-ready', 'true');
  expect(await run.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(1);
  await run.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setBounds({ x: 120, y: 90, width: 1000, height: 700 }));
  // a small screen (or a Mac's menu bar) may allow less than was asked: what the window got is what is kept
  await page.waitForTimeout(300);
  const got = await run.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.getNormalBounds());
  if (process.platform === 'win32') expect(got).toEqual({ x: 120, y: 90, width: 1000, height: 700 });
  // the sidebar width is per window and is kept too
  await page.getByTestId('sidebar-resize').focus();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  const width = Number(await page.getByTestId('sidebar-resize').getAttribute('aria-valuenow'));
  await page.waitForTimeout(800); // the move is stored 400 ms after it ends
  await closeApp(run);
  const rows = readDb<{ bounds: string; sidebar_width: number }>(dataDir, 'select bounds, sidebar_width from windows');
  expect(rows.length).toBe(1);
  expect(JSON.parse(rows[0]!.bounds)).toMatchObject(got);
  expect(rows[0]!.sidebar_width).toBe(width);

  run = await launch(dataDir);
  page = run.page;
  await expect(page.getByTestId('app')).toHaveAttribute('data-ready', 'true');
  const bounds = await run.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.getBounds());
  expect(bounds).toMatchObject({ x: 120, y: 90, width: 1000, height: 700 });
  await expect(page.getByTestId('sidebar-resize')).toHaveAttribute('aria-valuenow', String(width));
  await closeApp(run);
  expect(run.problems).toEqual([]);
});
