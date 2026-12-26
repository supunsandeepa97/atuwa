// Second bug hunt (30 Nov 2026): one regression test per defect fixed.
import { expect } from '@playwright/test';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { closeApp, freshDataDir, launch, answerBoxes, test } from './launch.ts';
import { newPage, readDb, saved } from './helpers.ts';

const texts = (dataDir: string, pageId: string) =>
  readDb<{ plain_text: string }>(dataDir, 'select plain_text from blocks where page_id = ? order by position', pageId).map((r) => r.plain_text);

test('H1 H2 keys typed after Escape, or after the search window closes over a ticked to-do, reach the page', async () => {
  const dataDir = freshDataDir();
  const run = await launch(dataDir);
  const { page } = run;
  const pid = await newPage(page, 'Keys');

  // H1: Escape in the editor (no menu open) used to leave nothing focused; the next keys were lost
  await page.keyboard.type('One');
  await page.keyboard.press('Escape');
  await page.keyboard.type('Two');
  await saved(page);
  expect(texts(dataDir, pid)).toEqual(['OneTwo']);

  // H2: tick a to-do by mouse, open and close the search window: the editor had focus but no caret
  await page.keyboard.press('Enter');
  await page.keyboard.type('[] task');
  await page.locator('.bn-editor input[type="checkbox"]').first().click();
  await page.keyboard.press('Control+p');
  await expect(page.getByTestId('search-dialog')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('search-dialog')).toHaveCount(0);
  await page.keyboard.type('Kept');
  await saved(page);
  expect(texts(dataDir, pid).join('|')).toContain('Kept');
  await closeApp(run);
});

test('H3 H4 tabs use the room they have; a tab on a page deleted for good says so', async () => {
  const dataDir = freshDataDir();
  const run = await launch(dataDir);
  const { page } = run;
  await newPage(page, 'Alpha');
  await page.keyboard.press('Control+t');
  await expect(page.getByTestId('tab')).toHaveCount(2);
  const pid = await newPage(page, 'A long second title');
  await saved(page);
  const widths = await page.getByTestId('tab').evaluateAll((els) => els.map((e) => e.getBoundingClientRect().width));
  for (const w of widths) expect(w).toBeGreaterThan(180); // max width 220 px, min 96 px
  await expect(page.getByTestId('tab-title').nth(1)).toHaveText('A long second title');
  const fits = await page.getByTestId('tab-title').nth(1).evaluate((el) => el.scrollWidth <= el.clientWidth);
  expect(fits).toBe(true);
  // the "+" button sits right after the last tab and the drag area stays to its right
  const plus = (await page.getByTestId('new-tab').boundingBox())!;
  const last = (await page.getByTestId('tab').nth(1).boundingBox())!;
  expect(plus.x).toBeGreaterThanOrEqual(last.x + last.width);
  expect(plus.x - (last.x + last.width)).toBeLessThan(16);

  // 30 tabs: they shrink to their minimum, the strip scrolls, the "+" stays on screen
  for (let i = 0; i < 28; i++) await page.keyboard.press('Control+t');
  await expect(page.getByTestId('tab')).toHaveCount(30);
  const plus30 = (await page.getByTestId('new-tab').boundingBox())!;
  const win = page.viewportSize() ?? { width: 1200, height: 800 };
  expect(plus30.x + plus30.width).toBeLessThan(win.width);
  for (let i = 0; i < 28; i++) await page.keyboard.press('Control+w');
  await expect(page.getByTestId('tab')).toHaveCount(2);

  // H4: page deleted for good from another tab
  await page.getByTestId('tab').nth(0).getByRole('tab').click();
  const res = await page.evaluate((id) => window.notes.invoke('page.trash', { pageId: id }), pid);
  expect(res.ok).toBe(true);
  const gone = await page.evaluate((id) => window.notes.invoke('page.deleteForever', { pageId: id }), pid);
  expect(gone.ok).toBe(true);
  await expect(page.getByTestId('tab-title').nth(1)).toHaveText('Page deleted');
  await closeApp(run);
});

test('H5 a save refused because the page was locked elsewhere makes the editor read-only and says why', async () => {
  const dataDir = freshDataDir();
  const run = await launch(dataDir);
  const { page } = run;
  const pid = await newPage(page, 'Locked later');
  await page.keyboard.type('First words');
  await saved(page);
  // another window locks the page (the window that saves is not told about its own change)
  const res = await page.evaluate((id) => window.notes.invoke('page.update', { pageId: id, isLocked: true }), pid);
  expect(res.ok).toBe(true);
  await page.keyboard.type(' more');
  await expect(page.getByTestId('save-failed')).toBeVisible();
  await expect(page.getByTestId('save-failed')).toContainText('read-only here now');
  await expect(page.getByTestId('save-failed')).not.toContainText('tries again');
  await expect(page.locator('.bn-editor')).toHaveAttribute('contenteditable', 'false');
  // the words typed before the refusal stay on screen to be copied
  await expect(page.locator('.bn-editor')).toContainText('First words more');
  await answerBoxes(run, 1); // "Close anyway"
  await closeApp(run);
});

test('H6 typing not yet saved is in the safety backup made before a restore', async () => {
  const dataDir = freshDataDir();
  const run = await launch(dataDir);
  const { page } = run;
  const pid = await newPage(page, 'Before restore');
  await page.keyboard.type('Saved line');
  await saved(page);
  // make a backup to restore, then type again and restore at once (inside the 500 ms quiet time)
  await page.keyboard.press('Control+Comma');
  await page.getByTestId('settings-section-backups').click();
  const list = page.getByTestId('backup-row');
  await expect(list).toHaveCount(1);
  await page.getByTestId('backup-now').click();
  await expect(list).toHaveCount(2);
  const chosen = (await list.first().getAttribute('data-name')) ?? '';
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('settings')).toHaveCount(0);
  await page.locator('.bn-editor .bn-inline-content').first().click();
  await page.keyboard.press('End');
  await page.waitForTimeout(1100); // backup names are to the second
  await page.keyboard.type(' and late words');
  await page.keyboard.press('Control+Comma');
  await page.getByTestId('settings-section-backups').click();
  await page.locator(`[data-testid="backup-row"][data-name="${chosen}"]`).getByTestId('backup-restore').click();
  await page.getByTestId('confirm-ok').click();
  await expect(page.getByTestId('app')).toHaveAttribute('data-ready', 'true');
  await expect(page.getByTestId('tree-row')).toHaveCount(1);
  // the newest backup is the safety copy made just before the restore; it holds the late words
  const dir = join(dataDir, 'backups');
  const names = readdirSync(dir).filter((f) => /^notes-.*\.db$/.test(f)).sort();
  expect(names.length).toBe(3);
  const db = new DatabaseSync(join(dir, names[names.length - 1]!), { readOnly: true });
  const rows = db.prepare('select plain_text from blocks where page_id = ?').all(pid) as { plain_text: string }[];
  db.close();
  expect(rows.map((r) => r.plain_text).join('|')).toContain('Saved line and late words');
  await closeApp(run);
});

test('H7 in dark mode the slash menu uses the dark colour scheme (dark scrollbar)', async () => {
  const run = await launch(freshDataDir());
  const { page } = run;
  await page.evaluate(() => window.notes.invoke('settings.set', { key: 'appearance.theme', value: 'dark' }));
  await page.reload();
  await expect(page.getByTestId('app')).toHaveAttribute('data-ready', 'true');
  await newPage(page, 'Dark menu');
  await page.keyboard.type('/');
  await expect(page.locator('.bn-suggestion-menu')).toBeVisible();
  expect(await page.locator('.bn-suggestion-menu').evaluate((el) => getComputedStyle(el).colorScheme)).toBe('dark');
  await page.keyboard.press('Escape');
  await closeApp(run);
});
