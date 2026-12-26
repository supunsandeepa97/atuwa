// Phase 2, milestone D0, end to end on the BUILT app: a full-page database and an inline one,
// rows and the seven D0 property types, a sort, a filter, a second view, a row opened as a page,
// a restart, and search. After each menu, editor or click, a word is typed and checked ON DISK
// (phase 1's worst bugs were keys going nowhere after a menu).
import { expect } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';
import { closeApp, freshDataDir, launch, test } from './launch.ts';
import { newPage, readDb } from './helpers.ts';

type Prop = { id: string; name: string; type: string; config: string; deleted_at: string | null };

function props(dataDir: string, databaseId: string): Prop[] {
  return readDb<Prop>(
    dataDir,
    `select p.id, p.name, p.type, p.config, p.deleted_at from properties p join data_sources s on s.id = p.data_source_id where s.database_id = ? order by p.position`,
    databaseId,
  );
}
function propId(dataDir: string, databaseId: string, name: string): string {
  const p = props(dataDir, databaseId).find((x) => x.name === name);
  if (!p) throw new Error(`no property ${name}`);
  return p.id;
}
function value(dataDir: string, rowId: string, propertyId: string): unknown {
  const r = readDb<{ value: string }>(dataDir, 'select value from property_values where page_id = ? and property_id = ?', rowId, propertyId)[0];
  return r ? JSON.parse(r.value) : undefined;
}
function rowByTitle(dataDir: string, databaseId: string, title: string): { id: string; trashed_at: string | null } {
  const r = readDb<{ id: string; trashed_at: string | null }>(dataDir, 'select id, trashed_at from pages where parent_id = ? and title = ?', databaseId, title)[0];
  if (!r) throw new Error(`no row ${title}`);
  return r;
}
const cell = (page: Page, rowId: string, propertyId: string): Locator => page.locator(`[data-testid="db-cell"][data-row-id="${rowId}"][data-prop-id="${propertyId}"]`);

async function addProperty(page: Page, scope: Locator, name: string, type: string): Promise<void> {
  await scope.getByTestId('add-property-button').click();
  const panel = page.getByTestId('add-property');
  await expect(panel.getByTestId('new-property-name')).toBeFocused();
  await page.keyboard.type(name);
  await panel.locator(`[data-testid="type-option"][data-type="${type}"]`).click();
  await expect(panel).toBeHidden();
  await expect(scope.locator('[data-testid="db-column"]', { hasText: name })).toBeVisible();
}

async function newRow(page: Page, scope: Locator, title: string): Promise<void> {
  await scope.getByTestId('new-row-button').click();
  const input = scope.getByTestId('cell-input');
  await expect(input).toBeFocused();
  await page.keyboard.type(title);
  await page.keyboard.press('Enter');
  await expect(scope.getByTestId('cell-input')).toHaveCount(0);
}

test('D0: full-page database, every D0 type, sort, filter, second view, restart, search, row page', async () => {
  test.setTimeout(240_000);
  const dataDir = freshDataDir();
  let run = await launch(dataDir);
  let { page } = run;

  // --- an empty page becomes a database ---
  await newPage(page, 'Fuel log');
  await page.getByTestId('starter-database').click();
  const view = page.getByTestId('database-view');
  await expect(view).toBeVisible();
  const dbId = (await view.getAttribute('data-database-id'))!;
  expect(readDb<{ kind: string; title: string }>(dataDir, 'select kind, title from pages where id = ?', dbId)).toEqual([{ kind: 'database', title: 'Fuel log' }]);
  expect(props(dataDir, dbId).map((p) => [p.name, p.type])).toEqual([['Name', 'title'], ['Tags', 'multi_select']]);

  // --- rows: New, type the title, Enter; then a letter on the focused cell starts editing it again ---
  await newRow(page, view, 'Diesel Colombo');
  const diesel = rowByTitle(dataDir, dbId, 'Diesel Colombo').id;
  const title = propId(dataDir, dbId, 'Name');
  await expect(cell(page, diesel, title)).toBeFocused();
  await page.keyboard.type(' trip'); // a letter on a focused cell is not lost: it opens the editor with it
  await expect(view.getByTestId('cell-input')).toHaveValue(' trip');
  await page.keyboard.press('Escape'); // Escape drops it and comes back to the cell
  await expect(cell(page, diesel, title)).toBeFocused();
  await page.keyboard.press('Enter');
  await page.keyboard.press('End');
  await page.keyboard.type(' A1');
  await page.keyboard.press('Enter');
  await expect.poll(() => readDb<{ title: string }>(dataDir, 'select title from pages where id = ?', diesel)[0]?.title).toBe('Diesel Colombo A1');

  // --- properties of every D0 type ---
  await addProperty(page, view, 'Amount', 'number');
  await addProperty(page, view, 'Kind', 'select');
  await addProperty(page, view, 'When', 'date');
  await addProperty(page, view, 'Paid', 'checkbox');
  await addProperty(page, view, 'Notes', 'text');
  const amount = propId(dataDir, dbId, 'Amount');
  const kind = propId(dataDir, dbId, 'Kind');
  const when = propId(dataDir, dbId, 'When');
  const paid = propId(dataDir, dbId, 'Paid');
  const notes = propId(dataDir, dbId, 'Notes');
  const tags = propId(dataDir, dbId, 'Tags');

  // number: click, type, Enter; a bad number is refused with a message and nothing is lost
  await cell(page, diesel, amount).click();
  await page.keyboard.type('nine');
  await page.keyboard.press('Enter');
  await expect(view.getByTestId('cell-error')).toBeVisible();
  await page.keyboard.press('Control+A');
  await page.keyboard.type('9,000.50');
  await page.keyboard.press('Enter');
  await expect.poll(() => value(dataDir, diesel, amount)).toBe(9000.5);
  // Tab from an editor saves and moves right: straight into Kind's picker by typing
  await cell(page, diesel, amount).click();
  await page.keyboard.press('Tab');
  await expect(cell(page, diesel, kind)).toBeFocused();

  // select: typing on the cell opens the picker with that letter; Enter adds the option and picks it
  await page.keyboard.type('Fuel');
  await expect(page.getByTestId('option-search')).toHaveValue('Fuel');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('option-picker')).toBeHidden();
  const kindOptions = () => (JSON.parse(props(dataDir, dbId).find((p) => p.id === kind)!.config) as { options: { id: string; name: string }[] }).options;
  await expect.poll(() => kindOptions().map((o) => o.name)).toEqual(['Fuel']);
  await expect.poll(() => value(dataDir, diesel, kind)).toBe(kindOptions()[0]!.id);
  await expect(cell(page, diesel, kind)).toBeFocused(); // back on the cell after the picker
  // multi-select: two new tags, then Escape
  await cell(page, diesel, tags).click();
  await page.keyboard.type('urgent');
  await page.keyboard.press('Enter');
  await page.keyboard.type('colombo');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Escape');
  await expect.poll(() => (value(dataDir, diesel, tags) as string[] | undefined)?.length).toBe(2);
  await expect(cell(page, diesel, tags).getByTestId('option-chip')).toHaveCount(2);
  // date
  await cell(page, diesel, when).click();
  await page.getByTestId('date-start').fill('2026-12-01');
  await page.getByTestId('date-done').click();
  await expect.poll(() => value(dataDir, diesel, when)).toEqual({ start: '2026-12-01', end: null });
  // checkbox: a click ticks, Space unticks and ticks again
  await cell(page, diesel, paid).click();
  await expect.poll(() => value(dataDir, diesel, paid)).toBe(true);
  await page.keyboard.press('Space');
  await expect.poll(() => value(dataDir, diesel, paid)).toBeUndefined();
  await page.keyboard.press('Space');
  await expect.poll(() => value(dataDir, diesel, paid)).toBe(true);
  // text, then a marker typed after the editor closes goes into the next cell's editor
  await cell(page, diesel, notes).click();
  await page.keyboard.type('pump 4');
  await page.keyboard.press('Enter');
  await page.keyboard.press('ArrowLeft'); // at once: an arrow pressed while the cell saves is not lost
  await expect(cell(page, diesel, paid)).toBeFocused();
  await expect.poll(() => value(dataDir, diesel, notes)).toEqual([{ type: 'text', text: 'pump 4' }]);

  // --- two more rows ---
  await newRow(page, view, 'Lunch');
  const lunch = rowByTitle(dataDir, dbId, 'Lunch').id;
  await cell(page, lunch, amount).click();
  await page.keyboard.type('1500');
  await page.keyboard.press('Enter');
  await cell(page, lunch, kind).click();
  await page.keyboard.type('Meals');
  await page.keyboard.press('Enter');
  await newRow(page, view, 'Petrol Kandy');
  const petrol = rowByTitle(dataDir, dbId, 'Petrol Kandy').id;
  await cell(page, petrol, amount).click();
  await page.keyboard.type('12000');
  await page.keyboard.press('Enter');
  await cell(page, petrol, kind).click();
  await page.keyboard.type('Fu');
  await page.keyboard.press('Enter'); // picks the existing "Fuel"
  await expect.poll(() => value(dataDir, petrol, kind)).toBe(kindOptions()[0]!.id);
  await expect.poll(() => kindOptions().length).toBe(2);

  const titlesShown = () => view.getByTestId('db-row').evaluateAll((rows) => rows.map((r) => r.querySelector('[data-type="title"]')?.textContent?.replace('Open', '').trim()));
  await expect.poll(titlesShown).toEqual(['Diesel Colombo A1', 'Lunch', 'Petrol Kandy']);

  // --- reorder by the row menu: Lunch up ---
  await view.locator(`[data-testid="db-row"][data-row-id="${lunch}"]`).hover();
  await view.locator(`[data-testid="db-row"][data-row-id="${lunch}"] [data-testid="row-handle"]`).click();
  await page.getByTestId('row-menu').getByText('Move up').click();
  await expect.poll(titlesShown).toEqual(['Lunch', 'Diesel Colombo A1', 'Petrol Kandy']);

  // --- one sort: Amount, descending ---
  await view.getByTestId('sort-button').click();
  await page.getByTestId('sort-add').click();
  await page.getByTestId('sort-property').selectOption({ label: 'Amount' });
  await page.getByTestId('sort-direction').selectOption('descending');
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('sort-editor')).toBeHidden();
  await expect.poll(titlesShown).toEqual(['Petrol Kandy', 'Diesel Colombo A1', 'Lunch']);

  // --- one simple filter: Kind is Fuel ---
  await view.getByTestId('filter-button').click();
  await page.getByTestId('filter-add').click();
  await page.getByTestId('filter-property').selectOption({ label: 'Kind' });
  await page.getByTestId('filter-value-option').selectOption({ label: 'Fuel' });
  await page.keyboard.press('Escape');
  await expect.poll(titlesShown).toEqual(['Petrol Kandy', 'Diesel Colombo A1']);
  await expect(view.getByTestId('filter-chip')).toHaveText(/Kind: is Fuel/);
  // a row added in the filtered view takes the filter's value, so it stays in view
  await newRow(page, view, 'Diesel Galle');
  const galle = rowByTitle(dataDir, dbId, 'Diesel Galle').id;
  await expect.poll(() => value(dataDir, galle, kind)).toBe(kindOptions()[0]!.id);

  // --- a second saved view, renamed, without the filter ---
  await view.getByTestId('view-add').click();
  await expect(view.getByTestId('view-tab')).toHaveCount(2);
  await view.getByTestId('view-tab').nth(1).dblclick();
  await expect(page.getByTestId('view-name')).toBeFocused();
  await page.keyboard.press('Control+A');
  await page.keyboard.type('Everything');
  await page.keyboard.press('Enter');
  await expect(view.getByTestId('view-tab').nth(1)).toHaveText(/Everything/);
  await expect.poll(titlesShown).toEqual(['Lunch', 'Diesel Colombo A1', 'Petrol Kandy', 'Diesel Galle']);
  const views = readDb<{ name: string; config: string }>(dataDir, 'select name, config from views where database_id = ? order by position', dbId);
  expect(views.map((v) => v.name)).toEqual(['Table', 'Everything']);
  expect(JSON.parse(views[0]!.config).sorts).toEqual([{ propertyId: amount, direction: 'descending' }]);
  expect(JSON.parse(views[0]!.config).filter.items).toHaveLength(1);

  // --- restart: everything comes back ---
  await closeApp(run);
  run = await launch(dataDir);
  page = run.page;
  await page.getByTestId('sidebar').getByText('Fuel log').click();
  const view2 = page.getByTestId('database-view');
  await expect(view2).toBeVisible();
  await expect(view2.getByTestId('view-tab')).toHaveCount(2);
  await view2.getByTestId('view-tab').first().click();
  await expect.poll(() => view2.getByTestId('db-row').count()).toBe(3);
  await expect(cell(page, diesel, amount)).toHaveText('9000.5');
  await expect(cell(page, diesel, kind).getByTestId('option-chip')).toHaveText('Fuel');
  await expect(cell(page, diesel, when)).toHaveText('December 1, 2026');
  await expect(cell(page, diesel, paid).getByTestId('checkbox-cell')).toHaveAttribute('aria-checked', 'true');
  await expect(cell(page, diesel, notes)).toHaveText('pump 4');

  // --- search finds a row by its title ---
  await page.keyboard.press('Control+p');
  await page.keyboard.type('Petrol');
  await expect(page.getByTestId('search-result').first()).toContainText('Petrol Kandy');
  await page.keyboard.press('Escape');

  // --- open a row as a page: properties above its own body; type in the body ---
  await view2.locator(`[data-testid="db-row"][data-row-id="${petrol}"]`).hover();
  await view2.locator(`[data-testid="db-row"][data-row-id="${petrol}"] [data-testid="row-open"]`).click();
  await expect(page.getByTestId('page-view')).toHaveAttribute('data-page-id', petrol);
  await expect(page.getByTestId('row-properties')).toBeVisible();
  await expect(page.locator(`[data-testid="row-property"][data-prop-id="${amount}"]`)).toContainText('12000');
  // change a value from the row page
  await page.locator(`[data-testid="row-cell"][data-prop-id="${notes}"]`).click();
  await page.keyboard.type('receipt lost');
  await page.keyboard.press('Enter');
  await expect.poll(() => value(dataDir, petrol, notes)).toEqual([{ type: 'text', text: 'receipt lost' }]);
  // its body is an ordinary page: click into the editor and type a marker
  await page.locator('.bn-editor').click();
  await page.keyboard.type('ROWBODY marker');
  await expect.poll(() => readDb<{ t: string }>(dataDir, "select group_concat(plain_text, ' ') as t from blocks where page_id = ?", petrol)[0]?.t ?? '').toContain('ROWBODY marker');
  // a checkbox ticked (and unticked) by mouse keeps focus: the letters typed next still reach the page
  await page.locator(`[data-testid="row-cell"][data-prop-id="${paid}"]`).click();
  await page.locator(`[data-testid="row-cell"][data-prop-id="${paid}"]`).click();
  await page.keyboard.type('AFTERTICK word');
  await expect.poll(() => readDb<{ t: string }>(dataDir, "select group_concat(plain_text, ' ') as t from blocks where page_id = ?", petrol)[0]?.t ?? '').toContain('AFTERTICK word');
  // the breadcrumb shows the database above the row
  await expect(page.getByTestId('breadcrumb')).toContainText('Fuel log');

  // --- back to the database: delete a property (to the bin) and a row (to the trash) ---
  await page.getByTestId('sidebar').getByText('Fuel log').click();
  const view3 = page.getByTestId('database-view');
  await view3.getByTestId('view-tab').first().click();
  await view3.locator(`[data-testid="db-column"][data-prop-id="${notes}"]`).click();
  await page.getByTestId('prop-delete').click();
  await page.getByTestId('confirm-ok').click();
  await expect(view3.locator(`[data-testid="db-column"][data-prop-id="${notes}"]`)).toHaveCount(0);
  await expect.poll(() => props(dataDir, dbId).find((p) => p.id === notes)?.deleted_at ?? null).not.toBeNull();
  await view3.locator(`[data-testid="db-row"][data-row-id="${galle}"]`).hover();
  await view3.locator(`[data-testid="db-row"][data-row-id="${galle}"] [data-testid="row-handle"]`).click();
  await page.getByTestId('row-menu').getByText('Delete').click();
  await expect(view3.locator(`[data-testid="db-row"][data-row-id="${galle}"]`)).toHaveCount(0);
  await expect.poll(() => rowByTitle(dataDir, dbId, 'Diesel Galle').trashed_at).not.toBeNull();
  // rename a property from its menu, then a marker in a cell after the menu closed
  await view3.locator(`[data-testid="db-column"][data-prop-id="${amount}"]`).click();
  await expect(page.getByTestId('property-name')).toBeFocused();
  await page.keyboard.press('Control+A');
  await page.keyboard.type('Cost');
  await page.keyboard.press('Enter');
  await expect.poll(() => props(dataDir, dbId).find((p) => p.id === amount)?.name).toBe('Cost');
  await cell(page, diesel, amount).click();
  await page.keyboard.press('Control+A');
  await page.keyboard.type('9100');
  await page.keyboard.press('Enter');
  await expect.poll(() => value(dataDir, diesel, amount)).toBe(9100);

  expect(run.problems).toEqual([]);
  await closeApp(run);
});

test('D0: inline database inside a page, survives a restart, the page around it keeps its typing', async () => {
  test.setTimeout(180_000);
  const dataDir = freshDataDir();
  let run = await launch(dataDir);
  let { page } = run;

  const hostId = await newPage(page, 'Weekly plan');
  await page.keyboard.type('Before the table');
  await page.keyboard.press('Enter');
  await page.keyboard.type('/database');
  await expect(page.locator('.bn-suggestion-menu-item').first()).toContainText('Database');
  await page.keyboard.press('Enter');
  const inline = page.getByTestId('inline-database');
  await expect(inline).toBeVisible();
  const dbId = (await inline.getAttribute('data-database-id'))!;
  await expect.poll(() => readDb<{ type: string; ref_page_id: string }>(dataDir, "select type, ref_page_id from blocks where page_id = ? and type = 'child_database'", hostId)).toEqual([
    { type: 'child_database', ref_page_id: dbId },
  ]);
  expect(readDb<{ is_inline: number; parent_id: string }>(dataDir, 'select d.is_inline, p.parent_id from databases d join pages p on p.id = d.page_id where d.page_id = ?', dbId)).toEqual([{ is_inline: 1, parent_id: hostId }]);

  // rows typed inside the page's editor go to the database, not into the page text
  await newRow(page, inline, 'Sweep the yard');
  await newRow(page, inline, 'Buy rice');
  await expect.poll(() => readDb<{ title: string }>(dataDir, 'select title from pages where parent_id = ? order by position', dbId).map((r) => r.title)).toEqual(['Sweep the yard', 'Buy rice']);
  expect(readDb<{ t: string }>(dataDir, "select group_concat(plain_text, '|') as t from blocks where page_id = ?", hostId)[0]?.t ?? '').not.toContain('Sweep');

  // a property and a checkbox value, inline
  await addProperty(page, inline, 'Done', 'checkbox');
  const done = propId(dataDir, dbId, 'Done');
  const rice = rowByTitle(dataDir, dbId, 'Buy rice').id;
  await cell(page, rice, done).click();
  await expect.poll(() => value(dataDir, rice, done)).toBe(true);

  // typing in the page's own text still works after using the table
  await page.locator('.bn-editor [data-content-type="paragraph"]').first().click();
  await page.keyboard.press('End');
  await page.keyboard.type(' MARKER1');
  await expect.poll(() => readDb<{ t: string }>(dataDir, "select group_concat(plain_text, '|') as t from blocks where page_id = ?", hostId)[0]?.t ?? '').toContain('Before the table MARKER1');

  // the sidebar shows the database under the page, marked as a database
  await expect(page.getByTestId('sidebar').getByText('Weekly plan')).toBeVisible();

  await closeApp(run);
  run = await launch(dataDir);
  page = run.page;
  await page.getByTestId('sidebar').getByText('Weekly plan').click();
  const inline2 = page.getByTestId('inline-database');
  await expect(inline2).toBeVisible();
  await expect(inline2.getByTestId('db-row')).toHaveCount(2);
  await expect(cell(page, rice, done).getByTestId('checkbox-cell')).toHaveAttribute('aria-checked', 'true');

  // open it as a full page from its title
  await inline2.getByTestId('inline-db-open').click();
  await expect(page.getByTestId('database-view')).toBeVisible();
  await expect(page.getByTestId('page-title')).toHaveValue('');
  await page.getByTestId('page-title').click();
  await page.keyboard.type('Chores');
  await page.keyboard.press('Enter');
  await expect.poll(() => readDb<{ title: string }>(dataDir, 'select title from pages where id = ?', dbId)[0]?.title).toBe('Chores');

  expect(run.problems).toEqual([]);
  await closeApp(run);
});

test('D0: a new row that does not fit the filter stays until left; a sort that moves it keeps the focus; Backspace never wipes at once', async () => {
  test.setTimeout(180_000);
  const dataDir = freshDataDir();
  const run = await launch(dataDir);
  const { page } = run;
  await newPage(page, 'Stock');
  await page.getByTestId('starter-database').click();
  const view = page.getByTestId('database-view');
  await expect(view).toBeVisible();
  const dbId = (await view.getAttribute('data-database-id'))!;
  await addProperty(page, view, 'Qty', 'number');
  const qty = propId(dataDir, dbId, 'Qty');
  const title = propId(dataDir, dbId, 'Name');
  await newRow(page, view, 'Bolts');
  const bolts = rowByTitle(dataDir, dbId, 'Bolts').id;
  await cell(page, bolts, qty).click();
  await page.keyboard.type('50');
  await page.keyboard.press('Enter');

  // filter Qty > 10: a new row (empty Qty) cannot match it, yet its title is typed and kept
  await view.getByTestId('filter-button').click();
  await page.getByTestId('filter-add').click();
  await page.getByTestId('filter-property').selectOption({ label: 'Qty' });
  await page.getByTestId('filter-condition').selectOption({ label: '>' });
  await page.getByTestId('filter-value').fill('10');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Escape');
  await expect.poll(() => view.getByTestId('db-row').count()).toBe(1);
  await newRow(page, view, 'Nuts');
  const nuts = rowByTitle(dataDir, dbId, 'Nuts').id;
  await expect(view.locator(`[data-testid="db-row"][data-row-id="${nuts}"]`)).toBeVisible();
  await expect(cell(page, nuts, title)).toBeFocused();
  // still there: give it a quantity that fits, by keys
  await page.keyboard.press('ArrowRight'); // Tags
  await page.keyboard.press('ArrowRight'); // Qty
  await expect(cell(page, nuts, qty)).toBeFocused();
  await page.keyboard.type('20');
  await page.keyboard.press('Enter');
  await expect.poll(() => value(dataDir, nuts, qty)).toBe(20);
  // a second new row that does not fit vanishes only once left
  await newRow(page, view, 'Washers');
  const washers = rowByTitle(dataDir, dbId, 'Washers').id;
  await expect(view.locator(`[data-testid="db-row"][data-row-id="${washers}"]`)).toBeVisible();
  await page.getByTestId('page-title').click();
  await expect(view.locator(`[data-testid="db-row"][data-row-id="${washers}"]`)).toHaveCount(0);
  expect(rowByTitle(dataDir, dbId, 'Washers').trashed_at).toBeNull();

  // sort by Name: renaming a row moves it; the keys typed next still go into its cell
  await view.getByTestId('filter-chip').click();
  await page.getByTestId('filter-remove').click();
  await page.keyboard.press('Escape');
  await view.locator(`[data-testid="db-column"][data-prop-id="${title}"]`).click();
  await page.getByTestId('prop-sort-asc').click();
  await cell(page, bolts, title).click();
  await page.keyboard.press('Control+A');
  await page.keyboard.type('Zinc bolts');
  await page.keyboard.press('Enter');
  await expect.poll(() => view.getByTestId('db-row').last().getAttribute('data-row-id')).toBe(bolts);
  await page.keyboard.type('X');
  await expect(view.getByTestId('cell-input')).toHaveValue('X');
  await page.keyboard.press('Escape');

  // Backspace on a cell opens an empty editor; Escape brings the value back; Enter would save it empty
  await expect(cell(page, bolts, title)).toBeFocused();
  await page.keyboard.press('Backspace');
  await expect(view.getByTestId('cell-input')).toHaveValue('');
  await page.keyboard.press('Escape');
  await expect.poll(() => readDb<{ title: string }>(dataDir, 'select title from pages where id = ?', bolts)[0]?.title).toBe('Zinc bolts');
  await cell(page, bolts, qty).click();
  await page.keyboard.press('Escape');
  await page.keyboard.press('Delete');
  await page.keyboard.press('Enter');
  await expect.poll(() => value(dataDir, bolts, qty)).toBeUndefined();

  expect(run.problems).toEqual([]);
  await closeApp(run);
});
