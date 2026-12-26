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
  // what happens around the click, printed when the menu does not open
  await page.evaluate(() => {
    const w = window as { menuLog?: string[]; menuStop?: () => void };
    w.menuStop?.();
    const log: string[] = [];
    w.menuLog = log;
    const t0 = performance.now();
    const note = (what: string): void => void log.push(`${Math.round(performance.now() - t0)} ${what}`);
    const seen = (e: Event): void => {
      const el = e.target instanceof Element ? `${e.target.tagName}.${e.target.getAttribute('class')?.slice(0, 40) ?? ''}` : 'document';
      note(`${e.type} ${el} main=${document.querySelector('main')?.scrollTop ?? ''}`);
    };
    const kinds = ['scroll', 'mousedown', 'mouseup', 'click', 'focusin', 'focusout', 'keydown', 'mouseout'];
    for (const k of kinds) window.addEventListener(k, seen, true);
    const watch = new MutationObserver(() => note(`side=${document.querySelectorAll('.bn-side-menu').length} menu=${document.querySelectorAll('.bn-drag-handle-menu').length} status=${document.querySelector('[data-testid="save-status"]')?.textContent ?? ''}`));
    watch.observe(document.body, { subtree: true, childList: true, characterData: true });
    w.menuStop = () => {
      watch.disconnect();
      for (const k of kinds) window.removeEventListener(k, seen, true);
    };
  });
  await block.locator('.bn-block-content').first().hover();
  const grip = page.locator('.bn-side-menu [draggable="true"]');
  await expect(grip).toBeVisible();
  await grip.click();
  try {
    await expect(page.locator('.bn-drag-handle-menu')).toBeVisible();
  } catch (err) {
    console.log((await page.evaluate(() => (window as { menuLog?: string[] }).menuLog ?? [])).slice(0, 120).join('\n'));
    throw err;
  }
}
