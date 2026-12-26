// A session across features the way a person uses the app, after milestone D0: a page with text and
// an inline database, menus, pickers, search, a row page, back, a type change and a restart. After
// every action a marker word is typed and found ON DISK in the right place, once (keys
// typed after a menu, a dialog or a click must never go nowhere).
import { expect, test } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';
import { closeApp, freshDataDir, launch } from './launch.ts';
import { newPage, readDb } from './helpers.ts';

const bodyText = (dataDir: string, pageId: string): string =>
  readDb<{ t: string | null }>(dataDir, "select group_concat(plain_text, '|') as t from blocks where page_id = ?", pageId)[0]?.t ?? '';
const titleOf = (dataDir: string, pageId: string): string => readDb<{ title: string }>(dataDir, 'select title from pages where id = ?', pageId)[0]?.title ?? '';
const allText = (dataDir: string): string =>
  readDb<{ t: string | null }>(dataDir, "select coalesce((select group_concat(title, '|') from pages), '') || '|' || coalesce((select group_concat(plain_text, '|') from blocks), '') || '|' || coalesce((select group_concat(value, '|') from property_values), '') || '|' || coalesce((select group_concat(config, '|') from properties), '') as t")[0]?.t ?? '';
const count = (hay: string, needle: string): number => hay.split(needle).length - 1;

async function typeInParagraph(page: Page, text: string, marker: string): Promise<void> {
  await page.locator('.bn-editor [data-content-type="paragraph"]', { hasText: text }).first().locator('.bn-inline-content').click();
  await page.keyboard.press('End');
  await page.keyboard.type(` ${marker}`);
}

test('D0 session: page text, inline database, menus, search, row page, back, type change, restart', async () => {
  test.setTimeout(240_000);
  const dataDir = freshDataDir();
  let run = await launch(dataDir);
  let { page } = run;
  const once = async (marker: string, where: () => string): Promise<void> => {
    await expect.poll(where).toContain(marker);
    await expect.poll(() => count(allText(dataDir), marker)).toBe(1);
  };

  // 1. a page with a line of text
  const host = await newPage(page, 'Home budget');
  await page.keyboard.type('Groceries list MKA');
  await once('MKA', () => bodyText(dataDir, host));

  // 2. an inline database under it, a row typed straight after "/database"
  await page.keyboard.press('Enter');
  await page.keyboard.type('/database');
  await page.keyboard.press('Enter');
  const inline: Locator = page.getByTestId('inline-database');
  await expect(inline).toBeVisible();
  const db = (await inline.getAttribute('data-database-id'))!;
  await inline.getByTestId('new-row-button').click();
  await expect(inline.getByTestId('cell-input')).toBeFocused();
  await page.keyboard.type('Rice MKB');
  await page.keyboard.press('Enter');
  const rice = readDb<{ id: string }>(dataDir, 'select id from pages where parent_id = ?', db)[0]!.id;
  await once('MKB', () => titleOf(dataDir, rice));

  // 3. a number property from the header "+", a value, then Tab and type a tag
  await inline.getByTestId('add-property-button').click();
  await page.keyboard.type('Price');
  await page.getByTestId('add-property').locator('[data-type="number"]').click();
  const price = readDb<{ id: string }>(dataDir, "select id from properties where name = 'Price'")[0]!.id;
  const tags = readDb<{ id: string }>(dataDir, "select id from properties where name = 'Tags'")[0]!.id;
  const cell = (prop: string): Locator => inline.locator(`[data-testid="db-cell"][data-row-id="${rice}"][data-prop-id="${prop}"]`);
  // Tags sits left of Price: click Tags, type a new tag (MKC) and close the picker
  await cell(tags).click();
  await page.keyboard.type('MKC');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Escape');
  await once('MKC', () => readDb<{ config: string }>(dataDir, 'select config from properties where id = ?', tags)[0]!.config);
  await expect(cell(tags)).toBeFocused();
  await page.keyboard.press('ArrowRight'); // keys after the picker work: on to Price
  await expect(cell(price)).toBeFocused();
  await page.keyboard.type('450');
  await page.keyboard.press('Enter');
  await expect.poll(() => readDb<{ value: string }>(dataDir, 'select value from property_values where page_id = ? and property_id = ?', rice, price)[0]?.value).toBe('450');

  // 4. the property menu: move Price left, then type a marker into the title straight after
  await inline.locator(`[data-testid="db-column"][data-prop-id="${price}"]`).click();
  await page.getByTestId('prop-move-left').click();
  await expect(page.getByTestId('property-menu')).toBeHidden();
  await expect.poll(() => inline.getByTestId('db-column').evaluateAll((els) => els.map((e) => e.textContent))).toEqual(['Name', 'Price', 'Tags']);
  await cell(readDb<{ id: string }>(dataDir, "select id from properties where name = 'Name'")[0]!.id).click();
  await page.keyboard.press('End');
  await page.keyboard.type(' MKD');
  await page.keyboard.press('Enter');
  await once('MKD', () => titleOf(dataDir, rice));

  // 5. the sort editor opened and closed with Escape, then the page's own text takes typing
  await inline.getByTestId('sort-button').click();
  await page.getByTestId('sort-add').click();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('sort-editor')).toBeHidden();
  await typeInParagraph(page, 'Groceries list', 'MKE');
  await once('MKE', () => bodyText(dataDir, host));

  // 6. the view tab menu opened and closed, then a marker in a cell
  await inline.getByTestId('view-tab').first().click();
  await expect(page.getByTestId('view-menu')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('view-menu')).toBeHidden();
  await cell(tags).click();
  await expect(page.getByTestId('option-search')).toBeFocused();
  await page.keyboard.type('MKF');
  await expect(page.getByTestId('option-create')).toBeVisible();
  await page.keyboard.press('Enter');
  await page.keyboard.press('Escape');
  await once('MKF', () => readDb<{ config: string }>(dataDir, 'select config from properties where id = ?', tags)[0]!.config);

  // 7. search for the row, open it, type in its body
  await page.keyboard.press('Control+p');
  await page.keyboard.type('Rice');
  await page.getByTestId('search-result').filter({ hasText: 'Rice' }).first().click();
  await expect(page.getByTestId('page-view')).toHaveAttribute('data-page-id', rice);
  await expect(page.getByTestId('row-properties')).toBeVisible();
  await page.locator('.bn-editor').click();
  await page.keyboard.type('Buy the red kind MKG');
  await once('MKG', () => bodyText(dataDir, rice));

  // 8. back to the page: its text still takes typing, the database shows the same row
  await page.keyboard.press('Alt+ArrowLeft');
  await expect(page.getByTestId('page-view')).toHaveAttribute('data-page-id', host);
  await expect(page.getByTestId('inline-database').getByTestId('db-row')).toHaveCount(1);
  await typeInParagraph(page, 'Groceries list', 'MKH');
  await once('MKH', () => bodyText(dataDir, host));

  // 9. change Price to text from its menu: the value comes along as text
  const inline2 = page.getByTestId('inline-database');
  await inline2.locator(`[data-testid="db-column"][data-prop-id="${price}"]`).click();
  await page.getByTestId('prop-change-type').click();
  await page.getByTestId('change-type').locator('[data-type="text"]').click();
  await expect.poll(() => readDb<{ type: string }>(dataDir, 'select type from properties where id = ?', price)[0]?.type).toBe('text');
  await expect.poll(() => readDb<{ value: string }>(dataDir, 'select value from property_values where page_id = ? and property_id = ?', rice, price)[0]?.value).toBe('[{"type":"text","text":"450"}]');
  await inline2.locator(`[data-testid="db-cell"][data-row-id="${rice}"][data-prop-id="${price}"]`).click();
  await page.keyboard.press('End');
  await page.keyboard.type(' MKI');
  await page.keyboard.press('Enter');
  await once('MKI', () => readDb<{ value: string }>(dataDir, 'select value from property_values where page_id = ? and property_id = ?', rice, price)[0]?.value ?? '');

  // 10. restart: every marker is still there, once, in its place
  await closeApp(run);
  run = await launch(dataDir);
  page = run.page;
  const all = allText(dataDir);
  for (const m of ['MKA', 'MKB', 'MKC', 'MKD', 'MKE', 'MKF', 'MKG', 'MKH', 'MKI']) expect(count(all, m), m).toBe(1);
  await page.getByTestId('sidebar').getByText('Home budget').click();
  await expect(page.getByTestId('inline-database').getByTestId('db-row')).toContainText('Rice MKB MKD');
  expect(run.problems).toEqual([]);
  await closeApp(run);
});
