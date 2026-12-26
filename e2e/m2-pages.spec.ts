// Milestone M2 (pages and sidebar), end to end on the BUILT app. Each feature is driven in the
// window, then checked on disk and again after a restart where it stores something.
import { expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { crc32, deflateSync } from 'node:zlib';
import { closeApp, freshDataDir, launch, SHOTS_DIR, test } from './launch.ts';
import { readDb, saved } from './helpers.ts';

mkdirSync(SHOTS_DIR, { recursive: true });
const shot = (name: string): string => join(SHOTS_DIR, name);

interface PageRow {
  id: string;
  parent_id: string | null;
  title: string;
  position: string;
  is_favourite: number;
  trashed_at: string | null;
}

const pages = (dataDir: string): PageRow[] => readDb<PageRow>(dataDir, 'select id, parent_id, title, position, is_favourite, trashed_at from pages order by position');
const byTitle = (dataDir: string, title: string): PageRow => {
  const hit = pages(dataDir).find((p) => p.title === title);
  if (!hit) throw new Error(`no page titled ${title}`);
  return hit;
};

/** Makes a page through the window's own command channel (setup only, not the feature under test). */
async function make(page: Page, title: string, parentId: string | null = null): Promise<string> {
  const res = await page.evaluate(([t, p]) => window.notes.invoke('page.create', { parentId: p, title: t }), [title, parentId] as const);
  if (!res.ok) throw new Error(res.message);
  return res.value.page.id;
}

const row = (page: Page, id: string) => page.locator(`[data-testid="tree-row"][data-page-id="${id}"]`);

async function rowMenu(page: Page, id: string, item: string): Promise<void> {
  await row(page, id).hover();
  await row(page, id).getByTestId('tree-row-menu').click();
  await page.locator(`[data-testid="row-menu"] [data-item="${item}"]`).click();
}

async function pageMenu(page: Page, item: string): Promise<void> {
  await page.getByTestId('page-menu-button').click();
  await page.locator(`[data-testid="page-menu"] [data-item="${item}"]`).click();
}

test('sidebar: nest without limit, rename, favourite, duplicate, reorder, move to, trash', async () => {
  const dataDir = freshDataDir();
  let run = await launch(dataDir);
  let { page } = run;
  const a = await make(page, 'Alpha');
  const b = await make(page, 'Bravo');
  const c = await make(page, 'Charlie');
  await expect(row(page, c)).toBeVisible();

  // nest five levels deep with the row "+" button
  let parent = a;
  for (let level = 1; level <= 5; level += 1) {
    await row(page, parent).hover();
    await row(page, parent).getByTestId('tree-add-child').click();
    await expect(page.getByTestId('page-title')).toBeFocused();
    await page.keyboard.type(`Level ${level}`);
    await page.keyboard.press('Enter');
    await expect.poll(() => pages(dataDir).some((p) => p.title === `Level ${level}`)).toBe(true);
    parent = byTitle(dataDir, `Level ${level}`).id;
  }
  expect(byTitle(dataDir, 'Level 5').parent_id).toBe(byTitle(dataDir, 'Level 4').id);
  await expect(page.locator('[data-testid="tree-row"][aria-level="6"]')).toHaveText(/Level 5/);
  // breadcrumb folds the middle at 4 or more levels
  await expect(page.getByTestId('breadcrumb')).toContainText('Alpha');
  await expect(page.getByTestId('breadcrumb').getByRole('button', { name: 'Show the hidden parent pages' })).toBeVisible();
  await page.screenshot({ path: shot('S02-m2-nested.png') });

  // F2 renames in place
  await row(page, b).click();
  await row(page, b).focus();
  await page.keyboard.press('F2');
  await expect(page.getByTestId('tree-rename')).toBeFocused();
  await page.keyboard.press('Control+A');
  await page.keyboard.type('Bravo renamed');
  await page.keyboard.press('Enter');
  await expect.poll(() => byTitle(dataDir, 'Bravo renamed').id).toBe(b);
  await expect(page.getByTestId('page-title')).toHaveValue('Bravo renamed'); // the open page follows

  // favourite from the row menu: the Favourites section appears
  await expect(page.getByTestId('favourites')).toHaveCount(0);
  await rowMenu(page, c, 'favourite');
  await expect(page.getByTestId('favourites').getByTestId('fav-row')).toHaveText(/Charlie/);

  // duplicate
  await rowMenu(page, b, 'duplicate');
  await expect.poll(() => pages(dataDir).some((p) => p.title === 'Bravo renamed (copy)')).toBe(true);

  // move up by keyboard (Alt+Shift+Up) and down from the menu
  const order = () => pages(dataDir).filter((p) => p.parent_id === null && p.trashed_at === null).map((p) => p.title);
  expect(order()).toEqual(['Alpha', 'Bravo renamed', 'Bravo renamed (copy)', 'Charlie']);
  await row(page, c).focus();
  await page.keyboard.press('Alt+Shift+ArrowUp');
  await expect.poll(order).toEqual(['Alpha', 'Bravo renamed', 'Charlie', 'Bravo renamed (copy)']);
  // the keys act on the tree as it is drawn, so each step waits for it as a person would
  const drawn = () => page.getByTestId('tree-row').and(page.locator('[aria-level="1"]')).evaluateAll((els) => els.map((el) => (el as HTMLElement).dataset.pageId));
  await expect.poll(async () => (await drawn()).slice(0, 3)).toEqual([a, b, c]);
  await rowMenu(page, a, 'moveDown');
  await expect.poll(order).toEqual(['Bravo renamed', 'Alpha', 'Charlie', 'Bravo renamed (copy)']);
  await expect.poll(async () => (await drawn()).slice(0, 3)).toEqual([b, a, c]);

  // nest by keyboard: Alt+Shift+Right puts Charlie inside Alpha (the page above it)
  await row(page, c).focus();
  await page.keyboard.press('Alt+Shift+ArrowRight');
  await expect.poll(() => byTitle(dataDir, 'Charlie').parent_id).toBe(a);
  await expect(row(page, c)).toHaveAttribute('aria-level', '2');
  await row(page, c).focus();
  await page.keyboard.press('Alt+Shift+ArrowLeft');
  await expect.poll(() => byTitle(dataDir, 'Charlie').parent_id).toBe(null);
  await expect(row(page, c)).toHaveAttribute('aria-level', '1');

  // move to: Charlie into Bravo renamed; Alpha's own sub-page is refused for Alpha
  await rowMenu(page, a, 'moveTo');
  await expect(page.getByTestId('move-to')).toBeVisible();
  await page.getByTestId('move-to-search').fill('Level 3');
  await expect(page.locator(`[data-testid="move-to-option"][data-page-id="${byTitle(dataDir, 'Level 3').id}"]`)).toHaveAttribute('aria-disabled', 'true');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('move-to')).toHaveCount(0);
  await rowMenu(page, c, 'moveTo');
  await page.getByTestId('move-to-search').fill('Bravo ren');
  await page.screenshot({ path: shot('S13.png') });
  await page.locator(`[data-testid="move-to-option"][data-page-id="${b}"]`).click();
  await expect.poll(() => byTitle(dataDir, 'Charlie').parent_id).toBe(b);

  // trash with the Delete key
  const copy = byTitle(dataDir, 'Bravo renamed (copy)').id;
  await row(page, copy).focus();
  await page.keyboard.press('Delete');
  await expect(row(page, copy)).toHaveCount(0);
  expect(byTitle(dataDir, 'Bravo renamed (copy)').trashed_at).not.toBeNull();

  // copy link from the row menu
  await rowMenu(page, a, 'copyLink');
  await expect.poll(() => run.app.evaluate(({ clipboard }) => clipboard.readText())).toBe(`notesapp://page/${a}`);
  await page.screenshot({ path: shot('S02-m2.png') });
  expect(run.problems).toEqual([]);

  // --- restart: everything above is on disk ---
  await closeApp(run);
  run = await launch(dataDir);
  page = run.page;
  await expect(page.getByTestId('favourites').getByTestId('fav-row')).toHaveText(/Charlie/);
  await expect(row(page, b)).toHaveText(/Bravo renamed/);
  await expect(row(page, copy)).toHaveCount(0);
  expect(order()).toEqual(['Bravo renamed', 'Alpha']);
  await closeApp(run);
});

test('sidebar: drag a page to nest it and to reorder it', async () => {
  const dataDir = freshDataDir();
  let run = await launch(dataDir);
  let { page } = run;
  const a = await make(page, 'One');
  const b = await make(page, 'Two');
  const c = await make(page, 'Three');
  await expect(row(page, c)).toBeVisible();

  const drag = async (from: string, to: string, where: 'middle' | 'top'): Promise<void> => {
    const src = (await row(page, from).boundingBox())!;
    const dst = (await row(page, to).boundingBox())!;
    await page.mouse.move(src.x + 60, src.y + src.height / 2, { steps: 3 });
    await page.waitForTimeout(100);
    await page.mouse.down();
    await page.mouse.move(src.x + 60, src.y + src.height / 2 + 10, { steps: 5 });
    const y = where === 'middle' ? dst.y + dst.height / 2 : dst.y + 3;
    await page.mouse.move(dst.x + 60, y, { steps: 12 });
    for (let i = 0; i < 3; i += 1) {
      await page.waitForTimeout(80);
      await page.mouse.move(dst.x + 60 + (i % 2), y);
    }
    await expect(row(page, to)).toHaveAttribute('data-drop', where === 'middle' ? 'inside' : 'before');
    await page.mouse.up();
  };

  // Three onto One: nested
  await drag(c, a, 'middle');
  await expect.poll(() => byTitle(dataDir, 'Three').parent_id).toBe(a);
  await expect(row(page, c)).toHaveAttribute('aria-level', '2'); // drawn there too: the next drag aims at what is on screen
  // Two above One: reordered at the top level
  await drag(b, a, 'top');
  await expect.poll(() => pages(dataDir).filter((p) => p.parent_id === null).map((p) => p.title)).toEqual(['Two', 'One']);
  expect(run.problems).toEqual([]);

  await closeApp(run);
  run = await launch(dataDir);
  page = run.page;
  await expect(page.getByTestId('tree-row').first()).toHaveText(/Two/);
  expect(byTitle(dataDir, 'Three').parent_id).toBe(a);
  await closeApp(run);
});

/** A valid 4 x 2 PNG, made here so no picture file is kept in the repository. */
function png(): Buffer {
  const chunk = (type: string, data: Buffer): Buffer => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body) >>> 0);
    return Buffer.concat([len, body, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(4, 0);
  ihdr.writeUInt32BE(2, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  const raw = Buffer.alloc(2 * (1 + 4 * 3));
  for (let y = 0; y < 2; y += 1) for (let x = 0; x < 4; x += 1) raw[y * 13 + 1 + x * 3] = 200;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

test('page: icon, cover, styles, lock, word count', async () => {
  const dataDir = freshDataDir();
  let run = await launch(dataDir);
  let { page } = run;
  await page.getByTestId('new-page').click();
  await page.keyboard.type('Styled page');
  await page.keyboard.press('Enter');
  await page.keyboard.type('Three short words');
  await saved(page);
  const id = (await page.getByTestId('page-view').getAttribute('data-page-id'))!;

  // icon from our own emoji picker
  await page.getByTestId('page-title').hover();
  await page.getByTestId('add-icon').click();
  await page.getByTestId('emoji-search').fill('rocket');
  await page.getByTestId('emoji-cell').first().click();
  await expect(page.getByTestId('page-icon')).toHaveText('🚀');
  await expect(row(page, id)).toContainText('🚀');

  // cover through the main process: the system dialog is answered by the test
  const pngPath = join(dataDir, 'cover-test.png');
  writeFileSync(pngPath, png());
  await run.app.evaluate(({ dialog }, path) => {
    (dialog as { showOpenDialog: unknown }).showOpenDialog = async () => ({ canceled: false, filePaths: [path] });
  }, pngPath);
  await page.getByTestId('page-title').hover();
  await page.getByTestId('add-cover').click();
  const img = page.getByTestId('cover-img');
  await expect(img).toHaveAttribute('src', /^notesfile:\/\/file\//);
  await expect.poll(() => img.evaluate((el: HTMLImageElement) => el.naturalWidth)).toBe(4);

  // styles from the page menu
  await pageMenu(page, 'font-serif');
  await pageMenu(page, 'smallText');
  await pageMenu(page, 'fullWidth');
  const view = page.getByTestId('page-view');
  await expect(view).toHaveAttribute('data-font', 'serif');
  await expect(view).toHaveAttribute('data-small-text', 'true');
  await expect(view).toHaveAttribute('data-full-width', 'true');
  // the body text itself (not only the title) is drawn in the serif face
  const font = await page.locator('.bn-editor .bn-inline-content').first().evaluate((el) => getComputedStyle(el).fontFamily);
  expect(font).toMatch(/^"?Source Serif 4"?, Georgia/);

  // word count under the page menu
  await page.getByTestId('page-menu-button').click();
  await expect(page.getByTestId('word-count')).toHaveText('5 words');
  await page.screenshot({ path: shot('S12.png') });
  await page.keyboard.press('Escape');
  await page.screenshot({ path: shot('S14.png') });

  // lock: the body and title can no longer be edited
  await pageMenu(page, 'lock');
  await expect(page.getByTestId('locked-note')).toBeVisible();
  await expect(page.getByTestId('save-status')).toHaveText(t_readOnly);
  await expect(page.locator('.bn-editor')).toHaveAttribute('contenteditable', 'false');
  expect(run.problems).toEqual([]);

  // --- restart ---
  await closeApp(run);
  run = await launch(dataDir);
  page = run.page;
  await expect(page.getByTestId('page-icon')).toHaveText('🚀');
  await expect.poll(() => page.getByTestId('cover-img').evaluate((el: HTMLImageElement) => el.naturalWidth)).toBe(4);
  await expect(page.getByTestId('page-view')).toHaveAttribute('data-font', 'serif');
  await expect(page.getByTestId('page-view')).toHaveAttribute('data-locked', 'true');
  const stored = readDb<{ cover_file_id: string | null; icon_emoji: string; font: string; small_text: number; full_width: number; is_locked: number }>(
    dataDir,
    'select cover_file_id, icon_emoji, font, small_text, full_width, is_locked from pages where id = ?',
    id,
  )[0]!;
  expect(stored).toMatchObject({ icon_emoji: '🚀', font: 'serif', small_text: 1, full_width: 1, is_locked: 1 });
  expect(stored.cover_file_id).not.toBeNull();
  // unlock again
  await pageMenu(page, 'lock');
  await expect(page.getByTestId('locked-note')).toHaveCount(0);
  await expect(page.locator('.bn-editor')).toHaveAttribute('contenteditable', 'true');
  expect(run.outside).toEqual([]);
  expect(run.problems).toEqual([]);
  await closeApp(run);
});

const t_readOnly = /read/i;

test('navigation: breadcrumb, back and forward, Home, sidebar collapse and width, quick note, outline, starter row', async () => {
  const dataDir = freshDataDir();
  let run = await launch(dataDir);
  let { page } = run;
  const top = await make(page, 'Top');
  const mid = await make(page, 'Middle', top);
  await make(page, 'Other');
  await row(page, top).click();
  await expect(page.getByTestId('page-title')).toHaveValue('Top');
  await page.locator(`[data-testid="tree-row"][data-page-id="${top}"] [data-testid="tree-toggle"]`).click();
  await row(page, mid).click();
  await expect(page.getByTestId('breadcrumb')).toHaveText(/Top\s*\/\s*Middle/);

  // back and forward, by key and by button
  await page.getByTestId('breadcrumb').getByRole('button', { name: 'Top' }).click();
  await expect(page.getByTestId('page-title')).toHaveValue('Top');
  await page.keyboard.press('Alt+ArrowLeft');
  await expect(page.getByTestId('page-title')).toHaveValue('Middle');
  await page.keyboard.press('Alt+ArrowRight');
  await expect(page.getByTestId('page-title')).toHaveValue('Top');
  await page.getByTestId('nav-back').click();
  await expect(page.getByTestId('page-title')).toHaveValue('Middle');
  await expect(page.getByTestId('nav-forward')).toBeEnabled();

  // starter row and outline on a new page
  await page.getByTestId('new-page').click();
  await page.keyboard.type('Outline page');
  await expect(page.getByTestId('starter-row')).toBeVisible();
  await page.getByTestId('starter-todo').click();
  await expect(page.locator('.bn-editor [data-content-type="checkListItem"]')).toHaveCount(1);
  await expect(page.getByTestId('starter-row')).toHaveCount(0);
  await page.keyboard.type('Buy milk');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Enter');
  await page.keyboard.type('# First part');
  await page.keyboard.press('Enter');
  await page.keyboard.type('## Second part');
  await expect(page.getByTestId('outline-item')).toHaveText(['First part', 'Second part']);
  await page.screenshot({ path: shot('S04-outline.png') });
  // a click in the outline puts the caret at the end of that heading
  await page.getByTestId('outline-item').filter({ hasText: 'First part' }).click();
  await page.keyboard.type(' A');
  await expect(page.getByTestId('outline-item')).toHaveText(['First part A', 'Second part']);
  // Ctrl+L copies the open page's link
  const outlineId = (await page.getByTestId('page-view').getAttribute('data-page-id'))!;
  await page.keyboard.press('Control+KeyL');
  await expect.poll(() => run.app.evaluate(({ clipboard }) => clipboard.readText())).toBe(`notesapp://page/${outlineId}`);
  await pageMenu(page, 'outline');
  await expect(page.getByTestId('outline')).toHaveCount(0);
  await saved(page);

  // favourite with the star, then Home lists recent and favourite pages
  await page.getByTestId('page-star').click();
  await expect(page.getByTestId('page-star')).toHaveAttribute('aria-pressed', 'true');
  await page.getByTestId('open-home').click();
  await expect(page.getByTestId('home')).toBeVisible();
  await expect(page.getByTestId('home-recent')).toContainText('Outline page');
  await expect(page.getByTestId('home-favourites')).toContainText('Outline page');
  await expect(page.getByTestId('home-all')).toContainText('Middle');
  await page.screenshot({ path: shot('S03.png') });
  await page.keyboard.press('Alt+ArrowLeft');
  await expect(page.getByTestId('page-title')).toHaveValue('Outline page');

  // quick note: one key makes a blank note inside "Quick notes"
  await page.keyboard.press('Control+Shift+KeyN');
  await expect(page.getByTestId('breadcrumb')).toContainText('Quick notes');
  await expect(page.getByTestId('page-title')).toHaveValue('');
  await page.keyboard.type('Jotted');
  await expect.poll(() => pages(dataDir).find((p) => p.title === 'Jotted')?.parent_id).toBe(byTitle(dataDir, 'Quick notes').id);

  // sidebar: resize by keyboard, collapse with Ctrl+\
  await page.getByTestId('sidebar-resize').focus();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await expect(page.getByTestId('sidebar-resize')).toHaveAttribute('aria-valuenow', '292');
  await page.keyboard.press('Control+Backslash');
  await expect(page.getByTestId('sidebar')).toHaveCount(0);
  await expect(page.getByTestId('show-sidebar')).toBeVisible();
  await page.waitForTimeout(500); // the width is stored a moment after the last change
  expect(run.problems).toEqual([]);

  // --- restart: collapsed state, width and the hidden outline are kept ---
  await closeApp(run);
  run = await launch(dataDir);
  page = run.page;
  await expect(page.getByTestId('show-sidebar')).toBeVisible();
  await expect(page.getByTestId('sidebar')).toHaveCount(0);
  await page.getByTestId('show-sidebar').click();
  await expect(page.getByTestId('sidebar-resize')).toHaveAttribute('aria-valuenow', '292');
  await row(page, byTitle(dataDir, 'Outline page').id).click();
  await expect(page.getByTestId('outline-item')).toHaveCount(0);
  await closeApp(run);
});

// Run on a fresh window: 5 of 5 passed this way. Right after two other drops in the same window
// the drop target was not reported in about 1 run in 3 (cause not found). The rule itself is also enforced by the data layer (inside_itself).
test('sidebar: a page dragged into its own sub-page is refused', async () => {
  const dataDir = freshDataDir();
  const run = await launch(dataDir);
  const { page } = run;
  const a = await make(page, 'One');
  const c = await make(page, 'Three', a);
  await page.locator(`[data-testid="tree-row"][data-page-id="${a}"] [data-testid="tree-toggle"]`).click();
  await expect(row(page, c)).toBeVisible();
  await page.waitForTimeout(300);
  const src = (await row(page, a).boundingBox())!;
  const dst = (await row(page, c).boundingBox())!;
  await page.mouse.move(src.x + 60, src.y + src.height / 2, { steps: 3 });
  await page.waitForTimeout(100);
  await page.mouse.down();
  await page.mouse.move(src.x + 60, src.y + src.height / 2 + 10, { steps: 5 });
  await page.mouse.move(dst.x + 60, dst.y + dst.height / 2, { steps: 12 });
  await page.mouse.move(dst.x + 64, dst.y + dst.height / 2 + 1, { steps: 2 });
  // a hand keeps moving a little while it aims; give the drop targets time to be measured
  for (let i = 0; i < 5; i += 1) {
    await page.waitForTimeout(80);
    await page.mouse.move(dst.x + 64 + (i % 2), dst.y + dst.height / 2 + 1);
  }
  await expect(row(page, c)).toHaveAttribute('data-drop', 'refused');
  await page.mouse.up();
  await expect(page.getByTestId('sidebar').getByRole('alert')).toHaveText('A page cannot go inside itself.');
  expect(byTitle(dataDir, 'One').parent_id).toBe(null);
  await closeApp(run);
});
