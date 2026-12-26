// Keys typed while a page is still loading used to be lost (found while preparing 0.1.0: a word typed
// straight after opening a search result went missing now and then). Loading is slowed down here so
// that the keys always arrive before the editor.
import { expect, test } from '@playwright/test';
import { closeApp, freshDataDir, launch } from './launch.ts';
import { newPage, readDb, saved } from './helpers.ts';

for (const how of ['search', 'sidebar'] as const) {
  test(`keys typed while a page loads reach it (opened from the ${how})`, async () => {
    const dataDir = freshDataDir();
    const run = await launch(dataDir);
    const { page } = run;
    const notes = await newPage(page, 'Notes');
    await page.keyboard.type('Battery plan');
    await saved(page);
    const other = await newPage(page, 'Elsewhere');
    await page.keyboard.type('Other words');
    await saved(page);
    const texts = (id: string): string[] =>
      readDb<{ t: string }>(dataDir, 'select plain_text as t from blocks where page_id = ? order by position', id).map((r) => r.t);

    // page.get answers 500 ms late from here on
    await run.app.evaluate(({ ipcMain }) => {
      type Handler = (...args: unknown[]) => unknown;
      const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, Handler> })._invokeHandlers;
      const handler = handlers.get('notes:cmd')!;
      handlers.set('notes:cmd', async (...args: unknown[]) => {
        if (args[1] === 'page.get') await new Promise((r) => setTimeout(r, 500));
        return handler(...args);
      });
    });

    if (how === 'search') {
      await page.keyboard.press('Control+p');
      await page.keyboard.type('battery');
      const hit = page.getByTestId('search-result').filter({ hasText: 'Battery' }).first();
      await expect(hit).toHaveAttribute('data-block-id', /.+/);
      await hit.click();
      await expect(page.getByTestId('search-dialog')).toHaveCount(0);
    } else {
      await page.getByTestId('sidebar').getByText('Notes').click();
      await expect(page.getByTestId('page-view')).toHaveCount(0); // the old page is gone, the new one is loading
    }
    await expect(page.locator('.bn-editor')).toHaveCount(0);
    // slow enough that the last letters come after the editor is up: none lost, none out of order
    await page.keyboard.type(' found it', { delay: 70 });
    await page.keyboard.press('Enter');
    await page.keyboard.type('next line');
    await expect.poll(() => texts(notes)).toEqual(['Battery plan found it', 'next line']);
    expect(texts(other)).toEqual(['Other words']);
    await closeApp(run);
    expect(run.problems).toEqual([]);
  });
}
