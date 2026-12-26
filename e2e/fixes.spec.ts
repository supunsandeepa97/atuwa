// Known problems that used to be listed as "not fixed", each fixed and held here.
import { expect } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { newPage, readDb, saved, slash } from './helpers.ts';
import { APP_DIR, closeApp, freshDataDir, launch, test } from './launch.ts';

const row = (page: Page, id: string): Locator => page.locator(`[data-testid="tree-row"][data-page-id="${id}"]`);
const bodyText = (dataDir: string, pageId: string): string[] =>
  readDb<{ plain_text: string }>(dataDir, 'select plain_text from blocks where page_id = ? order by position', pageId).map((r) => r.plain_text);
const parentOf = (dataDir: string, id: string): string | null => readDb<{ parent_id: string | null }>(dataDir, 'select parent_id from pages where id = ?', id)[0]!.parent_id;

async function dropFile(page: Page, name: string, type: string, bytes: Buffer): Promise<void> {
  await page.evaluate(
    ({ name, type, data }) => {
      const dt = new DataTransfer();
      dt.items.add(new File([new Uint8Array(data)], name, { type }));
      const blocks = document.querySelectorAll('.bn-editor .bn-block-outer');
      const r = (blocks[blocks.length - 1] as HTMLElement).getBoundingClientRect();
      document.querySelector('.bn-editor')!.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, clientX: r.left + 20, clientY: r.bottom - 2, bubbles: true, cancelable: true }));
    },
    { name, type, data: Array.from(bytes) },
  );
}

test('a video plays in the page, before and after a restart; one that cannot be played says so', async () => {
  const dataDir = freshDataDir();
  let run = await launch(dataDir);
  let { page } = run;
  await newPage(page, 'Clips');
  await page.keyboard.type('Two clips');
  await saved(page);
  await dropFile(page, 'clip.webm', 'video/webm', readFileSync(join(APP_DIR, 'e2e', 'fixtures', 'clip.webm')));
  await expect(page.getByTestId('video-element')).toHaveCount(1);
  await dropFile(page, 'clip.mp4', 'video/mp4', readFileSync(join(APP_DIR, 'e2e', 'fixtures', 'clip.mp4')));
  await expect(page.getByTestId('video-element')).toHaveCount(2);
  const plays = async (): Promise<void> => {
    for (let i = 0; i < 2; i += 1) {
      const v = page.getByTestId('video-element').nth(i);
      await v.scrollIntoViewIfNeeded();
      await expect.poll(() => v.evaluate((el: HTMLVideoElement) => [el.readyState >= 1, el.videoWidth, el.videoHeight]), { timeout: 20_000 }).toEqual([true, 160, 90]);
      const at = await v.evaluate(async (el: HTMLVideoElement) => {
        el.muted = true;
        await el.play();
        await new Promise((r) => setTimeout(r, 400));
        el.pause();
        return el.currentTime;
      });
      expect(at).toBeGreaterThan(0);
    }
  };
  await plays();
  await dropFile(page, 'broken.mp4', 'video/mp4', Buffer.from('not really a video, only bytes'));
  await expect(page.getByTestId('media-broken')).toContainText('broken.mp4 cannot be played here.');
  await saved(page);
  await closeApp(run);
  run = await launch(dataDir);
  page = run.page;
  await expect(page.getByTestId('video-block')).toHaveCount(3);
  await plays();
  await expect(page.getByTestId('media-broken')).toBeVisible();
  await closeApp(run);
});

test('"/page" makes a page inside this one, its line where the caret was, and opens it', async () => {
  const dataDir = freshDataDir();
  const run = await launch(dataDir);
  const { page } = run;
  const host = await newPage(page, 'Host');
  await page.keyboard.type('above');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Enter');
  await page.keyboard.type('below');
  await page.keyboard.press('ArrowUp');
  await slash(page, 'page', 'Page');
  await expect(page.getByTestId('page-title')).toBeFocused();
  await expect(page.getByTestId('page-title')).toHaveValue('');
  await page.keyboard.type('Inner');
  await page.keyboard.press('Enter');
  await page.keyboard.type('inside words');
  await saved(page);
  const inner = (await page.getByTestId('page-view').getAttribute('data-page-id'))!;
  expect(inner).not.toBe(host);
  expect(parentOf(dataDir, inner)).toBe(host);
  await expect.poll(() => bodyText(dataDir, inner)[0]).toBe('inside words');
  await page.keyboard.press('Alt+ArrowLeft');
  await expect(page.getByTestId('page-title')).toHaveValue('Host');
  await expect(page.getByTestId('child-page-block')).toHaveText(/Inner/);
  const order = readDb<{ type: string; plain_text: string }>(dataDir, 'select type, plain_text from blocks where page_id = ? order by position', host);
  const at = (f: (b: { type: string; plain_text: string }) => boolean): number => order.findIndex(f);
  expect(at((b) => b.plain_text === 'above')).toBeLessThan(at((b) => b.type === 'child_page'));
  expect(at((b) => b.type === 'child_page')).toBeLessThan(at((b) => b.plain_text === 'below'));
  expect(order.some((b) => b.plain_text.includes('/page'))).toBe(false);
  await closeApp(run);
});

test('a page trashed while open comes back open when restored; Space after Escape out of the trash goes to the page', async () => {
  const dataDir = freshDataDir();
  const run = await launch(dataDir);
  const { page } = run;
  const id = await newPage(page, 'Come back');
  await page.keyboard.type('words');
  await saved(page);
  await row(page, id).hover();
  await row(page, id).getByTestId('tree-row-menu').click();
  await page.getByRole('menuitem', { name: 'Move to trash' }).click();
  await expect(page.getByText('No page is open')).toBeVisible();
  await page.getByTestId('open-trash').click();
  await page.getByTestId('trash-restore').click();
  await expect(page.getByTestId('page-title')).toHaveValue('Come back');
  await expect(page.getByTestId('trash-panel')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('trash-panel')).toBeHidden();
  await page.keyboard.type(' more');
  await expect(page.getByTestId('trash-panel')).toBeHidden();
  await expect.poll(() => bodyText(dataDir, id)[0]).toBe('words more');
  await closeApp(run);
});

test('letters typed after a rename in the sidebar go to the open page', async () => {
  const dataDir = freshDataDir();
  const run = await launch(dataDir);
  const { page } = run;
  const id = await newPage(page, 'Old name');
  await page.keyboard.type('start');
  await saved(page);
  await row(page, id).focus();
  await page.keyboard.press('F2');
  await expect(page.getByTestId('tree-rename')).toBeFocused();
  await page.keyboard.type('New name');
  await page.keyboard.press('Enter');
  await expect(row(page, id)).toBeFocused();
  await page.keyboard.type('xyz');
  await expect.poll(() => bodyText(dataDir, id)[0]).toBe('startxyz');
  await closeApp(run);
});

test('databases: "+" in the sidebar adds a row, a database and a row can be duplicated, the row count is small text', async () => {
  const dataDir = freshDataDir();
  const run = await launch(dataDir);
  const { page } = run;
  const host = await newPage(page, 'Week');
  await page.keyboard.type('x');
  await page.keyboard.press('Enter');
  await slash(page, 'database', 'Database');
  const inline = page.getByTestId('inline-database');
  await expect(inline.getByTestId('db-count')).toHaveText('0 rows');
  expect(await inline.getByTestId('db-count').evaluate((el) => getComputedStyle(el).fontSize)).toBe('12px');
  await inline.getByTestId('inline-db-open').click();
  await expect(page.getByTestId('database-view')).toBeVisible();
  await page.getByTestId('page-title').click();
  await page.keyboard.type('Jobs');
  const db = (await page.getByTestId('page-view').getAttribute('data-page-id'))!;
  await expect(row(page, db)).toContainText('Jobs');
  await row(page, db).hover();
  await row(page, db).getByTestId('tree-add-child').click();
  await expect(page.getByTestId('page-title')).toBeFocused();
  await page.keyboard.type('Paint');
  await page.keyboard.press('Enter');
  await saved(page);
  await expect.poll(() => readDb<{ title: string }>(dataDir, 'select title from pages where parent_id = ?', db).map((r) => r.title)).toEqual(['Paint']);
  await row(page, db).click();
  await expect(page.getByTestId('database-view').getByTestId('db-row')).toHaveCount(1);
  // the row
  await page.getByTestId('db-row').hover();
  await page.getByTestId('row-handle').click();
  await page.getByRole('menuitem', { name: 'Duplicate' }).click();
  await expect(page.getByTestId('db-row')).toHaveCount(2);
  await expect(page.getByTestId('db-row').nth(1)).toContainText('Paint (copy)');
  // the database
  await page.getByTestId('page-menu-button').click();
  await page.getByRole('menuitem', { name: 'Duplicate' }).click();
  await expect(page.getByTestId('page-title')).toHaveValue('Jobs (copy)');
  await expect(page.getByTestId('database-view').getByTestId('db-row')).toHaveCount(2);
  // the page around it
  await row(page, host).hover();
  await row(page, host).getByTestId('tree-row-menu').click();
  await page.getByRole('menuitem', { name: 'Duplicate' }).click();
  await expect(page.getByTestId('page-title')).toHaveValue('Week (copy)');
  await expect(page.getByTestId('inline-database').first()).toBeVisible();
  expect(run.problems).toEqual([]);
  await closeApp(run);
});

test('databases: fast keys are never lost: a checkbox pressed twice, letters right after Enter and Tab, two tags in a row', async () => {
  const dataDir = freshDataDir();
  const run = await launch(dataDir);
  const { page, app } = run;
  // a slow PC: every change takes a while to be stored and every view a while to be read again
  await app.evaluate(({ ipcMain }) => {
    const all = (ipcMain as unknown as { _invokeHandlers: Map<string, (...a: unknown[]) => unknown> })._invokeHandlers;
    for (const [channel, fn] of all) {
      all.set(channel, async (...args: unknown[]) => {
        const slow = args[1] === 'row.setValue' || args[1] === 'view.query' || args[1] === 'property.update';
        if (slow) await new Promise((r) => setTimeout(r, 250));
        return fn(...args);
      });
    }
  });
  await newPage(page, 'Fast');
  await page.keyboard.type('x');
  await page.keyboard.press('Enter');
  await slash(page, 'database', 'Database');
  const view = page.getByTestId('inline-database');
  await view.getByTestId('add-property-button').click();
  await page.keyboard.type('Done');
  await page.getByTestId('add-property').locator('[data-testid="type-option"][data-type="checkbox"]').click();
  await expect(view.locator('[data-testid="db-column"]', { hasText: 'Done' })).toBeVisible();
  await view.getByTestId('new-row-button').click();
  await expect(view.getByTestId('cell-input')).toBeFocused();
  await page.keyboard.type('A');
  await page.keyboard.press('Enter');
  await page.keyboard.type('BC'); // while "A" is still being stored
  await expect(view.getByTestId('cell-input')).toHaveValue('BC');
  await page.keyboard.press('Tab');
  await page.keyboard.type('red'); // meant for the Tags cell
  await expect(page.getByTestId('option-search')).toHaveValue('red');
  await page.keyboard.press('Enter');
  await page.keyboard.type('blue');
  await page.keyboard.press('Enter');
  await expect(view.getByTestId('option-chip')).toHaveCount(2);
  await page.keyboard.press('Escape');
  const stored = (): unknown[] =>
    readDb<{ value: string }>(dataDir, `select v.value from property_values v join properties p on p.id = v.property_id where p.name = 'Done'`).map((r) => JSON.parse(r.value) as unknown);
  const box = view.locator('[data-testid="db-cell"][data-type="checkbox"]');
  await box.focus();
  await page.keyboard.press('Space');
  await page.keyboard.press('Space');
  await page.keyboard.press('Space');
  await expect(box.getByRole('checkbox')).toHaveAttribute('aria-checked', 'true');
  await page.waitForTimeout(1500);
  expect(stored()).toEqual([true]);
  await expect(box.getByRole('checkbox')).toHaveAttribute('aria-checked', 'true');
  await page.keyboard.press('Space');
  await page.keyboard.press('Space');
  await page.waitForTimeout(1500);
  expect(stored()).toEqual([true]);
  // clicking somewhere else while a cell is open leaves the focus there
  await view.locator('[data-testid="db-cell"][data-type="title"]').click();
  await page.keyboard.type('Z');
  await page.getByTestId('page-title').click();
  await page.keyboard.press('End');
  await page.waitForTimeout(700);
  await page.keyboard.type(' page');
  await expect(page.getByTestId('page-title')).toHaveValue('Fast page');
  await closeApp(run);
});

test('sidebar: a page dropped quickly on its own sub-page is refused every time, also after other drops', async () => {
  const dataDir = freshDataDir();
  const run = await launch(dataDir);
  const { page } = run;
  const a = await newPage(page, 'One');
  const b = await newPage(page, 'Two');
  const c = await newPage(page, 'Three');
  const drop = async (from: string, to: string, part: number): Promise<void> => {
    const src = (await row(page, from).boundingBox())!;
    const dst = (await row(page, to).boundingBox())!;
    await page.mouse.move(src.x + 60, src.y + src.height / 2);
    await page.mouse.down();
    await page.mouse.move(src.x + 60, src.y + src.height / 2 + 12, { steps: 2 });
    await page.waitForTimeout(60);
    await page.mouse.move(dst.x + 62, dst.y + dst.height * part, { steps: 3 });
    await page.waitForTimeout(60);
    await page.mouse.up();
  };
  await drop(c, a, 0.5);
  await expect.poll(() => parentOf(dataDir, c)).toBe(a);
  await expect(row(page, c)).toBeVisible();
  await drop(b, a, 0.1);
  await expect.poll(() => readDb<{ title: string }>(dataDir, 'select title from pages where parent_id is null order by position').map((p) => p.title)).toEqual(['Two', 'One']);
  // the list on screen follows a moment later; the next drag aims at what is drawn
  const drawn = (): Promise<(string | null)[]> => page.getByTestId('tree-row').evaluateAll((l) => l.map((x) => x.getAttribute('data-page-id')));
  await expect.poll(drawn).toEqual([b, a, c]);
  await page.waitForTimeout(300);
  for (let i = 0; i < 6; i += 1) {
    await drop(a, c, 0.5);
    await expect(page.getByTestId('sidebar').getByRole('alert')).toHaveText('A page cannot go inside itself.');
    expect(parentOf(dataDir, a)).toBe(null);
    // a good drop in between clears the message
    await drop(b, a, 0.9);
    await page.waitForTimeout(300);
    await drop(b, a, 0.1);
    await expect.poll(drawn).toEqual([b, a, c]);
    await page.waitForTimeout(300);
  }
  await closeApp(run);
});
