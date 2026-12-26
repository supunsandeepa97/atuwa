// Databases with care: nothing lost without a question, every action by keyboard, refusals are shown.
import { expect } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';
import { closeApp, freshDataDir, launch, test } from './launch.ts';
import { newPage, readDb } from './helpers.ts';

const cell = (page: Page, rowId: string, propertyId: string): Locator => page.locator(`[data-testid="db-cell"][data-row-id="${rowId}"][data-prop-id="${propertyId}"]`);

async function start(dataDir: string) {
  const run = await launch(dataDir);
  const { page } = run;
  await newPage(page, 'Before'); // something to go back to
  await newPage(page, 'Log');
  await page.getByTestId('starter-database').click();
  const view = page.getByTestId('database-view');
  await expect(view).toBeVisible();
  const dbId = (await view.getAttribute('data-database-id'))!;
  const propId = (name: string): string =>
    readDb<{ id: string }>(dataDir, 'select pr.id from properties pr join data_sources s on s.id = pr.data_source_id where s.database_id = ? and pr.name = ?', dbId, name)[0]!.id;
  const value = (rowId: string, prop: string): unknown => {
    const r = readDb<{ value: string }>(dataDir, 'select value from property_values where page_id = ? and property_id = ?', rowId, prop)[0];
    return r ? (JSON.parse(r.value) as unknown) : undefined;
  };
  const addProperty = async (name: string, type: string): Promise<string> => {
    await view.getByTestId('add-property-button').click();
    await expect(page.getByTestId('new-property-name')).toBeFocused();
    await page.keyboard.type(name);
    await page.getByTestId('add-property').locator(`[data-type="${type}"]`).click();
    await expect(view.locator('[data-testid="db-column"]', { hasText: name })).toBeVisible();
    return propId(name);
  };
  const addRow = async (title: string): Promise<string> => {
    await view.getByTestId('new-row-button').click();
    await expect(view.getByTestId('cell-input')).toBeFocused();
    await page.keyboard.type(title);
    await page.keyboard.press('Enter');
    await expect(view.getByTestId('cell-input')).toHaveCount(0);
    return readDb<{ id: string }>(dataDir, 'select id from pages where parent_id = ? and title = ?', dbId, title)[0]!.id;
  };
  return { run, page, view, dbId, propId, value, addProperty, addRow };
}

test('text left in a cell is stored when the page is left and when the window closes; an unchanged cell is not saved again', async () => {
  const dataDir = freshDataDir();
  const s = await start(dataDir);
  const { page } = s;
  const note = await s.addProperty('Note', 'text');
  const id = await s.addRow('Row');
  await cell(page, id, note).click();
  await page.keyboard.type('half typed');
  await page.keyboard.press('Alt+ArrowLeft');
  await expect(page.getByTestId('database-view')).toHaveCount(0);
  expect(s.value(id, note)).toEqual([{ type: 'text', text: 'half typed' }]);
  await page.keyboard.press('Alt+ArrowRight');
  await expect(cell(page, id, note)).toHaveText('half typed');
  const edited = (): string => readDb<{ updated_at: string }>(dataDir, 'select updated_at from pages where id = ?', id)[0]!.updated_at;
  const before = edited();
  await cell(page, id, note).click();
  await page.getByTestId('page-title').click();
  await expect(page.getByTestId('cell-input')).toHaveCount(0);
  expect(edited()).toBe(before);
  await cell(page, id, note).click();
  await page.keyboard.press('End');
  await page.keyboard.type(' twice');
  await closeApp(s.run);
  expect(s.value(id, note)).toEqual([{ type: 'text', text: 'half typed twice' }]);
});

test('a type change that empties cells asks first; a deleted property and a hidden one come back', async () => {
  const dataDir = freshDataDir();
  const s = await start(dataDir);
  const { page, view } = s;
  const note = await s.addProperty('Note', 'text');
  const id = await s.addRow('Row');
  await cell(page, id, note).click();
  await page.keyboard.type('call Monday');
  await page.keyboard.press('Enter');
  const column = view.locator(`[data-testid="db-column"][data-prop-id="${note}"]`);
  await column.click();
  await page.getByTestId('prop-change-type').click();
  await expect(page.getByTestId('type-filter')).toBeFocused();
  await page.keyboard.type('numb');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('confirm-dialog')).toContainText('1 of 1 filled row does not fit');
  await page.getByTestId('confirm-cancel').click();
  await expect(cell(page, id, note)).toHaveText('call Monday');
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('property-menu')).toHaveCount(0);
  // delete, then restore
  await column.click();
  await page.getByTestId('prop-delete').click();
  await page.getByTestId('confirm-ok').click();
  await expect(column).toHaveCount(0);
  await view.getByTestId('properties-button').click();
  await page.getByTestId('property-restore').click();
  await expect(column).toBeVisible();
  await expect(cell(page, id, note)).toHaveText('call Monday');
  // hide, then show
  const box = page.locator(`[data-testid="property-visible"][data-prop-id="${note}"]`);
  await box.click();
  await expect(box).not.toBeChecked();
  await expect(column).toHaveCount(0);
  await box.click();
  await expect(box).toBeChecked();
  await expect(column).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('properties-panel')).toHaveCount(0);
  expect(s.run.problems).toEqual([]);
  await closeApp(s.run);
});

test('Escape drops a new name; a refused name keeps the menu open with the reason', async () => {
  const dataDir = freshDataDir();
  const s = await start(dataDir);
  const { page, view } = s;
  const note = await s.addProperty('Note', 'text');
  await s.addProperty('Taken', 'text');
  const column = view.locator(`[data-testid="db-column"][data-prop-id="${note}"]`);
  await column.click();
  await page.keyboard.press('Control+A');
  await page.keyboard.type('Dropped');
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('property-menu')).toHaveCount(0);
  await expect(column).toHaveText('Note');
  await column.click();
  await page.keyboard.press('Control+A');
  await page.keyboard.type('taken');
  await page.getByTestId('page-title').click();
  await expect(page.getByTestId('property-error')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('property-menu')).toHaveCount(0);
  await expect(column).toHaveText('Note');
  await closeApp(s.run);
});

test('filters: a new checkbox filter works at once, a click outside keeps the value, a wrong number is refused', async () => {
  const dataDir = freshDataDir();
  const s = await start(dataDir);
  const { page, view } = s;
  const done = await s.addProperty('Done', 'checkbox');
  await s.addProperty('Qty', 'number');
  const a = await s.addRow('A');
  await s.addRow('B');
  await cell(page, a, done).click();
  await expect.poll(() => s.value(a, done)).toBe(true);
  await view.getByTestId('filter-button').click();
  await page.getByTestId('filter-add').click();
  await page.getByTestId('filter-property').selectOption({ label: 'Done' });
  await expect(view.getByTestId('db-row')).toHaveCount(1);
  await page.getByTestId('filter-property').selectOption({ label: 'Qty' });
  await page.getByTestId('filter-value').fill('abc');
  await page.getByTestId('page-title').click();
  await expect(page.getByTestId('filter-value-wrong')).toBeVisible();
  await page.getByTestId('filter-value').fill('1,250');
  await page.getByTestId('page-title').click();
  await expect(page.getByTestId('filter-editor')).toHaveCount(0);
  await expect(view.getByTestId('filter-chip')).toHaveText(/Qty: is 1250/);
  await closeApp(s.run);
});

test('the whole table works by keyboard: out of the grid with Tab, open a row, its menu, options', async () => {
  const dataDir = freshDataDir();
  const s = await start(dataDir);
  const { page, view } = s;
  const kind = await s.addProperty('Kind', 'select');
  const a = await s.addRow('A');
  const b = await s.addRow('B');
  await cell(page, b, kind).focus();
  await page.keyboard.press('Tab');
  await expect(view.getByTestId('new-row-line')).toBeFocused();
  // pick, then rename the option from the property's menu
  await cell(page, a, kind).focus();
  await page.keyboard.press('Enter');
  await page.keyboard.type('Fuel');
  await page.keyboard.press('Enter');
  await expect(cell(page, a, kind)).toHaveText('Fuel');
  await view.locator(`[data-testid="db-column"][data-prop-id="${kind}"]`).click();
  await page.getByTestId('prop-options').click();
  await page.getByTestId('option-name').fill('Diesel');
  await page.keyboard.press('Enter');
  await expect(cell(page, a, kind)).toHaveText('Diesel');
  await page.getByTestId('option-delete').click();
  await expect(page.getByTestId('confirm-dialog')).toContainText('1 row uses it');
  await page.getByTestId('confirm-cancel').click();
  await page.keyboard.press('Escape');
  // the row's menu, move down
  await cell(page, a, kind).focus();
  await page.keyboard.press('Shift+F10');
  await expect(page.getByTestId('row-menu')).toBeVisible();
  await page.getByTestId('row-menu').getByText('Move down').click();
  await expect.poll(() => view.getByTestId('db-row').evaluateAll((l) => l.map((x) => x.getAttribute('data-row-id')))).toEqual([b, a]);
  await cell(page, a, kind).focus();
  await page.keyboard.press('Control+Enter');
  await expect(page.getByTestId('page-view')).toHaveAttribute('data-page-id', a);
  expect(s.run.problems).toEqual([]);
  await closeApp(s.run);
});

test('dates: an end before the start is refused with a reason, Escape drops the change', async () => {
  const dataDir = freshDataDir();
  const s = await start(dataDir);
  const { page } = s;
  const when = await s.addProperty('When', 'date');
  const a = await s.addRow('A');
  await cell(page, a, when).click();
  await page.getByTestId('date-start').fill('2026-12-10');
  await page.getByTestId('date-has-end').check();
  await page.getByTestId('date-done').click();
  await expect(page.getByTestId('date-problem')).toHaveText(/Pick an end date/);
  await page.getByTestId('date-end').fill('2026-12-01');
  await page.getByTestId('date-done').click();
  await expect(page.getByTestId('date-problem')).toHaveText(/before the start/);
  await page.getByTestId('date-end').fill('2026-12-12');
  await page.getByTestId('date-done').click();
  await expect.poll(() => s.value(a, when)).toEqual({ start: '2026-12-10', end: '2026-12-12' });
  await cell(page, a, when).click();
  await page.getByTestId('date-start').fill('2026-12-11');
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('date-editor')).toHaveCount(0);
  expect(s.value(a, when)).toEqual({ start: '2026-12-10', end: '2026-12-12' });
  await closeApp(s.run);
});
