// Bug hunt (30 Nov 2026): one regression test per defect fixed.
import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { closeApp, freshDataDir, launch } from './launch.ts';
import { caretAtEnd, newPage, readDb, saved, slash } from './helpers.ts';

async function make(page: Page, title: string, parentId: string | null = null): Promise<string> {
  const res = await page.evaluate(([t, p]) => window.notes.invoke('page.create', { parentId: p, title: t }), [title, parentId] as const);
  if (!res.ok) throw new Error(res.message);
  return res.value.page.id;
}
const row = (page: Page, id: string) => page.locator(`[data-testid="tree-row"][data-page-id="${id}"]`);
const stored = (dataDir: string, pageId: string) =>
  readDb<{ type: string; plain_text: string }>(dataDir, 'select type, plain_text from blocks where page_id = ? order by position', pageId).map((r) => [r.type, r.plain_text]);

test('#1 #2 a page that holds only sub-pages: Enter in the title and a click under the last block both give a line to type on', async () => {
  const dataDir = freshDataDir();
  const run = await launch(dataDir);
  const { page } = run;
  const parent = await make(page, 'Parent');
  await make(page, 'Child one', parent);
  await make(page, 'Child two', parent);
  await row(page, parent).click();
  await expect(page.getByTestId('child-page-block')).toHaveCount(2);

  // #2: the empty space under the last block (a sub-page block)
  const box = (await page.getByTestId('page-content').boundingBox())!;
  await page.mouse.click(box.x + box.width / 2, box.y + box.height - 40);
  await page.keyboard.type('Written at the end');
  await saved(page);

  // #1: Enter in the title, then type
  await page.getByTestId('page-title').click();
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  await page.keyboard.type('Written at the top');
  await saved(page);
  expect(stored(dataDir, parent)).toEqual([
    ['paragraph', 'Written at the top'],
    ['child_page', ''],
    ['child_page', ''],
    ['paragraph', 'Written at the end'],
  ]);

  // a second click under a line that is already empty reuses it (no pile of empty lines)
  await page.keyboard.press('Control+End');
  await page.keyboard.press('Enter');
  await page.mouse.click(box.x + box.width / 2, box.y + box.height - 40);
  await page.keyboard.type('Again');
  await saved(page);
  expect(stored(dataDir, parent).at(-1)).toEqual(['paragraph', 'Again']);
  expect(stored(dataDir, parent).length).toBe(5);
  await closeApp(run);
});

test('#3 #4 settings shows the zoom at once; table lines use the border token in dark mode', async () => {
  const dataDir = freshDataDir();
  const run = await launch(dataDir);
  const { page } = run;
  await page.evaluate(() => window.notes.invoke('settings.set', { key: 'appearance.theme', value: 'dark' }));
  await page.reload();
  await expect(page.getByTestId('app')).toHaveAttribute('data-ready', 'true');
  await newPage(page, 'Dark table');
  await caretAtEnd(page);
  await slash(page, 'table', 'Table');
  const colours = await page.evaluate(() => {
    const td = document.querySelector('.bn-editor [data-content-type="table"] td') as HTMLElement;
    const probe = document.createElement('div');
    probe.style.color = 'var(--tk-border)';
    document.body.append(probe);
    const token = getComputedStyle(probe).color;
    probe.remove();
    return { line: getComputedStyle(td).borderTopColor, token };
  });
  expect(colours.line).toBe(colours.token);
  expect(colours.line).not.toBe('rgb(221, 221, 221)');

  await page.getByTestId('open-settings').click();
  await expect(page.getByTestId('zoom-value')).toHaveText('100%');
  await page.keyboard.press('Escape');
  await closeApp(run);
});

test('#5 a read-only second window becomes the writer when the first window leaves the page', async () => {
  const dataDir = freshDataDir();
  const run = await launch(dataDir);
  const { page } = run;
  await expect(page.getByTestId('app')).toHaveAttribute('data-ready', 'true');
  const shared = await newPage(page, 'Shared');
  await page.keyboard.type('From the first window.');
  await saved(page);
  const opened = run.app.waitForEvent('window');
  await row(page, shared).getByTestId('tree-row-menu').click();
  await page.locator('[data-testid="row-menu"] [data-item="newWindow"]').click();
  const second = await opened;
  await second.waitForLoadState('domcontentloaded');
  await expect(second.getByTestId('foreign-note')).toBeVisible();

  // the first window moves to another page: the second one takes over writing
  await newPage(page, 'Elsewhere');
  await expect(second.getByTestId('foreign-note')).toHaveCount(0);
  await expect(second.locator('.bn-editor')).toHaveAttribute('contenteditable', 'true');
  await second.locator('.bn-editor [data-content-type="paragraph"]').first().locator('.bn-inline-content').click();
  await second.keyboard.press('End');
  await second.keyboard.type(' And from the second.');
  await expect(second.getByTestId('save-status')).toHaveText('Saved');
  expect(stored(dataDir, shared)).toEqual([['paragraph', 'From the first window. And from the second.']]);

  // and the first window, back on the page, now shows it read-only
  await row(page, shared).click();
  await expect(page.getByTestId('foreign-note')).toBeVisible();
  await second.evaluate(() => window.close());
  await expect(page.getByTestId('foreign-note')).toHaveCount(0);
  await closeApp(run);
});

test('#6 pasted plain text with line breaks becomes one block per line', async () => {
  const dataDir = freshDataDir();
  const run = await launch(dataDir);
  const { page } = run;
  const id = await newPage(page, 'Pasted');
  const text = ['# A heading', 'First line', 'Second line', '- item one', '- item two', '', 'After a gap'].join('\r\n');
  await page.evaluate((t) => {
    const dt = new DataTransfer();
    dt.setData('text/plain', t);
    document.activeElement!.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
  }, text);
  await saved(page);
  expect(stored(dataDir, id)).toEqual([
    ['heading', 'A heading'],
    ['paragraph', 'First line'],
    ['paragraph', 'Second line'],
    ['bulleted_list_item', 'item one'],
    ['bulleted_list_item', 'item two'],
    ['paragraph', 'After a gap'],
  ]);
  await closeApp(run);
});
