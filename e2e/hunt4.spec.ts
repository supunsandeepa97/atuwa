// Fourth bug hunt (30 Nov 2026): one regression test per defect fixed.
import { expect, test } from '@playwright/test';
import { closeApp, freshDataDir, launch } from './launch.ts';
import { newPage, readDb, saved } from './helpers.ts';

const texts = (dataDir: string, pageId: string) =>
  readDb<{ plain_text: string }>(dataDir, 'select plain_text from blocks where page_id = ? order by position', pageId).map((r) => r.plain_text);

test('F1 F2 F3 after a button outside the page (Trash, a tab, "+") or Space after a clicked button, typing reaches the page', async () => {
  const dataDir = freshDataDir();
  const run = await launch(dataDir);
  const { page } = run;
  const pid = await newPage(page, 'Words');
  await page.keyboard.type('Start');
  await saved(page);

  // F1: the Trash panel closed with Escape gives focus back to the sidebar's Trash button
  await page.getByTestId('open-trash').click();
  await expect(page.getByTestId('trash-panel')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('trash-panel')).toHaveCount(0);
  await expect(page.getByTestId('open-trash')).toBeFocused();
  await page.keyboard.type('-one'); // a letter first: focus came back by the keyboard, so Space would still press the button
  await expect(page.getByTestId('trash-panel')).toHaveCount(0); // the letters did not open it again
  await saved(page);
  expect(texts(dataDir, pid)[0]).toBe('Start-one');

  // F2: a click on the page's own tab leaves focus on the tab
  await page.getByTestId('tab').first().click();
  await page.keyboard.type(' two');
  await saved(page);
  expect(texts(dataDir, pid)[0]).toBe('Start-one two');

  // F3: Space after a button clicked by mouse inside the page (the star) pressed it again
  await page.getByTestId('page-star').click();
  await page.keyboard.type(' three');
  await saved(page);
  expect(texts(dataDir, pid)[0]).toBe('Start-one two three');
  const fav = readDb<{ favourite: number }>(dataDir, 'select * from pages where id = ?', pid)[0] as unknown as Record<string, unknown>;
  expect(JSON.stringify(fav)).toMatch(/"(is_)?fav[a-z_]*":1/);

  await closeApp(run);
});

test('F8 in dark mode the slash menu icon tiles and shortcut badges are dark, not white boxes (second hunt H9)', async () => {
  const run = await launch(freshDataDir());
  const { page } = run;
  await page.evaluate(() => window.notes.invoke('settings.set', { key: 'appearance.theme', value: 'dark' }));
  await page.reload();
  await expect(page.getByTestId('app')).toHaveAttribute('data-ready', 'true');
  await newPage(page, 'Dark tiles');
  await page.keyboard.type('/');
  await expect(page.locator('.bn-suggestion-menu')).toBeVisible();
  const lightness = (css: string): number => {
    const m = css.match(/\d+(\.\d+)?/g)?.map(Number) ?? [255, 255, 255];
    return ((m[0] ?? 0) + (m[1] ?? 0) + (m[2] ?? 0)) / 3;
  };
  const tile = page.locator('.bn-suggestion-menu .bn-mt-suggestion-menu-item-section[data-position="left"]').first();
  expect(lightness(await tile.evaluate((el) => getComputedStyle(el).backgroundColor))).toBeLessThan(100);
  const badge = page.locator('.bn-suggestion-menu .mantine-Badge-root').first();
  if ((await badge.count()) > 0) expect(lightness(await badge.evaluate((el) => getComputedStyle(el).backgroundColor))).toBeLessThan(100);
  await page.keyboard.press('Escape');
  await closeApp(run);
});
