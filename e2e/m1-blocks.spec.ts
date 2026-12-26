// Milestone M1, end to end on the built app: every new block type is inserted from the slash
// menu (our own labels), saved, and comes back after a restart.
import { expect } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { caretAtEnd, editorBlocks, newPage, openBlockMenu, readDb, saved, slash } from './helpers.ts';
import { closeApp, freshDataDir, launch, SHOTS_DIR, test } from './launch.ts';

mkdirSync(SHOTS_DIR, { recursive: true });
const shot = (name: string): string => join(SHOTS_DIR, name);

test('every M1 block type: insert from the slash menu, save, restart, see it back', async () => {
  const dataDir = freshDataDir();
  let run = await launch(dataDir);
  let { page } = run;
  const pageId = await newPage(page, 'All the blocks');

  await page.keyboard.type('Intro line');
  await page.keyboard.press('Enter');

  // the slash menu shows our own wording
  await page.keyboard.type('/');
  await expect(page.locator('.bn-suggestion-menu')).toBeVisible();
  await expect(page.locator('.bn-suggestion-menu')).toContainText('To-do list');
  await expect(page.locator('.bn-suggestion-menu')).toContainText('Folding list');
  await expect(page.locator('.bn-suggestion-menu')).not.toContainText('Check List');
  await page.screenshot({ path: shot('S07-slash-menu.png') });
  await page.keyboard.press('Escape');
  await page.keyboard.press('Backspace');

  // folding heading with a line inside
  await slash(page, 'folding heading 2', 'Folding heading 2');
  await page.keyboard.type('Section A');

  // folding list
  await caretAtEnd(page);
  await slash(page, 'folding list', 'Folding list');
  await page.keyboard.type('Open me');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Tab');
  await page.keyboard.type('Hidden inside');

  // code block
  await caretAtEnd(page);
  await slash(page, 'code', 'Code');
  await page.keyboard.type('print(1)');
  await expect(editorBlocks(page, 'codeBlock')).toContainText('print(1)');
  await page.locator('[data-content-type="codeBlock"] select').selectOption('python');

  // callout
  await caretAtEnd(page);
  await slash(page, 'callout', 'Callout');
  await page.keyboard.type('Remember this');
  await expect(page.getByTestId('callout')).toContainText('Remember this');
  await page.getByTestId('callout-emoji').click();
  await page.getByRole('menuitem', { name: '📌' }).click();
  await openBlockMenu(page, 'Remember this');
  await page.locator('.bn-drag-handle-menu .bn-menu-item', { hasText: 'Colour' }).click();
  await page.locator('[data-test="background-color-yellow"]').click();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('callout')).toHaveClass(/bg-block-yellow-bg/);

  // divider
  await caretAtEnd(page);
  await slash(page, 'divider', 'Divider');
  await expect(editorBlocks(page, 'divider')).toHaveCount(1);

  // equation (block)
  await caretAtEnd(page);
  await slash(page, 'equation', 'Equation');
  await expect(page.getByTestId('equation-input')).toBeFocused();
  await page.keyboard.type('E = mc^2');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('equation-render').locator('.katex')).toHaveCount(1);

  // table
  await caretAtEnd(page);
  await slash(page, 'table', 'Table');
  await expect(editorBlocks(page, 'table')).toHaveCount(1);
  await editorBlocks(page, 'table').locator('td, th').first().click();
  await page.keyboard.type('Name');
  await page.keyboard.press('Tab');
  await page.keyboard.type('Age');
  await openBlockMenu(page, 'Name');
  await page.locator('.bn-drag-handle-menu .bn-menu-item', { hasText: 'First row as header' }).click();
  await page.keyboard.press('Escape');
  await expect(editorBlocks(page, 'table').locator('th').first()).toHaveText('Name');

  // contents
  await caretAtEnd(page);
  await slash(page, 'contents', 'Contents');
  await expect(page.getByTestId('toc-item')).toHaveText(['Section A']);

  // two columns
  await caretAtEnd(page);
  await slash(page, 'two columns', 'Two columns');
  await expect(page.locator('.bn-editor .bn-block-column-list')).toHaveCount(1);
  await page.locator('.bn-editor .bn-block-column').first().locator('.bn-inline-content').first().click();
  await page.keyboard.type('Left side');
  await page.locator('.bn-editor .bn-block-column').nth(1).locator('.bn-inline-content').first().click();
  await page.keyboard.type('Right side');

  await saved(page);
  await page.screenshot({ path: shot('S04-blocks.png'), fullPage: true });
  await closeApp(run);
  expect(run.problems).toEqual([]);
  expect(run.outside).toEqual([]);

  const rows = readDb<{ type: string; plain_text: string; props: string }>(dataDir, 'select type, plain_text, props from blocks where page_id = ?', pageId);
  const types = rows.map((r) => r.type);
  for (const type of ['heading', 'toggle', 'code', 'callout', 'divider', 'equation', 'table', 'table_of_contents', 'column_list', 'column']) {
    expect(types, `a ${type} block is stored`).toContain(type);
  }
  expect(JSON.parse(rows.find((r) => r.type === 'heading')!.props).isToggleable).toBe(true);
  expect(rows.find((r) => r.type === 'toggle')!.plain_text).toBe('Open me');
  const ids = readDb<{ id: string; plain_text: string; parent_block_id: string | null }>(dataDir, 'select id, plain_text, parent_block_id from blocks where page_id = ?', pageId);
  expect(ids.find((r) => r.plain_text === 'Hidden inside')!.parent_block_id).toBe(ids.find((r) => r.plain_text === 'Open me')!.id);
  expect(JSON.parse(rows.find((r) => r.type === 'callout')!.props).backgroundColor).toBe('yellow');
  expect(JSON.parse(rows.find((r) => r.type === 'table')!.props).headerRows).toBe(1);
  expect(rows.find((r) => r.type === 'code')!.plain_text).toBe('print(1)');
  expect(JSON.parse(rows.find((r) => r.type === 'code')!.props).language).toBe('python');
  expect(rows.find((r) => r.type === 'callout')!.plain_text).toBe('Remember this');
  expect(JSON.parse(rows.find((r) => r.type === 'callout')!.props).emoji).toBe('📌');
  expect(rows.find((r) => r.type === 'equation')!.plain_text).toBe('E = mc^2');
  expect(rows.find((r) => r.type === 'table')!.plain_text).toContain('Name Age');
  expect(rows.filter((r) => r.type === 'column')).toHaveLength(2);
  expect(rows.map((r) => r.plain_text)).toEqual(expect.arrayContaining(['Left side', 'Right side']));
  const revision = readDb<{ revision: number }>(dataDir, 'select revision from pages where id = ?', pageId)[0]!.revision;

  // --- restart: everything comes back ---
  run = await launch(dataDir);
  page = run.page;
  await expect(page.getByTestId('page-title')).toHaveValue('All the blocks');
  await expect(editorBlocks(page, 'heading')).toHaveText(['Section A']);
  await expect(editorBlocks(page, 'toggleListItem').first()).toContainText('Open me');
  await expect(editorBlocks(page, 'codeBlock')).toContainText('print(1)');
  await expect(page.locator('[data-content-type="codeBlock"] select')).toHaveValue('python');
  await expect(page.getByTestId('callout')).toContainText('Remember this');
  await expect(page.getByTestId('callout-emoji')).toHaveText('📌');
  await expect(page.getByTestId('callout')).toHaveClass(/bg-block-yellow-bg/);
  await expect(editorBlocks(page, 'table').locator('th').first()).toHaveText('Name');
  // the toggle's button folds and unfolds the line inside it
  const inside = page.locator('.bn-editor').getByText('Hidden inside');
  const fold = page.locator('.bn-editor .bn-block-outer').filter({ hasText: 'Open me' }).first().locator('.bn-toggle-button').first();
  const before = await inside.isVisible();
  await fold.click();
  await expect(inside).toBeVisible({ visible: !before });
  await fold.click();
  await expect(inside).toBeVisible({ visible: before });
  await expect(editorBlocks(page, 'divider')).toHaveCount(1);
  await expect(page.getByTestId('equation-render').locator('.katex')).toHaveCount(1);
  await expect(editorBlocks(page, 'table').locator('td, th').first()).toHaveText('Name');
  await expect(page.getByTestId('toc-item')).toHaveText(['Section A']);
  await page.getByTestId('toc-item').click();
  expect(await page.evaluate(() => window.getSelection()?.anchorNode?.parentElement?.closest('[data-content-type="heading"]')?.textContent ?? null)).toBe('Section A');
  await expect(page.locator('.bn-editor .bn-block-column')).toHaveCount(2);
  await expect(page.locator('.bn-editor .bn-block-column').nth(1)).toContainText('Right side');
  await page.screenshot({ path: shot('S04-blocks-reopened.png'), fullPage: true });
  await page.waitForTimeout(800);
  await closeApp(run);
  expect(run.problems).toEqual([]);
  // opening the page wrote nothing
  expect(readDb<{ revision: number }>(dataDir, 'select revision from pages where id = ?', pageId)[0]!.revision).toBe(revision);
});
