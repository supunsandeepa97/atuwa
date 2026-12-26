// Milestone M5: the settings window (colour scheme, reading text size, window zoom, start-up,
// search index, About) and backups with restore. Built app, throwaway data folder per test.
import { expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { APP_DIR, closeApp, freshDataDir, launch, SHOTS_DIR, test } from './launch.ts';
import { newPage, saved } from './helpers.ts';

mkdirSync(SHOTS_DIR, { recursive: true });
const shot = (name: string): string => join(SHOTS_DIR, name);

const bg = (page: Page, testId: string) => page.getByTestId(testId).evaluate((el) => getComputedStyle(el).backgroundColor);

async function openSettings(page: Page, section?: string): Promise<void> {
  await page.keyboard.press('Control+Comma');
  await expect(page.getByTestId('settings')).toBeVisible();
  if (section) await page.getByTestId(`settings-section-${section}`).click();
}

function titlesIn(file: string): string[] {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    return (db.prepare('select title from pages order by title').all() as { title: string }[]).map((r) => r.title);
  } finally {
    db.close();
  }
}

test('settings: dark mode, text size, zoom, start-up, search index, about', async () => {
  const dataDir = freshDataDir();
  let run = await launch(dataDir);
  let { page } = run;
  await expect(page.getByTestId('app')).toHaveAttribute('data-ready', 'true');

  await newPage(page, 'Reading');
  await page.keyboard.type('Some text to read in the evening.');
  await saved(page);

  // light by default
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  expect(await bg(page, 'app')).toBe('rgb(255, 255, 255)');

  // the sidebar entry opens it too
  await page.getByTestId('open-settings').click();
  await expect(page.getByTestId('settings')).toBeVisible();
  await page.screenshot({ path: shot('S15-light.png') });
  await page.getByTestId('settings-close').click();
  await expect(page.getByTestId('settings')).toHaveCount(0);

  // --- dark: applied at once, stored, and kept after a restart ---
  await openSettings(page);
  await page.getByTestId('theme-control').locator('[data-value="dark"]').click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  expect(await bg(page, 'app')).toBe('rgb(22, 24, 29)'); // --tk-bg in dark
  expect(await bg(page, 'sidebar')).toBe('rgb(28, 31, 37)'); // --tk-surface in dark
  await page.screenshot({ path: shot('S15-dark.png') });
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('settings')).toHaveCount(0);
  await page.screenshot({ path: shot('S01-dark.png') });

  // --- reading text size: page text grows, the sidebar does not ---
  const editorSize = () => page.locator('.bn-editor').first().evaluate((el) => getComputedStyle(el).fontSize);
  const sidebarSize = () => page.getByTestId('tree-row').first().evaluate((el) => getComputedStyle(el).fontSize);
  expect(await editorSize()).toBe('16px');
  const sidebarBefore = await sidebarSize();
  await openSettings(page);
  await page.getByTestId('text-size-control').locator('[data-value="large"]').click();
  await page.keyboard.press('Escape');
  expect(await editorSize()).toBe('18px');
  expect(await page.getByTestId('page-title').evaluate((el) => getComputedStyle(el).fontSize)).toBe('45px');
  expect(await sidebarSize()).toBe(sidebarBefore);

  // --- window zoom: Ctrl+plus, Ctrl+minus, Ctrl+0; separate from the text size ---
  const zoom = () => run.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.webContents.getZoomFactor());
  await page.keyboard.press('Control+Equal');
  await expect.poll(zoom).toBeCloseTo(1.1, 2);
  await page.keyboard.press('Control+Equal');
  await expect.poll(zoom).toBeCloseTo(1.25, 2);
  await page.keyboard.press('Control+Minus');
  await expect.poll(zoom).toBeCloseTo(1.1, 2);
  await page.keyboard.press('Control+0');
  await expect.poll(zoom).toBeCloseTo(1, 2);
  expect(await editorSize()).toBe('18px');

  // --- search index and About ---
  await openSettings(page, 'search');
  await page.getByTestId('rebuild-search').click();
  await expect(page.getByTestId('rebuild-done')).toBeVisible();
  await page.getByTestId('settings-section-about').click();
  await expect(page.getByTestId('about-data-dir')).toHaveText(dataDir);
  await expect(page.getByTestId('about-version')).toHaveText((JSON.parse(readFileSync(join(APP_DIR, 'package.json'), 'utf8')) as { version: string }).version);
  await expect(page.getByTestId('about-db-size')).toContainText('KB');
  await page.screenshot({ path: shot('S15-about.png') });

  // --- start-up: Home ---
  await page.getByTestId('settings-section-startup').click();
  await page.getByTestId('startup-control').locator('[data-value="home"]').click();
  await expect(page.getByTestId('startup-control').locator('[data-value="home"]')).toHaveAttribute('aria-checked', 'true');
  await page.keyboard.press('Escape');

  await closeApp(run);
  expect(run.problems).toEqual([]);
  expect(run.outside).toEqual([]);

  run = await launch(dataDir);
  page = run.page;
  await expect(page.getByTestId('app')).toHaveAttribute('data-ready', 'true');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await expect(page.locator('html')).toHaveAttribute('data-text-size', 'large');
  expect(await bg(page, 'app')).toBe('rgb(22, 24, 29)');
  // start-up set to Home: Home is shown, not the page that was open
  await expect(page.getByTestId('tab').first()).toHaveAttribute('data-place', '#home');
  await expect(page.getByTestId('page-view')).toHaveCount(0);

  // "Same as Windows" follows the system scheme
  await openSettings(page);
  await page.getByTestId('theme-control').locator('[data-value="system"]').click();
  await page.emulateMedia({ colorScheme: 'light' });
  expect(await bg(page, 'app')).toBe('rgb(255, 255, 255)');
  await page.emulateMedia({ colorScheme: 'dark' });
  expect(await bg(page, 'app')).toBe('rgb(22, 24, 29)');
  await page.getByTestId('theme-control').locator('[data-value="light"]').click();
  await closeApp(run);
  expect(run.problems).toEqual([]);
});

test('backups: back up now, restore with a confirmation, a damaged backup is refused', async () => {
  const dataDir = freshDataDir();
  const run = await launch(dataDir);
  const { page } = run;
  await expect(page.getByTestId('app')).toHaveAttribute('data-ready', 'true');

  await newPage(page, 'Alpha');
  await page.keyboard.type('Written before the backup.');
  await saved(page);

  await openSettings(page, 'backups');
  const rows = page.getByTestId('backup-row');
  await expect(rows).toHaveCount(1); // the start-of-day backup is already there (wait for the list)
  const before = await rows.count();
  await page.getByTestId('backup-now').click();
  await expect(rows).toHaveCount(before + 1);
  const chosen = (await rows.first().getAttribute('data-name')) ?? '';
  expect(titlesIn(join(dataDir, 'backups', chosen))).toEqual(['Alpha']);
  await page.keyboard.press('Escape');

  // written after the backup: the restore takes it away, the safety backup keeps it
  await newPage(page, 'Beta');
  await page.keyboard.type('Written after the backup.');
  await saved(page);
  await expect(page.getByTestId('tree-row')).toHaveCount(2);

  // --- restore: confirmation first; Cancel does nothing ---
  await openSettings(page, 'backups');
  await page.locator(`[data-testid="backup-row"][data-name="${chosen}"]`).getByTestId('backup-restore').click();
  await expect(page.getByTestId('confirm-dialog')).toBeVisible();
  await expect(page.getByTestId('confirm-dialog')).toContainText('fresh backup');
  await page.screenshot({ path: shot('S15-restore-confirm.png') });
  await page.getByTestId('confirm-cancel').click();
  await expect(page.getByTestId('confirm-dialog')).toHaveCount(0);
  await page.locator(`[data-testid="backup-row"][data-name="${chosen}"]`).getByTestId('backup-restore').click();
  await page.getByTestId('confirm-ok').click();

  // the window reloads on the restored data
  await expect(page.getByTestId('app')).toHaveAttribute('data-ready', 'true');
  await expect(page.getByTestId('tree-row')).toHaveCount(1);
  await expect(page.getByTestId('tree-row')).toHaveText(['Alpha']);
  expect(titlesIn(join(dataDir, 'notes.db'))).toEqual(['Alpha']);
  // a fresh backup of the data as it was just before the restore holds Beta
  const backups = readdirSync(join(dataDir, 'backups')).filter((f) => /^notes-.*\.db$/.test(f)).sort();
  expect(backups.length).toBe(before + 2);
  const newest = backups[backups.length - 1]!;
  expect(titlesIn(join(dataDir, 'backups', newest))).toEqual(['Alpha', 'Beta']);

  // the app still works on the restored file: write and save
  await page.getByTestId('tree-row').first().click();
  await expect(page.getByTestId('page-title')).toHaveValue('Alpha');
  await page.locator('.bn-editor [data-content-type="paragraph"]').first().locator('.bn-inline-content').click();
  await page.keyboard.press('End');
  await page.keyboard.type(' And after the restore.');
  await saved(page);

  // --- a damaged file named like a backup: refused, current data untouched ---
  writeFileSync(join(dataDir, 'backups', 'notes-20991231-235959.db'), 'not a database '.repeat(400));
  await openSettings(page, 'backups');
  const bad = page.locator('[data-testid="backup-row"][data-name="notes-20991231-235959.db"]');
  await expect(bad).toBeVisible();
  await bad.getByTestId('backup-restore').click();
  await page.getByTestId('confirm-ok').click();
  await expect(page.getByTestId('backup-error')).toContainText('could not be restored');
  await expect(page.getByTestId('tree-row')).toHaveText(['Alpha']);
  await page.keyboard.press('Escape');

  await closeApp(run);
  const db = new DatabaseSync(join(dataDir, 'notes.db'), { readOnly: true });
  try {
    const text = (db.prepare("select group_concat(plain_text, ' ') as t from blocks").get() as { t: string }).t;
    expect(text).toContain('And after the restore.');
    expect(text).not.toContain('Written after the backup.');
  } finally {
    db.close();
  }
  expect(run.problems).toEqual([]);
});
