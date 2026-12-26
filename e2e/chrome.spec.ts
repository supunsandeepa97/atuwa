// The window's own chrome: the caption strip Windows draws (minimise, maximise, close) must dim with
// the page while a dialog is open, in both themes; and an empty tab must not show a scrollbar.
import { expect, test } from '@playwright/test';
import { closeApp, launch } from './launch.ts';

test('caption strip dims with every dialog and comes back; an empty tab has no scrollbar', async () => {
  const run = await launch();
  const { page } = run;
  await expect(page.getByTestId('no-page')).toBeVisible();
  const strip = () => page.evaluate(() => document.documentElement.dataset.captionStrip ?? '');

  // the logo sits at the left of the tab strip, before the first tab, and is part of the drag area
  const logo = page.getByTestId('strip-logo');
  await expect(logo.getByTestId('brand-icon')).toBeVisible();
  const [logoBox, tabBox] = [await logo.boundingBox(), await page.getByTestId('tab-list').boundingBox()];
  expect(logoBox!.x + logoBox!.width).toBeLessThanOrEqual(tabBox!.x);
  expect(await logo.evaluate((el) => getComputedStyle(el).getPropertyValue('-webkit-app-region'))).not.toBe('no-drag');

  // empty tab: nothing to scroll
  const main = page.locator('main');
  expect(await main.evaluate((el) => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(0);

  // Settings over the scrim: the strip takes surface + scrim (light theme)
  await expect.poll(strip).toBe('');
  await page.keyboard.press('Control+,');
  await expect(page.getByRole('dialog')).toBeVisible();
  await expect.poll(strip).toBe('#a5a7ac');
  // switching to dark while the dialog is open keeps the strip dimmed, in the dark colours
  await page.getByRole('radio', { name: 'Dark' }).click();
  const dark = await page.evaluate(() => window.notes.invoke('window.dim', { on: true }));
  expect(dark.ok && dark.value.color).toBe('#0d0e11');
  await page.getByRole('radio', { name: 'Light' }).click();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect.poll(strip).toBe('');
  const plain = await page.evaluate(() => window.notes.invoke('window.dim', { on: false }));
  expect(plain.ok && plain.value.color).toBe('#f5f6f8');

  // the search window dims it too, and closing gives it back
  await page.keyboard.press('Control+p');
  await expect.poll(strip).toBe('#a5a7ac');
  await page.keyboard.press('Escape');
  await expect.poll(strip).toBe('');

  expect(run.problems).toEqual([]);
  await closeApp(run);
});
