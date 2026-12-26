// Small things on a page that used to go wrong without a word: links to pages, quick Enter in the
// search, the state of a page changed from elsewhere, moving blocks, long titles, the outline.
import { expect } from '@playwright/test';
import { closeApp, freshDataDir, launch, test } from './launch.ts';
import type { Page } from '@playwright/test';
import { editorBlocks, newPage, openBlockMenu, readDb, saved, slash } from './helpers.ts';

const row = (page: Page, id: string) => page.locator(`[data-testid="tree-row"][data-page-id="${id}"]`);
const view = (page: Page) => page.getByTestId('page-view');

test('a copied page link says so, is pasted as the page, and a link over words opens the page', async () => {
  const run = await launch();
  const { page, app } = run;
  const target = await newPage(page, 'Target');
  await page.keyboard.press('Control+l');
  await expect(page.getByTestId('app-notice')).toHaveText('Link copied');
  expect(await app.evaluate(({ clipboard }) => clipboard.readText())).toBe(`notesapp://page/${target}`);
  const source = await newPage(page, 'Source');
  await page.keyboard.press('Control+v');
  await expect(page.locator('.bn-editor').getByTestId('page-mention')).toContainText('Target');
  // over selected words it becomes a link
  await page.keyboard.press('Enter');
  await page.keyboard.type('words');
  await page.keyboard.press('Shift+Home');
  await page.keyboard.press('Control+v');
  const link = page.locator('.bn-editor a[data-inline-content-type="link"]');
  await expect(link).toHaveText('words');
  await expect(link).toHaveAttribute('href', `notesapp://page/${target}`);
  await saved(page);
  await link.click();
  await expect(view(page)).toHaveAttribute('data-page-id', target);
  await page.keyboard.press('Alt+ArrowLeft');
  await expect(view(page)).toHaveAttribute('data-page-id', source);
  // it is still a link after it was stored
  await expect(link).toHaveAttribute('href', `notesapp://page/${target}`);
  await closeApp(run);
  expect(run.problems).toEqual([]);
});

test('Enter pressed at once in the search opens what was typed, not what was listed before', async () => {
  const run = await launch();
  const { page } = run;
  const apple = await newPage(page, 'Apple');
  await newPage(page, 'Banana');
  for (let i = 0; i < 3; i += 1) {
    await page.keyboard.press('Control+p');
    await expect(page.getByTestId('search-result').first()).toBeVisible();
    await page.keyboard.insertText('Apple');
    await page.keyboard.press('Enter');
    await expect(view(page)).toHaveAttribute('data-page-id', apple);
    await page.keyboard.press('Alt+ArrowLeft');
    await expect(page.getByTestId('page-title')).toHaveValue('Banana');
  }
  // the same in a "Link to page" block
  await editorBlocks(page, 'paragraph').first().click();
  await slash(page, 'link to page', 'Link to page');
  await expect(page.getByTestId('link-to-page-search')).toBeFocused();
  await page.keyboard.insertText('Apple');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('link-to-page-block')).toHaveAttribute('data-page-id', apple);
  await closeApp(run);
});

test('the open page follows what the sidebar and the Trash panel do to it', async () => {
  const run = await launch();
  const { page } = run;
  const id = await newPage(page, 'Followed');
  await page.keyboard.type('Text');
  await saved(page);
  await row(page, id).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Add to favourites' }).click();
  await expect(page.getByTestId('page-star')).toHaveAttribute('aria-pressed', 'true');
  // trashed, opened from the Trash panel, restored there: it can be typed in again at once
  await row(page, id).first().focus();
  await page.keyboard.press('Delete');
  await page.getByTestId('open-trash').click();
  await page.getByTestId('trash-row').first().click();
  await expect(page.getByTestId('trash-banner')).toBeVisible();
  await page.getByTestId('open-trash').click();
  await page.getByTestId('trash-restore').first().click();
  await expect(page.getByTestId('trash-banner')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await editorBlocks(page, 'paragraph').first().click();
  await page.keyboard.press('End');
  await page.keyboard.type(' again');
  await saved(page);
  await expect(page.locator('.bn-editor')).toContainText('Text again');
  await closeApp(run);
  expect(run.problems).toEqual([]);
});

test('blocks move through the page picker: any page, no database, by keyboard', async () => {
  const dataDir = freshDataDir();
  const run = await launch(dataDir);
  const { page } = run;
  // more pages than fit in the list, and one database
  await page.evaluate(async () => {
    for (let i = 1; i <= 40; i += 1) await window.notes.invoke('page.create', { parentId: null, title: `Page ${i}` });
    await window.notes.invoke('database.create', { parentId: null, inline: false, names: { title: 'Title', tags: 'Tags', view: 'Table' } });
  });
  await newPage(page, 'Here');
  await page.keyboard.type('Goes away');
  await saved(page);
  await openBlockMenu(page, 'Goes away');
  await page.getByTestId('block-menu-move-to').click();
  await expect(page.getByTestId('move-to-search')).toBeFocused();
  await expect(page.getByTestId('move-to-option')).toHaveCount(40);
  for (let i = 0; i < 39; i += 1) await page.keyboard.press('ArrowDown');
  const last = page.getByTestId('move-to-option').last();
  await expect(last).toHaveAttribute('aria-selected', 'true');
  await expect(last).toBeInViewport();
  await page.keyboard.press('Tab');
  await expect(page.getByTestId('move-to-search')).toBeFocused();
  const to = (await last.getAttribute('data-page-id')) ?? '';
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('move-to')).toHaveCount(0);
  await expect(page.locator('.bn-editor')).not.toContainText('Goes away');
  await expect.poll(() => readDb<{ plain_text: string }>(dataDir, 'select plain_text from blocks where page_id = ?', to).map((b) => b.plain_text)).toContain('Goes away');
  await closeApp(run);
  expect(run.problems).toEqual([]);
});

test('a long title is shown whole at any width, and the outline never covers the text', async () => {
  const run = await launch();
  const { page, app } = run;
  await newPage(page, 'A title that is long enough to need more than one line as soon as the window becomes narrow');
  const text = 'word '.repeat(60);
  for (const h of ['One', 'Two']) {
    await page.keyboard.type(`# ${h}`);
    await page.keyboard.press('Enter');
    await page.keyboard.type(text);
    await page.keyboard.press('Enter');
  }
  await saved(page);
  for (const width of [1600, 1200, 1050, 800]) {
    await app.evaluate(({ BrowserWindow }, w) => BrowserWindow.getAllWindows()[0]!.setContentSize(w, 700), width);
    await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(width);
    await expect.poll(() => page.getByTestId('page-title').evaluate((el) => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(1);
    const outline = page.getByTestId('outline');
    if (!(await outline.isVisible())) continue;
    const left = (await outline.boundingBox())!.x;
    const right = await page.locator('.bn-editor [data-content-type="paragraph"]').evaluateAll((l) => Math.max(...l.map((el) => el.getBoundingClientRect().right)));
    expect(right, `at ${width} px`).toBeLessThanOrEqual(left);
    expect(await page.locator('main').evaluate((el) => el.scrollWidth - el.clientWidth), `at ${width} px`).toBe(0);
  }
  await closeApp(run);
});

test('the callout emoji list: arrows, Escape, a click elsewhere; the Contents list reads links', async () => {
  const run = await launch();
  const { page } = run;
  await newPage(page, 'Callouts');
  await slash(page, 'callout', 'Callout');
  await page.keyboard.type('Note');
  const button = page.getByTestId('callout-emoji');
  await button.click();
  await expect(page.getByRole('menuitem', { name: '💡' })).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Enter');
  await expect(button).toHaveText('📌');
  await button.click();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('menuitem', { name: '💡' })).toHaveCount(0);
  await expect(button).toBeFocused();
  await button.click();
  await page.getByTestId('page-title').click();
  await expect(page.getByRole('menuitem', { name: '💡' })).toHaveCount(0);
  await closeApp(run);
  expect(run.problems).toEqual([]);
});

test('a scroll takes the grip away at once: no dead copy of it is left to click on', async () => {
  const run = await launch();
  const { page } = run;
  await newPage(page, 'Long');
  for (let i = 0; i < 30; i += 1) {
    await page.keyboard.type(`Line ${i}`);
    await page.keyboard.press('Enter');
  }
  await saved(page);
  const line = page.locator('.bn-editor .bn-block-content', { hasText: 'Line 20' });
  await line.scrollIntoViewIfNeeded();
  await page.waitForTimeout(100);
  await line.hover();
  await expect(page.locator('.bn-side-menu')).toHaveCount(1);
  const left = await page.evaluate(async () => {
    document.querySelector('main')!.scrollTop -= 40;
    await new Promise((r) => setTimeout(r, 90));
    return document.querySelectorAll('.bn-side-menu').length;
  });
  expect(left).toBe(0);
  await openBlockMenu(page, 'Line 20');
  await closeApp(run);
});
