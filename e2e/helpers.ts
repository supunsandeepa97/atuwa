// Shared helpers for the M1 end-to-end tests.
import { expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export function readDb<T>(dataDir: string, sql: string, ...params: (string | number)[]): T[] {
  const db = new DatabaseSync(join(dataDir, 'notes.db'), { readOnly: true });
  try {
    return db.prepare(sql).all(...params) as T[];
  } finally {
    db.close();
  }
}

export async function saved(page: Page): Promise<void> {
  await expect(page.getByTestId('save-status')).toHaveText('Saved');
}

export async function newPage(page: Page, title: string): Promise<string> {
  await page.getByTestId('new-page').click();
  await expect(page.getByTestId('page-title')).toBeFocused();
  await page.keyboard.type(title);
  await page.keyboard.press('Enter');
  return (await page.getByTestId('page-view').getAttribute('data-page-id')) ?? '';
}

export const editorBlocks = (page: Page, type: string) => page.locator(`.bn-editor [data-content-type="${type}"]`);

/** Opens a new empty line right under the first line of the page (each new block goes there). */
export async function caretAtEnd(page: Page): Promise<void> {
  await editorBlocks(page, 'paragraph').first().locator('.bn-inline-content').click();
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
}

/** Types "/" and a query in the current empty line, checks our label is offered, and picks it. */
export async function slash(page: Page, query: string, label: string): Promise<void> {
  await page.keyboard.type(`/${query}`);
  const item = page.locator('.bn-suggestion-menu-item').first();
  await expect(item).toContainText(label);
  await page.keyboard.press('Enter');
}


/** Hovers a block, clicks its grip and waits for the block menu. */
export async function openBlockMenu(page: Page, text: string): Promise<void> {
  const block = page.locator('.bn-editor .bn-block-outer').filter({ hasText: text }).last();
  // A scroll takes the grip away until the mouse moves again. The scroll event can come after the
  // robot's one mouse move, so the block is brought into view first; a hand would simply move on.
  await block.locator('.bn-block-content').first().scrollIntoViewIfNeeded();
  await page.waitForTimeout(100);
  await block.locator('.bn-block-content').first().hover();
  const grip = page.locator('.bn-side-menu [draggable="true"]');
  await expect(grip).toBeVisible();
  await grip.click();
  await expect(page.locator('.bn-drag-handle-menu')).toBeVisible();
}
