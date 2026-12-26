// Corners of the app no other test goes to: only the keyboard, a big workspace, a lost file, tables.
import { expect } from '@playwright/test';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { closeApp, freshDataDir, launch, test } from './launch.ts';
import { editorBlocks, newPage, readDb, saved, slash } from './helpers.ts';

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

test('with the keyboard only: every stop has a visible ring, and a page is made, found, starred, moved and trashed', async () => {
  const run = await launch();
  const { page } = run;
  await expect(page.getByTestId('app')).toHaveAttribute('data-ready', 'true');
  await newPage(page, 'Alpha');
  await newPage(page, 'Beta');
  await page.keyboard.type('Some text');
  await saved(page);
  await page.keyboard.press('F6'); // out of the text, to the sidebar
  // once round with Tab: no trap, and each stop can be seen
  const seen: string[] = [];
  for (let i = 0; i < 60; i += 1) {
    await page.keyboard.press('Tab');
    const at = await page.evaluate(() => {
      const el = document.activeElement as HTMLElement | null;
      if (el === null || el === document.body) return null;
      const r = el.getBoundingClientRect();
      const css = getComputedStyle(el);
      const text = el.matches('input, textarea, [contenteditable="true"]');
      return {
        name: el.getAttribute('data-testid') ?? el.getAttribute('aria-label') ?? el.tagName,
        size: r.width > 0 && r.height > 0,
        ring: text || (css.outlineStyle !== 'none' && parseFloat(css.outlineWidth) > 0) || css.boxShadow !== 'none',
        named: (el.getAttribute('aria-label') ?? el.textContent ?? el.getAttribute('title') ?? '').trim() !== '' || text,
        editor: el.closest('.bn-editor') !== null,
      };
    });
    if (at === null) continue;
    if (at.editor) break; // Tab indents in there: F6 is the way out
    expect(at, at.name).toMatchObject({ size: true, ring: true, named: true });
    if (seen.includes(at.name) && at.name === seen[0]) break;
    seen.push(at.name);
  }
  expect(seen).toEqual(expect.arrayContaining(['page-star', 'page-menu-button', 'page-title']));
  // search, open, menu of the row
  await page.keyboard.press('Control+p');
  await page.keyboard.type('Alpha');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('page-title')).toHaveValue('Alpha');
  await page.keyboard.press('F6');
  const row = page.locator('[data-testid="tree-row"]', { hasText: 'Alpha' });
  await row.focus();
  await page.keyboard.press('Shift+F10');
  await expect(page.getByTestId('row-menu')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('row-menu')).toHaveCount(0);
  await expect(row).toBeFocused();
  await page.keyboard.press('Alt+Shift+ArrowDown');
  await expect.poll(() => page.getByTestId('tree-row').evaluateAll((l) => l.map((x) => x.textContent?.trim()))).toEqual(['Beta', 'Alpha']);
  await page.keyboard.press('Delete');
  await expect(row).toHaveCount(0);
  await closeApp(run);
  expect(run.problems).toEqual([]);
});

test('three thousand pages: the sidebar, the search and the pickers stay quick', async () => {
  const run = await launch();
  const { page } = run;
  await expect(page.getByTestId('app')).toHaveAttribute('data-ready', 'true');
  await page.evaluate(async () => {
    for (let p = 0; p < 30; p += 1) {
      const parent = await window.notes.invoke('page.create', { parentId: null, title: `Folder ${p}` });
      if (!parent.ok) throw new Error(parent.message);
      for (let i = 0; i < 100; i += 1) await window.notes.invoke('page.create', { parentId: parent.value.page.id, title: `Note ${p}-${i}` });
    }
  });
  const took = async (job: () => Promise<void>): Promise<number> => {
    const from = Date.now();
    await job();
    return Date.now() - from;
  };
  await expect(page.getByTestId('tree-row')).toHaveCount(30);
  const times = {
    open: await took(async () => {
      await page.getByTestId('tree-row').first().getByTestId('tree-toggle').click();
      await expect(page.getByTestId('tree-row')).toHaveCount(130);
    }),
    search: await took(async () => {
      await page.keyboard.press('Control+p');
      await page.keyboard.insertText('Note 17-42');
      await expect(page.getByTestId('search-result').first()).toContainText('Note 17-42');
      await page.keyboard.press('Enter');
      await expect(page.getByTestId('page-title')).toHaveValue('Note 17-42');
    }),
    picker: await took(async () => {
      await page.getByTestId('page-menu-button').click();
      await page.locator('[data-item="moveTo"]').click();
      await page.getByTestId('move-to-search').fill('Folder 29');
      await expect(page.getByTestId('move-to-option')).toHaveCount(1);
      await page.keyboard.press('Enter');
      await expect(page.getByTestId('breadcrumb')).toContainText('Folder 29');
    }),
  };
  console.log('three thousand pages, ms:', JSON.stringify(times));
  for (const [name, ms] of Object.entries(times)) expect(ms, name).toBeLessThan(5000);
  await closeApp(run);
  expect(run.problems).toEqual([]);
});

test('a picture whose file is gone says so, and the page still opens, edits and closes', async () => {
  const dataDir = freshDataDir();
  let run = await launch(dataDir);
  let { page } = run;
  const id = await newPage(page, 'Lost');
  await page.keyboard.type('Above');
  await page.keyboard.press('Enter');
  await page.evaluate((b64) => {
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    const data = new DataTransfer();
    data.items.add(new File([bytes], 'dot.png', { type: 'image/png' }));
    document.activeElement?.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  }, PNG);
  await expect(page.getByTestId('image-element')).toBeVisible();
  await saved(page);
  await closeApp(run);
  const file = readDb<{ rel_path: string }>(dataDir, 'select rel_path from files')[0]!;
  rmSync(join(dataDir, ...file.rel_path.split('/')));
  run = await launch(dataDir);
  page = run.page;
  await expect(page.getByTestId('page-view')).toHaveAttribute('data-page-id', id);
  await expect(page.getByTestId('media-broken')).toHaveText('The stored file is missing');
  await editorBlocks(page, 'paragraph').first().click();
  await page.keyboard.press('End');
  await page.keyboard.type(' it');
  await saved(page);
  await expect(editorBlocks(page, 'paragraph').first()).toHaveText('Above it');
  await closeApp(run);
});

test('a table grows and shrinks from its handles and keeps its words', async () => {
  const dataDir = freshDataDir();
  const run = await launch(dataDir);
  const { page } = run;
  await newPage(page, 'Grid');
  await slash(page, 'table', 'Table');
  const table = editorBlocks(page, 'table');
  await table.locator('td, th').first().click();
  await page.keyboard.type('one');
  await page.keyboard.press('Tab');
  await page.keyboard.type('two');
  await expect(table.locator('tr')).toHaveCount(2);
  const row = async (item: string): Promise<void> => {
    await table.locator('td, th').first().hover();
    // the handle on the left edge of the row
    const handles = page.locator('.bn-table-handle');
    await expect(handles.first()).toBeVisible();
    const boxes = await handles.evaluateAll((l) => l.map((el) => el.getBoundingClientRect().left));
    await handles.nth(boxes.indexOf(Math.min(...boxes))).click();
    await page.getByRole('menuitem', { name: item }).click();
  };
  await row('Insert row below');
  await expect(table.locator('tr')).toHaveCount(3);
  // two changes within half a second are one step for undo, as in any editor
  await page.waitForTimeout(700);
  await row('Remove row');
  await expect(table.locator('tr')).toHaveCount(2);
  await page.keyboard.press('Control+z');
  await expect(table.locator('tr')).toHaveCount(3);
  await expect(table).toContainText('one');
  await expect(table).toContainText('two');
  await saved(page);
  await closeApp(run);
  expect(run.problems).toEqual([]);
});

test('at the largest zoom, in the smallest window, nothing is cut off and the page keeps half of it', async () => {
  const run = await launch();
  const { page } = run;
  await newPage(page, 'Zoomed');
  await run.app.evaluate(({ BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows()[0]!;
    const [width, height] = w.getMinimumSize();
    w.setSize(width!, height!);
  });
  const before = await page.evaluate(() => window.innerWidth);
  for (let i = 0; i < 14; i += 1) await page.keyboard.press('Control+=');
  await expect.poll(() => page.evaluate(() => window.innerWidth)).toBeLessThanOrEqual(before / 1.9);
  await page.waitForTimeout(300);
  const page0 = await page.evaluate(() => ({
    wide: document.documentElement.scrollWidth - window.innerWidth,
    main: document.querySelector('main')!.getBoundingClientRect().width / window.innerWidth,
  }));
  expect(page0.wide).toBeLessThanOrEqual(0);
  expect(page0.main).toBeGreaterThanOrEqual(0.49);
  for (const open of ['Control+p', 'Control+,', 'trash']) {
    if (open === 'trash') await page.getByTestId('open-trash').click();
    else await page.keyboard.press(open);
    const box = page.getByRole('dialog').first();
    await expect(box).toBeVisible();
    const r = await box.evaluate((el) => {
      const b = el.getBoundingClientRect();
      return { left: b.left, top: b.top, right: window.innerWidth - b.right, bottom: window.innerHeight - b.bottom, sideways: el.scrollWidth - el.clientWidth };
    });
    expect(Math.min(r.left, r.top, r.right, r.bottom), `${open} ${JSON.stringify(r)}`).toBeGreaterThanOrEqual(0);
    expect(r.sideways, `${open} ${JSON.stringify(r)}`).toBeLessThanOrEqual(1);
    if (open === 'Control+p') {
      // the list still has room for a result
      await expect.poll(() => box.locator('[role="listbox"] [role="option"]').first().evaluate((el) => {
        const o = el.getBoundingClientRect(); const list = el.closest('[role="listbox"]')!.parentElement!.getBoundingClientRect();
        return Math.min(o.bottom, list.bottom) - Math.max(o.top, list.top);
      })).toBeGreaterThan(24);
    }
    if (open === 'Control+,') {
      // every section can be reached, also those below the edge
      const tabs = box.locator('nav button');
      await tabs.last().scrollIntoViewIfNeeded();
      const seen = await tabs.last().evaluate((el) => {
        const b = el.getBoundingClientRect();
        return el.contains(document.elementFromPoint(b.left + 8, b.top + b.height / 2));
      });
      expect(seen).toBe(true);
    }
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);
  }
  await page.getByTestId('page-menu-button').click();
  const menu = page.getByRole('menu').locator('..');
  await expect.poll(() => menu.evaluate((el) => {
    const b = el.getBoundingClientRect();
    return Math.min(b.left, b.top, window.innerWidth - b.right, window.innerHeight - b.bottom);
  })).toBeGreaterThanOrEqual(0);
  await page.keyboard.press('Escape');
  await closeApp(run);
});

test('Shift+Enter leaves a code block, and Ctrl+\\ hides and shows the sidebar', async () => {
  const run = await launch();
  const { page } = run;
  await newPage(page, 'Keys');
  await slash(page, 'code', 'Code');
  await page.keyboard.type('a = 1');
  await page.keyboard.press('Shift+Enter');
  await page.keyboard.type('after it');
  await expect(editorBlocks(page, 'codeBlock')).not.toContainText('after it');
  await expect(editorBlocks(page, 'paragraph').filter({ hasText: 'after it' })).toHaveCount(1);
  await page.keyboard.press('Control+\\');
  await expect(page.getByTestId('sidebar')).toHaveCount(0);
  await page.keyboard.press('Control+\\');
  await expect(page.getByTestId('sidebar')).toHaveCount(1);
  await saved(page);
  await closeApp(run);
});

test('on a 125 % and a 150 % screen nothing is cut off at the smallest window', async () => {
  for (const scale of ['1.25', '1.5']) {
    const run = await launch(freshDataDir(), {}, [`--force-device-scale-factor=${scale}`]);
    const { page } = run;
    await newPage(page, 'Scaled');
    await run.app.evaluate(({ BrowserWindow }) => {
      const w = BrowserWindow.getAllWindows()[0]!;
      const [width, height] = w.getMinimumSize();
      w.setSize(width!, height!);
    });
    expect(await page.evaluate(() => window.devicePixelRatio)).toBe(Number(scale));
    const wide = (): Promise<number> => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(await wide()).toBeLessThanOrEqual(0);
    for (const open of ['Control+p', 'Control+,', 'trash']) {
      if (open === 'trash') await page.getByTestId('open-trash').click();
      else await page.keyboard.press(open);
      const box = page.getByRole('dialog').first();
      await expect(box).toBeVisible();
      const inside = await box.evaluate((el) => {
        const r = el.getBoundingClientRect();
        return r.left >= 0 && r.top >= 0 && r.right <= window.innerWidth && r.bottom <= window.innerHeight;
      });
      expect(inside, `${open} at ${scale}`).toBe(true);
      await page.keyboard.press('Escape');
      await expect(page.getByRole('dialog')).toHaveCount(0);
    }
    await closeApp(run);
  }
});
