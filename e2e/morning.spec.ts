// Acceptance walk: a first morning with the app, end to end, across features. After every step
// a unique word is typed; at the end every word must be on disk exactly once, in the right page.
import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { closeApp, freshDataDir, launch, SHOTS_DIR } from './launch.ts';
import { editorBlocks, newPage, readDb, saved } from './helpers.ts';

mkdirSync(SHOTS_DIR, { recursive: true });
const shot = (name: string): string => join(SHOTS_DIR, name);

// a 1 x 1 PNG
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

async function pastePicture(page: Page): Promise<void> {
  await page.evaluate((data) => {
    const dt = new DataTransfer();
    dt.items.add(new File([new Uint8Array(data)], 'photo.png', { type: 'image/png' }));
    (document.activeElement as HTMLElement).dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
  }, Array.from(PNG));
}

test('a first morning: every word typed after every step is on disk once, in the right page', async () => {
  test.setTimeout(180_000);
  const dataDir = freshDataDir();
  let run = await launch(dataDir);
  let { page } = run;
  await expect(page.getByTestId('app')).toHaveAttribute('data-ready', 'true');

  // 1. the first page
  const parentId = await newPage(page, 'My first page');
  await page.keyboard.type('alpha1 is the first line');
  await page.keyboard.press('Enter');
  // 2. a heading and a to-do list, with a tick by mouse
  await page.keyboard.type('# Plans');
  await page.keyboard.press('Enter');
  await page.keyboard.type('[] buy milk');
  await page.keyboard.press('Enter');
  await page.keyboard.type('call the bank');
  await editorBlocks(page, 'checkListItem').first().locator('input[type=checkbox]').check();
  await page.keyboard.type(' bravo2');
  await saved(page);

  // 3. a sub-page from the sidebar
  const parentRow = page.locator(`[data-testid="tree-row"][data-page-id="${parentId}"]`);
  await parentRow.hover();
  await parentRow.getByTestId('tree-add-child').click();
  await expect(page.getByTestId('page-title')).toBeFocused();
  await expect(page.getByTestId('page-title')).toHaveValue('');
  const childId = (await page.getByTestId('page-view').getAttribute('data-page-id')) ?? '';
  await page.keyboard.type('Child page');
  await page.keyboard.press('Enter');
  await page.keyboard.type('charlie3 lives in the child');
  await saved(page);

  // 4. back to the parent with the back arrow, and keep typing
  await page.getByTestId('nav-back').click();
  await expect(page.getByTestId('page-title')).toHaveValue('My first page');
  await expect(page.getByTestId('child-page-block')).toHaveCount(1);
  await page.keyboard.type(' delta4');
  await saved(page);

  // 5. a picture pasted on a new line, then a click under it and more typing
  await page.keyboard.press('Enter');
  await page.keyboard.press('Enter'); // an empty to-do item leaves the list
  await pastePicture(page);
  await expect(page.getByTestId('image-element')).toHaveCount(1);
  await saved(page);
  const editor = page.locator('.bn-editor');
  const box = (await editor.boundingBox())!;
  await page.mouse.click(box.x + 80, box.y + box.height + 60); // the empty space under the last block
  await page.keyboard.type('echo5 under the picture');
  await saved(page);

  // 6. dark mode from Settings, then straight back to typing
  await page.keyboard.press('Control+Comma');
  await expect(page.getByTestId('settings')).toBeVisible();
  await page.getByTestId('theme-control').locator('[data-value="dark"]').click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await page.getByTestId('settings-close').click();
  await expect(page.getByTestId('settings')).toBeHidden();
  await page.keyboard.type(' foxtrot6');
  await saved(page);
  await page.screenshot({ path: shot('S04-morning-dark.png') });

  // 7. search for a word in the child, open the result, type there
  await page.keyboard.press('Control+p');
  await expect(page.getByTestId('search-input')).toBeFocused();
  await page.keyboard.type('charlie3');
  await expect(page.getByTestId('search-result').first()).toContainText('Child page');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('page-title')).toHaveValue('Child page');
  await page.keyboard.type(' golf7');
  await saved(page);

  // 8. a second tab on the parent, type there
  await page.keyboard.press('Control+t');
  await expect(page.getByTestId('tab')).toHaveCount(2);
  await page.keyboard.press('Escape'); // whatever the new tab opened (search or Home), go on by the sidebar
  await parentRow.click();
  await expect(page.getByTestId('page-title')).toHaveValue('My first page');
  await page.keyboard.type(' hotel8'); // straight after the click on the sidebar row
  await saved(page);
  await page.screenshot({ path: shot('S01-morning-tabs-dark.png') });

  // 9. close, open again, type once more
  await closeApp(run);
  expect(run.problems).toEqual([]);
  expect(run.outside).toEqual([]);
  run = await launch(dataDir);
  page = run.page;
  await expect(page.getByTestId('app')).toHaveAttribute('data-ready', 'true');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await expect(page.getByTestId('tab')).toHaveCount(2);
  await expect(page.getByTestId('page-title')).toHaveValue('My first page');
  await expect(page.getByTestId('image-element')).toHaveCount(1);
  await page.keyboard.type(' india9');
  await saved(page);
  await closeApp(run);
  expect(run.problems).toEqual([]);

  // every word, once, in the right page
  const textOf = (id: string): string =>
    readDb<{ plain_text: string }>(dataDir, 'select plain_text from blocks where page_id = ? order by position', id)
      .map((r) => r.plain_text)
      .join(' | ');
  const parent = textOf(parentId);
  const child = textOf(childId);
  console.log('morning walk, parent page:', parent);
  console.log('morning walk, child page:', child);
  const count = (hay: string, word: string): number => hay.split(word).length - 1;
  for (const word of ['alpha1', 'bravo2', 'delta4', 'echo5', 'foxtrot6', 'hotel8', 'india9']) {
    expect(count(parent, word), `${word} in the parent page`).toBe(1);
    expect(count(child, word), `${word} not in the child page`).toBe(0);
  }
  for (const word of ['charlie3', 'golf7']) {
    expect(count(child, word), `${word} in the child page`).toBe(1);
    expect(count(parent, word), `${word} not in the parent page`).toBe(0);
  }
  expect(parent).toContain('call the bank bravo2'); // the tick did not move the caret
  expect(child).toContain('charlie3 lives in the child golf7'); // the search result put the caret at the end of its line
  const todo = readDb<{ props: string }>(dataDir, "select props from blocks where page_id = ? and plain_text = 'buy milk'", parentId);
  expect(JSON.parse(todo[0]!.props).checked).toBe(true);
});

test('a page opened by a click in the sidebar takes the typing; Delete does not trash it; the arrow keys still move in the sidebar', async () => {
  const dataDir = freshDataDir();
  const run = await launch(dataDir);
  const { page } = run;
  const one = await newPage(page, 'One');
  await page.keyboard.type('first page text');
  await saved(page);
  const two = await newPage(page, 'Two');
  await page.keyboard.type('second page text');
  await saved(page);
  const row = (id: string) => page.locator(`[data-testid="tree-row"][data-page-id="${id}"]`);
  const textOf = (id: string): string[] => readDb<{ plain_text: string }>(dataDir, 'select plain_text from blocks where page_id = ? order by position', id).map((r) => r.plain_text);

  // click a page in the sidebar and type at once: letters, then a space, land in that page
  await row(one).click();
  await expect(page.getByTestId('page-title')).toHaveValue('One');
  await page.keyboard.type(' plus words');
  await saved(page);
  expect(textOf(one)).toEqual(['first page text plus words']);

  // Delete right after a click on a row must not move the page to the trash
  await row(two).click();
  await expect(page.getByTestId('page-title')).toHaveValue('Two');
  await page.keyboard.press('Delete');
  await page.keyboard.type('!');
  await saved(page);
  await expect(row(two)).toHaveCount(1);
  expect(readDb<{ trashed_at: string | null }>(dataDir, 'select trashed_at from pages where id = ?', two)[0]!.trashed_at).toBeNull();
  expect(textOf(two)).toEqual(['second page text!']);

  // the keyboard still drives the sidebar: click a row, arrow up, Enter opens the row above
  await row(two).click();
  await page.keyboard.press('ArrowUp');
  await expect(row(one)).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('page-title')).toHaveValue('One');
  await closeApp(run);
  expect(run.problems).toEqual([]);
});

test('a link made with Ctrl+K on two selected letters keeps those letters', async () => {
  const dataDir = freshDataDir();
  const run = await launch(dataDir);
  const { page } = run;
  const id = await newPage(page, 'Links');
  await page.keyboard.type('hello world');
  await page.keyboard.press('Shift+ArrowLeft');
  await page.keyboard.press('Shift+ArrowLeft');
  await page.keyboard.press('Control+k');
  const url = page.locator('.bn-form-popover input').last();
  await expect(url).toBeVisible();
  await page.keyboard.type('https://example.org/');
  await page.keyboard.press('Enter');
  await saved(page);
  const stored = readDb<{ plain_text: string; content: string }>(dataDir, 'select plain_text, content from blocks where page_id = ?', id);
  expect(stored.map((r) => r.plain_text)).toEqual(['hello world']);
  expect(stored[0]!.content).toContain('https://example.org/');
  await closeApp(run);
});
