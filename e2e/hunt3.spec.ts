// Third bug hunt (30 Nov 2026): one regression test per defect fixed.
import { expect, test } from '@playwright/test';
import { closeApp, freshDataDir, launch } from './launch.ts';
import { newPage, readDb, saved } from './helpers.ts';

const texts = (dataDir: string, pageId: string) =>
  readDb<{ plain_text: string }>(dataDir, 'select plain_text from blocks where page_id = ? order by position', pageId).map((r) => r.plain_text);

test('T1 T2 after the back arrow or a breadcrumb, typing lands where the caret was, not at the top or nowhere', async () => {
  const dataDir = freshDataDir();
  const run = await launch(dataDir);
  const { page } = run;
  const parentId = await newPage(page, 'Parent');
  await page.keyboard.type('Top line');
  await page.keyboard.press('Enter');
  await page.keyboard.type('Second line');
  await saved(page);

  const row = page.locator(`[data-testid="tree-row"][data-page-id="${parentId}"]`);
  await row.hover();
  await row.getByTestId('tree-add-child').click();
  await expect(page.getByTestId('page-title')).toBeFocused();
  await page.keyboard.type('Child');
  await page.keyboard.press('Enter');
  await page.keyboard.type('In the child');
  await saved(page);

  // T1: back arrow; the caret used to come back at the start of the page ("w3x" in front of "Top line")
  await page.getByTestId('nav-back').click();
  await expect(page.getByTestId('page-view')).toHaveAttribute('data-page-id', parentId);
  await page.keyboard.type(' after back');
  await saved(page);
  expect(texts(dataDir, parentId)).toEqual(['Top line', 'Second line after back', '']);

  // T2: forward, then the breadcrumb; focus stayed on the breadcrumb button and the letters were lost
  await page.getByTestId('nav-forward').click();
  await expect(page.getByTestId('page-view')).not.toHaveAttribute('data-page-id', parentId);
  await page.getByTestId('breadcrumb').getByRole('button', { name: 'Parent' }).click();
  await expect(page.getByTestId('page-view')).toHaveAttribute('data-page-id', parentId);
  await page.keyboard.type(' crumb');
  await saved(page);
  expect(texts(dataDir, parentId)[1]).toBe('Second line after back crumb');

  // the star keeps focus too: a letter typed after it goes to the page; Space still presses it
  await page.getByTestId('page-star').click();
  await page.keyboard.type('s');
  await saved(page);
  expect(texts(dataDir, parentId)[1]).toBe('Second line after back crumbs');

  // the icon picker closed with Escape gives focus back to its button; letters go to the page
  await page.locator('.group\\/header').hover();
  await page.getByTestId('add-icon').click();
  await expect(page.getByTestId('emoji-picker')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('emoji-picker')).toHaveCount(0);
  await page.keyboard.type('!');
  await saved(page);
  expect(texts(dataDir, parentId)[1]).toBe('Second line after back crumbs!');
  await closeApp(run);
});

test('T3 opening a search result puts the caret at the end of the found block', async () => {
  const dataDir = freshDataDir();
  const run = await launch(dataDir);
  const { page } = run;
  const pid = await newPage(page, 'Notes');
  await page.keyboard.type('Alpha line');
  await page.keyboard.press('Enter');
  await page.keyboard.type('Battery plan');
  await page.keyboard.press('Enter');
  await page.keyboard.type('Last line');
  await saved(page);
  // then on another page, as a person would be
  await newPage(page, 'Elsewhere');
  await page.keyboard.type('Other words');
  await saved(page);
  await page.keyboard.press('Control+p');
  await page.keyboard.type('battery');
  const hit = page.getByTestId('search-result').filter({ hasText: 'Battery' }).first();
  await expect(hit).toHaveAttribute('data-block-id', /.+/);
  await hit.click();
  await expect(page.getByTestId('search-dialog')).toHaveCount(0);
  await page.keyboard.type(' found');
  await saved(page);
  expect(texts(dataDir, pid)).toEqual(['Alpha line', 'Battery plan found', 'Last line']);
  await closeApp(run);
});

test('T4 ticking a to-do by mouse leaves the caret where it was (second hunt H8)', async () => {
  const dataDir = freshDataDir();
  const run = await launch(dataDir);
  const { page } = run;
  const pid = await newPage(page, 'Tasks');
  await page.keyboard.type('[] buy milk');
  await page.keyboard.press('Enter');
  await page.keyboard.type('[] call home');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Backspace'); // the empty to-do becomes a plain line
  await page.keyboard.type('Writing here');
  await page.locator('.bn-editor input[type="checkbox"]').first().click();
  await page.keyboard.type(' still');
  await saved(page);
  expect(texts(dataDir, pid)).toEqual(['buy milk', 'call home', 'Writing here still']);
  const checked = readDb<{ props: string }>(dataDir, 'select props from blocks where page_id = ? order by position limit 1', pid)[0]?.props ?? '';
  expect(checked).toContain('"checked":true');
  await closeApp(run);
});

test('T5 after switching tabs the caret comes back where it was in that tab (second hunt H10)', async () => {
  const dataDir = freshDataDir();
  const run = await launch(dataDir);
  const { page } = run;
  const pid = await newPage(page, 'First tab');
  await page.keyboard.type('One');
  await page.keyboard.press('Enter');
  await page.keyboard.type('Two');
  await page.keyboard.press('Enter');
  await page.keyboard.type('Three');
  await page.keyboard.press('ArrowUp'); // caret in the middle line
  await saved(page);
  await page.keyboard.press('Control+t');
  await expect(page.getByTestId('tab')).toHaveCount(2);
  await page.keyboard.press('Control+Tab');
  await expect(page.getByTestId('page-view')).toHaveAttribute('data-page-id', pid);
  await page.keyboard.type('X');
  await saved(page);
  const lines = texts(dataDir, pid);
  expect(lines[0]).toBe('One');
  expect(lines[1]).toBe('TwoX'); // in the middle line, where the caret was
  expect(lines[2]).toBe('Three');
  await closeApp(run);
});

test('T9 a "Link to page" block left without a page does not take the typing when its page is shown again', async () => {
  const dataDir = freshDataDir();
  const run = await launch(dataDir);
  const { page } = run;
  const pid = await newPage(page, 'Has picker');
  await page.keyboard.type('Before');
  await page.keyboard.press('Enter');
  await page.keyboard.type('/link to page');
  await expect(page.locator('.bn-suggestion-menu-item').first()).toContainText('Link to page');
  await page.keyboard.press('Enter');
  // made from the slash menu: the picker's box takes focus, as it should
  await expect(page.getByTestId('link-to-page-search')).toBeFocused();
  await saved(page);
  // away and back: the picker is still there but no longer takes focus
  await page.getByTestId('open-home').click();
  await expect(page.getByTestId('home')).toBeVisible();
  await page.getByTestId('nav-back').click();
  await expect(page.getByTestId('page-view')).toHaveAttribute('data-page-id', pid);
  await expect(page.getByTestId('link-to-page-picker')).toBeVisible();
  await page.waitForTimeout(250);
  await expect(page.getByTestId('link-to-page-search')).not.toBeFocused();
  await page.keyboard.type(' back');
  await saved(page);
  expect(texts(dataDir, pid).join('|')).toContain(' back');
  await expect(page.getByTestId('link-to-page-search')).toHaveValue('');
  await closeApp(run);
});
