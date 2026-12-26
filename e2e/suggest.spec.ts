// The "@" and "/" lists with keys that come faster than the list.
import { expect } from '@playwright/test';
import { closeApp, freshDataDir, launch, test } from './launch.ts';
import { newPage, readDb, saved } from './helpers.ts';

test('a quick Enter after "@" or "/" takes the item for the letters typed, not an older one', async () => {
  const dataDir = freshDataDir();
  const run = await launch(dataDir);
  const { page } = run;
  await newPage(page, 'Child');
  const pid = await newPage(page, 'Quick');
  // the list for the letters comes late, as on a slow computer
  await run.app.evaluate(({ ipcMain }) => {
    const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...a: unknown[]) => unknown> })._invokeHandlers;
    for (const [name, handler] of handlers)
      handlers.set(name, async (...a) => {
        if (a[1] === 'page.suggest') await new Promise((r) => setTimeout(r, 150));
        return handler(...a);
      });
  });
  const menu = page.locator('.bn-suggestion-menu');
  await page.keyboard.type('See @');
  await expect(menu).toContainText('Today'); // the list before any letter: today comes first
  await page.keyboard.type('Chi');
  await page.keyboard.press('Enter');
  await page.keyboard.type('for more');
  await expect(page.getByTestId('page-mention')).toHaveText('Child');
  await expect(menu).toHaveCount(0);

  // no list at all yet, and Enter twice
  await page.keyboard.press('Enter');
  await page.keyboard.type('And @chil');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Enter');
  await page.keyboard.type('/quote');
  await page.keyboard.press('Enter');
  await page.keyboard.type('Said');
  await expect(page.getByTestId('page-mention')).toHaveCount(2);
  // a mention is stored as a link, not as text
  await expect.poll(() => readDb<{ plain_text: string; type: string }>(dataDir, 'select type, plain_text from blocks where page_id = ? order by position', pid).filter((b) => b.plain_text !== '').map((b) => `${b.type}: ${b.plain_text}`))
    .toEqual(['paragraph: See  for more', 'paragraph: And  ', 'quote: Said']);
  await saved(page);
  await closeApp(run);
  expect(run.problems).toEqual([]);
});
