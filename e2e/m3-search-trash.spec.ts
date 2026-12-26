// Milestone M3 (search, links and trash), end to end on the BUILT app. Each feature is driven in
// the window, then checked on disk and again after a restart where it stores something.
import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { keysBetween } from '../src/data/order.ts';
import { uuidv7 } from '../src/data/ids.ts';
import { closeApp, freshDataDir, launch, SHOTS_DIR } from './launch.ts';
import { caretAtEnd, newPage, readDb, saved, slash } from './helpers.ts';

mkdirSync(SHOTS_DIR, { recursive: true });
const shot = (name: string): string => join(SHOTS_DIR, name);

interface PageRow {
  id: string;
  parent_id: string | null;
  title: string;
  trashed_at: string | null;
}
const pageRows = (dataDir: string): PageRow[] => readDb<PageRow>(dataDir, 'select id, parent_id, title, trashed_at from pages order by title');

/** Writes to the database while the app is closed (to make a page look old). */
function writeDb(dataDir: string, sql: string, ...params: string[]): void {
  const db = new DatabaseSync(join(dataDir, 'notes.db'));
  try {
    db.prepare(sql).run(...params);
  } finally {
    db.close();
  }
}

/** Setup only: makes a page through the window's own command channel, with optional lines of text. */
async function make(page: Page, title: string, parentId: string | null = null, lines: string[] = []): Promise<string> {
  const res = await page.evaluate(([t, p]) => window.notes.invoke('page.create', { parentId: p, title: t }), [title, parentId] as const);
  if (!res.ok) throw new Error(res.message);
  const id = res.value.page.id;
  if (lines.length > 0) {
    const keys = keysBetween(null, null, lines.length);
    const upserts = lines.map((text, i) => ({ id: uuidv7(), parentBlockId: null, type: 'paragraph' as const, props: {}, content: [{ type: 'text' as const, text }], position: keys[i]! }));
    const saved = await page.evaluate((input) => window.notes.invoke('blocks.save', input), { pageId: id, baseRevision: res.value.page.revision, upserts, deletes: [] });
    if (!saved.ok) throw new Error(saved.message);
  }
  return id;
}

const row = (page: Page, id: string) => page.locator(`[data-testid="tree-row"][data-page-id="${id}"]`);
const trashRow = (page: Page, id: string) => page.locator(`[data-testid="trash-row"][data-page-id="${id}"]`);

async function rowMenu(page: Page, id: string, item: string): Promise<void> {
  await row(page, id).hover();
  await row(page, id).getByTestId('tree-row-menu').click();
  await page.locator(`[data-testid="row-menu"] [data-item="${item}"]`).click();
}

async function openTrash(page: Page): Promise<void> {
  if (!(await page.getByTestId('trash-panel').isVisible())) await page.getByTestId('open-trash').click();
  await expect(page.getByTestId('trash-panel')).toBeVisible();
}

async function confirm(page: Page): Promise<void> {
  await expect(page.getByTestId('confirm-dialog')).toBeVisible();
  await expect(page.getByTestId('confirm-cancel')).toBeFocused();
  await page.getByTestId('confirm-ok').click();
  await expect(page.getByTestId('confirm-dialog')).toBeHidden();
}

async function openSearch(page: Page): Promise<void> {
  await page.keyboard.press('Control+p');
  await expect(page.getByTestId('search-dialog')).toBeVisible();
}

const resultIds = (page: Page) => page.getByTestId('search-result').evaluateAll((els) => els.map((e) => `${e.getAttribute('data-page-id')}:${e.getAttribute('data-block-id') ?? 'title'}`));

test('trash: list, search, restore (to the top level when the parent is still trashed), banner, delete for good, empty trash, purge', async () => {
  const dataDir = freshDataDir();
  let run = await launch(dataDir);
  let { page } = run;
  const alpha = await make(page, 'Alpha');
  const bravo = await make(page, 'Bravo', alpha);
  const charlie = await make(page, 'Charlie');
  await expect(row(page, charlie)).toBeVisible();

  // the trash starts empty
  await openTrash(page);
  await expect(page.getByTestId('trash-empty')).toHaveText('The trash is empty');
  await expect(page.getByTestId('trash-empty-all')).toBeDisabled();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('trash-panel')).toBeHidden();

  // trash the sub-page first, then its parent: two entries in the trash
  await row(page, alpha).locator('[data-testid="tree-row-toggle"]').click().catch(() => undefined);
  await page.evaluate((id) => window.notes.invoke('page.trash', { pageId: id }), bravo);
  await rowMenu(page, alpha, 'trash');
  await expect(row(page, alpha)).toBeHidden();
  await openTrash(page);
  await expect(page.getByTestId('trash-row')).toHaveCount(2);
  await expect(trashRow(page, bravo).getByTestId('trash-row-parent')).toHaveText('was inside Alpha');
  await expect(trashRow(page, bravo).getByTestId('trash-row-date')).toContainText('deleted');
  await expect(page.getByTestId('trash-panel')).toContainText('Pages are removed for good after 30 days');

  // search inside the trash
  await page.getByTestId('trash-search').fill('alp');
  await expect(page.getByTestId('trash-row')).toHaveCount(1);
  await expect(trashRow(page, alpha)).toBeVisible();
  await page.getByTestId('trash-search').fill('zzz');
  await expect(page.getByTestId('trash-empty')).toHaveText('Nothing in the trash matches');
  // Esc clears the box first, then closes
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('trash-search')).toHaveValue('');
  await expect(page.getByTestId('trash-row')).toHaveCount(2);
  await page.screenshot({ path: shot('S11-trash.png') });

  // restore Bravo while Alpha is still in the trash: it goes to the top level and says so
  await trashRow(page, bravo).getByTestId('trash-restore').click();
  await expect(page.getByTestId('trash-announce')).toHaveText('Restored Bravo to the top level: the page it was inside is still in the trash');
  await expect(page.getByTestId('trash-row')).toHaveCount(1);
  await expect(row(page, bravo)).toBeVisible();
  expect(pageRows(dataDir).find((p) => p.id === bravo)).toMatchObject({ parent_id: null, trashed_at: null });

  // restart: Bravo stays restored, Alpha stays in the trash
  await closeApp(run);
  run = await launch(dataDir);
  page = run.page;
  await expect(row(page, bravo)).toBeVisible();
  await expect(row(page, alpha)).toBeHidden();

  // open the trashed page from the trash: read-only, with the banner
  await openTrash(page);
  await trashRow(page, alpha).click();
  await expect(page.getByTestId('trash-panel')).toBeHidden();
  await expect(page.getByTestId('trash-banner')).toContainText('This page is in the trash.');
  await expect(page.getByTestId('page-title')).toHaveAttribute('readonly', '');
  await expect(page.locator('.bn-editor')).toHaveAttribute('contenteditable', 'false');
  await page.screenshot({ path: shot('S11-banner.png') });
  // Restore from the banner
  await page.getByTestId('banner-restore').click();
  await expect(page.getByTestId('trash-banner')).toBeHidden();
  await expect(page.locator('.bn-editor')).toHaveAttribute('contenteditable', 'true');
  await expect(row(page, alpha)).toBeVisible();
  expect(pageRows(dataDir).find((p) => p.id === alpha)?.trashed_at).toBeNull();

  // Delete for good from the banner (with a confirmation that can be cancelled)
  await rowMenu(page, charlie, 'trash');
  await openTrash(page);
  await trashRow(page, charlie).click();
  await expect(page.getByTestId('trash-banner')).toBeVisible();
  await page.getByTestId('banner-delete').click();
  await expect(page.getByTestId('confirm-dialog')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('confirm-dialog')).toBeHidden();
  expect(pageRows(dataDir).some((p) => p.id === charlie)).toBe(true);
  await page.getByTestId('banner-delete').click();
  await page.screenshot({ path: shot('S11-confirm.png') });
  await confirm(page);
  await expect(page.getByTestId('page-view')).toBeHidden();
  expect(pageRows(dataDir).some((p) => p.id === charlie)).toBe(false);

  // delete for good from a trash row
  const delta = await make(page, 'Delta');
  await rowMenu(page, delta, 'trash');
  await openTrash(page);
  await trashRow(page, delta).getByTestId('trash-delete').click();
  await confirm(page);
  await expect(page.getByTestId('trash-announce')).toHaveText('Deleted Delta for good');
  await expect(page.getByTestId('trash-empty')).toHaveText('The trash is empty');
  expect(pageRows(dataDir).some((p) => p.id === delta)).toBe(false);
  await page.keyboard.press('Escape');

  // Empty trash: everything in it goes, live pages stay
  await rowMenu(page, alpha, 'trash');
  await rowMenu(page, bravo, 'trash');
  const echo = await make(page, 'Echo');
  await openTrash(page);
  await expect(page.getByTestId('trash-row')).toHaveCount(2);
  await page.getByTestId('trash-empty-all').click();
  await expect(page.getByTestId('confirm-dialog')).toContainText('Delete all 2 pages in the trash for good?');
  await confirm(page);
  await expect(page.getByTestId('trash-empty')).toHaveText('The trash is empty');
  expect(pageRows(dataDir).map((p) => p.title)).toEqual(['Echo']);

  // purge at start: a page trashed more than 30 days ago is gone after a restart
  const foxtrot = await make(page, 'Foxtrot');
  await page.evaluate((id) => window.notes.invoke('page.trash', { pageId: id }), foxtrot);
  const golf = await make(page, 'Golf');
  await page.evaluate((id) => window.notes.invoke('page.trash', { pageId: id }), golf);
  await closeApp(run);
  writeDb(dataDir, 'update pages set trashed_at = ? where id = ?', new Date(Date.now() - 31 * 86_400_000).toISOString(), foxtrot);
  run = await launch(dataDir);
  page = run.page;
  await expect(row(page, echo)).toBeVisible();
  const titles = pageRows(dataDir).map((p) => p.title);
  expect(titles).toEqual(['Echo', 'Golf']);
  await openTrash(page);
  await expect(page.getByTestId('trash-row')).toHaveCount(1);
  await expect(trashRow(page, golf)).toBeVisible();
  await closeApp(run);
  expect(run.problems).toEqual([]);
});

test('search window: recent pages, titles only, inside this page, edited date, sorts, jump to the block', async () => {
  const dataDir = freshDataDir();
  let run = await launch(dataDir);
  let { page } = run;
  const garden = await make(page, 'Garden notes', null, ['Intro line', 'Plant the kiwi vines in spring', 'Water weekly']);
  const shed = await make(page, 'Shed', garden, ['A kiwi crate sits here']);
  const recipes = await make(page, 'Kiwi recipes', null, ['Slice and serve']);
  const old = await make(page, 'Old diary', null, ['A kiwi from long ago']);
  await closeApp(run);
  // make one page look edited and created 60 days ago, another created 10 days ago
  writeDb(dataDir, 'update pages set updated_at = ?, created_at = ? where id = ?', new Date(Date.now() - 60 * 86_400_000).toISOString(), new Date(Date.now() - 60 * 86_400_000).toISOString(), old);
  writeDb(dataDir, 'update pages set created_at = ? where id = ?', new Date(Date.now() - 10 * 86_400_000).toISOString(), garden);
  run = await launch(dataDir);
  page = run.page;

  // open Garden notes from the sidebar, then the search window shows recent pages first
  await row(page, garden).click();
  await expect(page.getByTestId('page-view')).toHaveAttribute('data-page-id', garden);
  await openSearch(page);
  await expect(page.getByTestId('search-dialog')).toContainText('Recent');
  await expect(page.getByTestId('search-result').first()).toHaveAttribute('data-page-id', garden);

  await page.getByTestId('search-input').fill('kiwi');
  // the title "Kiwi recipes" and three lines of text
  await expect(page.getByTestId('search-result')).toHaveCount(4);
  // best match: the title match comes first
  expect((await resultIds(page))[0]).toBe(`${recipes}:title`);

  // titles only
  await page.getByTestId('search-title-only').click();
  await expect(page.getByTestId('search-title-only')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('search-result')).toHaveCount(1);
  await expect(page.getByTestId('search-result')).toHaveAttribute('data-page-id', recipes);
  await page.getByTestId('search-title-only').click();

  // inside this page and its sub-pages
  await page.getByTestId('search-in-page').click();
  await expect(page.getByTestId('search-in-page')).toHaveText('In: Garden notes');
  await expect(page.getByTestId('search-result')).toHaveCount(2);
  expect(new Set((await resultIds(page)).map((r) => r.split(':')[0]))).toEqual(new Set([garden, shed]));
  await page.getByTestId('search-in-page').click();

  // edited in the last 7 days leaves out the old page
  await page.getByTestId('search-edited').selectOption('week');
  await expect(page.getByTestId('search-result')).toHaveCount(3);
  expect((await resultIds(page)).some((r) => r.startsWith(old))).toBe(false);
  await page.getByTestId('search-edited').selectOption('any');
  await expect(page.getByTestId('search-result')).toHaveCount(4);

  // sorts: created (newest first) puts the 60-day-old page last; last edited too
  await page.getByTestId('search-sort').selectOption('created_desc');
  await expect.poll(async () => (await resultIds(page)).at(-1)?.split(':')[0]).toBe(old);
  const created = (await resultIds(page)).map((r) => r.split(':')[0]);
  expect(created.indexOf(garden)).toBeGreaterThan(created.indexOf(recipes));
  await page.getByTestId('search-sort').selectOption('edited_desc');
  await expect.poll(async () => (await resultIds(page)).at(-1)?.split(':')[0]).toBe(old);
  await page.screenshot({ path: shot('S09-filters.png') });

  // a text result opens its page, scrolls to the block and marks it
  await page.getByTestId('search-sort').selectOption('best');
  const hit = page.locator(`[data-testid="search-result"][data-page-id="${shed}"]`);
  await expect(hit).toHaveAttribute('data-block-id', /.+/);
  const blockId = (await hit.getAttribute('data-block-id')) ?? '';
  await hit.click();
  await expect(page.getByTestId('search-dialog')).toBeHidden();
  await expect(page.getByTestId('page-view')).toHaveAttribute('data-page-id', shed);
  const target = page.locator(`.bn-editor [data-id="${blockId}"] .bn-block-content`).first();
  await expect(page.getByTestId('jump-mark')).toHaveAttribute('data-block-id', blockId);
  await expect(target).toContainText('A kiwi crate sits here');
  await expect(target).toBeInViewport();
  expect(await page.evaluate(() => (CSS as unknown as { highlights: Map<string, unknown> }).highlights.has('jump-mark'))).toBe(true);
  await page.screenshot({ path: shot('S09-jump.png') });
  await expect(page.getByTestId('jump-mark')).toBeHidden({ timeout: 4000 });
  await closeApp(run);
  expect(run.problems).toEqual([]);
});

test('find on page: Ctrl+F, accents and case ignored, "n of m", Enter and Shift+Enter, opens a closed toggle, Esc', async () => {
  const run = await launch();
  const { page } = run;
  await newPage(page, 'Find me');
  await page.keyboard.type('Café one');
  await caretAtEnd(page);
  await page.keyboard.type('cafe two and CAFE three');
  await caretAtEnd(page);
  await slash(page, 'folding list', 'Folding list');
  await page.keyboard.type('Closed box');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Tab');
  await page.keyboard.type('hidden café four');
  const fold = page.locator('.bn-editor .bn-block-outer').filter({ hasText: 'Closed box' }).first().locator('.bn-toggle-button').first();
  await fold.click();
  await expect(fold).toHaveAttribute('aria-expanded', 'false');
  const inside = page.locator('.bn-editor').getByText('hidden café four');
  await expect(inside).toBeHidden();
  await saved(page);

  await page.keyboard.press('Control+f');
  await expect(page.getByTestId('find-bar')).toBeVisible();
  await expect(page.getByTestId('find-input')).toBeFocused();
  await page.keyboard.type('cafe');
  await expect(page.getByTestId('find-count')).toHaveText('1 of 4');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('find-count')).toHaveText('2 of 4');
  await page.keyboard.press('Shift+Enter');
  await expect(page.getByTestId('find-count')).toHaveText('1 of 4');
  await page.keyboard.press('Shift+Enter');
  // the fourth match is inside the closed toggle: it opens
  await expect(page.getByTestId('find-count')).toHaveText('4 of 4');
  await expect(inside).toBeVisible();
  await expect(fold).toHaveAttribute('aria-expanded', 'true');
  expect(await page.evaluate(() => (CSS as unknown as { highlights: Map<string, unknown> }).highlights.has('find-current'))).toBe(true);
  await page.screenshot({ path: shot('S10-find.png') });

  await page.getByTestId('find-input').fill('zebra');
  await expect(page.getByTestId('find-count')).toHaveText('No matches');
  await expect(page.getByTestId('find-input')).toHaveAttribute('aria-invalid', 'true');
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('find-bar')).toBeHidden();
  expect(await page.evaluate(() => (CSS as unknown as { highlights: Map<string, unknown> }).highlights.has('find-match'))).toBe(false);
  await closeApp(run);
  expect(run.problems).toEqual([]);
});

test('links: backlinks count and list, mention list and move-to leave out trashed pages, mention of a trashed or deleted page', async () => {
  const dataDir = freshDataDir();
  let run = await launch(dataDir);
  let { page } = run;
  const target = await make(page, 'Target page');
  const other = await make(page, 'Other page');
  await expect(row(page, other)).toBeVisible();

  // a page that mentions Target
  const source = await newPage(page, 'Source page');
  await page.keyboard.type('See @Targ');
  await expect(page.locator('.bn-suggestion-menu-item').filter({ hasText: 'Target page' })).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('page-mention')).toContainText('Target page');
  await saved(page);
  // no backlinks here: no button
  await expect(page.getByTestId('backlinks-button')).toHaveCount(0);

  // Target shows "1 page links here"; the list opens Source at the linking block
  await row(page, target).click();
  await expect(page.getByTestId('backlinks-button')).toHaveText('1 page links here');
  await page.getByTestId('backlinks-button').click();
  await expect(page.getByTestId('backlink-row')).toHaveText(['Source page']);
  await page.screenshot({ path: shot('S04-backlinks.png') });
  await page.getByTestId('backlink-row').click();
  await expect(page.getByTestId('page-view')).toHaveAttribute('data-page-id', source);
  const mark = page.getByTestId('jump-mark');
  await expect(mark).toBeVisible();
  const linked = await mark.getAttribute('data-block-id');
  await expect(page.locator(`.bn-editor [data-id="${linked}"] .bn-block-content`).first()).toContainText('See');

  // trash Target: the mention reads as in the trash and is not a link
  await rowMenu(page, target, 'trash');
  const mention = page.getByTestId('page-mention');
  await expect(mention).toContainText('Target page (in the trash)');
  await mention.click();
  await expect(page.getByTestId('page-view')).toHaveAttribute('data-page-id', source);

  // the "@" list and the move-to picker leave the trashed page out
  // caret into the body from the title (a click could land on the mention itself)
  await page.getByTestId('page-title').click();
  await page.keyboard.press('Enter');
  await page.keyboard.press('End');
  await page.keyboard.type(' @page');
  await expect(page.locator('.bn-suggestion-menu-item').filter({ hasText: 'Other page' })).toBeVisible();
  await expect(page.locator('.bn-suggestion-menu-item').filter({ hasText: 'Target page' })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await rowMenu(page, other, 'moveTo');
  await expect(page.getByTestId('move-to-dialog').or(page.getByRole('dialog'))).toBeVisible();
  await expect(page.getByRole('dialog')).toContainText('Source page');
  await expect(page.getByRole('dialog')).not.toContainText('Target page');
  await page.keyboard.press('Escape');

  // delete it for good: the mention reads "Page not found", also after a restart
  await openTrash(page);
  await trashRow(page, target).getByTestId('trash-delete').click();
  await confirm(page);
  await page.keyboard.press('Escape');
  await expect(mention).toHaveText('Page not found');
  await saved(page);
  await closeApp(run);
  run = await launch(dataDir);
  page = run.page;
  await expect(page.getByTestId('page-view')).toHaveAttribute('data-page-id', source);
  await expect(page.getByTestId('page-mention')).toHaveText('Page not found');
  await closeApp(run);
  expect(run.problems).toEqual([]);
});
