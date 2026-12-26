// Nothing typed may be lost: failed saves, drafts in small boxes, pasted text, sub-pages in the trash.
import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { closeApp, freshDataDir, launch } from './launch.ts';
import { caretAtEnd, editorBlocks, newPage, readDb, saved, slash } from './helpers.ts';

const row = (page: Page, id: string) => page.locator(`[data-testid="tree-row"][data-page-id="${id}"]`);
const texts = (dataDir: string, id: string): string[] =>
  readDb<{ plain_text: string }>(dataDir, 'select plain_text from blocks where page_id = ? order by position', id).map((r) => r.plain_text);

/** Locks or unlocks a page behind the app's back, so its next save is refused. */
function setLock(dataDir: string, id: string, on: boolean): void {
  const db = new DatabaseSync(join(dataDir, 'notes.db'));
  try {
    db.exec('PRAGMA busy_timeout = 5000');
    db.prepare('update pages set is_locked = ? where id = ?').run(on ? 1 : 0, id);
  } finally {
    db.close();
  }
}

async function paste(page: Page, text: string): Promise<void> {
  await page.evaluate((t) => {
    const dt = new DataTransfer();
    dt.setData('text/plain', t);
    document.activeElement!.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
  }, text);
}

test('text that cannot be saved is not dropped when the page is left or the window closes', async () => {
  const dataDir = freshDataDir();
  const run = await launch(dataDir);
  const { page } = run;
  const other = await newPage(page, 'Other');
  const id = await newPage(page, 'Refused');
  await page.keyboard.type('first');
  await saved(page);
  setLock(dataDir, id, true);
  await page.keyboard.type(' second');
  await expect(page.getByTestId('save-failed')).toBeVisible();

  // leaving asks; Cancel stays, with the text
  await row(page, other).click();
  await expect(page.getByTestId('confirm-dialog')).toContainText('lose your last changes');
  await page.getByTestId('confirm-cancel').click();
  await expect(page.getByTestId('page-title')).toHaveValue('Refused');
  await expect(editorBlocks(page, 'paragraph').first()).toHaveText('first second');

  // closing asks too: "Keep open" keeps the window and the text
  await run.app.evaluate(({ BrowserWindow, dialog }) => {
    const seen: string[] = [];
    (globalThis as { seen?: string[] }).seen = seen;
    dialog.showMessageBox = (async (_w: unknown, o: { message: string }) => {
      seen.push(o.message);
      return { response: 0, checkboxChecked: false };
    }) as never;
    BrowserWindow.getAllWindows()[0]!.close();
  });
  await expect.poll(() => run.app.evaluate(() => (globalThis as { seen?: string[] }).seen)).toEqual(['Atuwa could not save your last changes.']);
  await expect(editorBlocks(page, 'paragraph').first()).toHaveText('first second');

  // once it can be saved again, everything goes to disk and the window closes without a question
  setLock(dataDir, id, false);
  await closeApp(run);
  expect(texts(dataDir, id)[0]).toBe('first second');
});

test('"Leave and lose them" leaves', async () => {
  const dataDir = freshDataDir();
  const run = await launch(dataDir);
  const { page } = run;
  const other = await newPage(page, 'Other');
  const id = await newPage(page, 'Refused');
  await page.keyboard.type('first');
  await saved(page);
  setLock(dataDir, id, true);
  await page.keyboard.type(' second');
  await expect(page.getByTestId('save-failed')).toBeVisible();
  await row(page, other).click();
  await page.getByTestId('confirm-ok').click();
  await expect(page.getByTestId('page-title')).toHaveValue('Other');
  await closeApp(run);
  expect(texts(dataDir, id)[0]).toBe('first');
});

test('a formula still being typed is kept when the page is left and when the window closes', async () => {
  const dataDir = freshDataDir();
  const run = await launch(dataDir);
  const { page } = run;
  await newPage(page, 'Before');
  const id = await newPage(page, 'Maths');
  await page.keyboard.type('x');
  const formula = (): string => (JSON.parse(readDb<{ props: string }>(dataDir, "select props from blocks where page_id = ? and type = 'equation'", id)[0]?.props ?? '{}') as { expression?: string }).expression ?? '';
  await caretAtEnd(page);
  await slash(page, 'equation', 'Equation');
  await expect(page.getByTestId('equation-input')).toBeFocused();
  await page.keyboard.type('a+b');
  await page.keyboard.press('Alt+ArrowLeft');
  await expect(page.getByTestId('page-title')).toHaveValue('Before');
  expect(formula()).toBe('a+b');
  await page.keyboard.press('Alt+ArrowRight');
  await page.getByTestId('equation').getByRole('button').first().click();
  await page.getByTestId('equation-input').fill('a+b+c');
  await closeApp(run);
  expect(formula()).toBe('a+b+c');
});

test('pasted plain text keeps every character', async () => {
  const dataDir = freshDataDir();
  const run = await launch(dataDir);
  const { page } = run;
  const lines = ['x*y*z', 'Hello <name>, a_b_c', 'C:\\Users\\*new*\\dir', '    indented & "quoted"', '2 * 3 * 4 = 24'];
  const id = await newPage(page, 'Pasted');
  await paste(page, lines.join('\r\n'));
  await saved(page);
  await expect.poll(() => texts(dataDir, id).filter((s) => s !== '')).toEqual(lines);
  // one line, and a list
  const one = await newPage(page, 'One line');
  await paste(page, 'use Vec<String> or *x*');
  await saved(page);
  await expect.poll(() => texts(dataDir, one)[0]).toBe('use Vec<String> or *x*');
  const list = await newPage(page, 'List');
  await paste(page, '- a*b*c\n- <tag>');
  await saved(page);
  await expect
    .poll(() => readDb<{ type: string; plain_text: string }>(dataDir, "select type, plain_text from blocks where page_id = ? and plain_text <> '' order by position", list).map((r) => ({ ...r })))
    .toEqual([
      { type: 'bulleted_list_item', plain_text: 'a*b*c' },
      { type: 'bulleted_list_item', plain_text: '<tag>' },
    ]);
  // into a table cell: the table stays whole
  const table = await newPage(page, 'Table');
  await slash(page, 'table', 'Table');
  await editorBlocks(page, 'table').locator('td, th').first().click();
  await paste(page, 'one\ntwo');
  await saved(page);
  await expect(editorBlocks(page, 'table')).toHaveCount(1);
  await expect(editorBlocks(page, 'table').locator('tr')).toHaveCount(3);
  await expect(editorBlocks(page, 'table').locator('td, th').first()).toContainText('two');
  expect(readDb(dataDir, "select id from blocks where page_id = ? and type = 'table'", table)).toHaveLength(1);
  await closeApp(run);
});

test('a sub-page that went to the trash with its parent does not offer to delete the parent', async () => {
  const dataDir = freshDataDir();
  const run = await launch(dataDir);
  const { page } = run;
  const parent = await newPage(page, 'Parent');
  await page.keyboard.type('text');
  await saved(page);
  await page.keyboard.press('Enter');
  await slash(page, 'sub-page', 'Page');
  await expect(page.getByTestId('page-title')).toHaveValue('');
  await page.keyboard.type('Child');
  await page.keyboard.press('Enter');
  await saved(page);
  const child = (await page.getByTestId('page-view').getAttribute('data-page-id'))!;
  // a page that links to the child stays outside the trash
  const outside = await newPage(page, 'Outside');
  await page.keyboard.type('@Child');
  await page.locator('.bn-suggestion-menu-item', { hasText: 'Child' }).first().click();
  await saved(page);
  await row(page, parent).focus();
  await page.keyboard.press('Delete');
  await expect(row(page, parent)).toHaveCount(0);
  await expect(page.getByTestId('page-title')).toHaveValue('Outside');
  await page.getByTestId('open-trash').click();
  await page.getByTestId('trash-row').first().click();
  await expect(page.getByTestId('banner-delete')).toBeVisible(); // the parent itself
  await page.getByTestId('child-page-block').click();
  await expect(page.getByTestId('trash-banner')).toContainText('together with Parent');
  await expect(page.getByTestId('banner-delete')).toHaveCount(0);
  await page.getByTestId('banner-restore').click();
  await expect(page.getByTestId('trash-banner')).toHaveCount(0);
  await expect(row(page, parent)).toBeVisible();
  expect(readDb<{ n: number }>(dataDir, 'select count(*) as n from pages where trashed_at is not null')[0]!.n).toBe(0);
  expect(child).not.toBe(outside);
  await closeApp(run);
});
