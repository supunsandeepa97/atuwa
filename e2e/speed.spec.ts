// Fix F3: a speed budget that is measured, not assumed.
// Measures on the BUILT app, on a throwaway data folder:
//   1. start to first window showing the sidebar (empty folder, then folder holding a 5,000-block page)
//   2. opening the 5,000-block page from another page (3 times, median)
//   3. typing delay on that page (per key: keydown to the next painted frame after the text changed)
// Numbers are printed and written to e2e\.results\speed.json. Assertions are only loose sanity limits.
import { expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { keysBetween } from '../src/data/order.ts';
import { uuidv7 } from '../src/data/ids.ts';
import { closeApp, freshDataDir, start, test } from './launch.ts';
import type { Running } from './launch.ts';

const BLOCKS = 5000;
const BATCH = 500;
const MID_MARK = 'MIDDLE-MARK';
const END_MARK = 'END-MARK';
const KEYS = 50;

const median = (xs: number[]): number => {
  const s = [...xs].sort((a, b) => a - b);
  const n = s.length;
  return n === 0 ? NaN : n % 2 ? s[(n - 1) / 2]! : (s[n / 2 - 1]! + s[n / 2]!) / 2;
};
const percentile = (xs: number[], p: number): number => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length === 0 ? NaN : s[Math.min(s.length - 1, Math.ceil((p / 100) * s.length) - 1)]!;
};
const round = (n: number): number => Math.round(n * 10) / 10;

/** Time from the process launch to the sidebar being visible in the first window. */
async function timedStart(dataDir: string): Promise<{ run: Running; ms: number }> {
  const t0 = performance.now();
  const app = await start(dataDir);
  const page = await app.firstWindow();
  await expect(page.getByTestId('sidebar')).toBeVisible();
  const ms = performance.now() - t0;
  return { run: { app, page, dataDir, problems: [], outside: [] }, ms };
}

const rowOf = (page: Page, pageId: string) => page.locator(`[data-testid="tree-row"][data-page-id="${pageId}"]`);

test('speed budget: start, open a 5,000-block page, typing delay', async () => {
  test.setTimeout(600_000);
  const dataDir = freshDataDir();

  // ---------- 1a. start on an empty folder ----------
  const first = await timedStart(dataDir);
  let run = first.run;
  let page = run.page;
  const startEmptyMs = first.ms;

  // ---------- 2. seed: an "Other" page and the big page, 5,000 blocks through blocks.save ----------
  const make = async (title: string): Promise<{ id: string; revision: number }> => {
    const r = await page.evaluate((t) => window.notes.invoke('page.create', { parentId: null, title: t }), title);
    if (!r.ok) throw new Error(`page.create failed: ${r.message}`);
    return { id: r.value.page.id, revision: r.value.page.revision };
  };
  const other = await make('Other page');
  const big = await make('Big page');

  const ids = Array.from({ length: BLOCKS }, () => uuidv7());
  const keys = keysBetween(null, null, BLOCKS);
  const midIndex = 2501;
  const inputs = ids.map((id, i) => {
    let type: 'paragraph' | 'heading' | 'bulleted_list_item' = 'paragraph';
    let props: Record<string, unknown> = {};
    if (i !== midIndex && i !== BLOCKS - 1) {
      if (i % 50 === 0) {
        type = 'heading';
        props = { level: 2 };
      } else if (i % 7 === 3) {
        type = 'bulleted_list_item';
      }
    }
    const text =
      i === midIndex
        ? `Block ${i} ${MID_MARK}: the quick brown fox jumps over the lazy dog.`
        : i === BLOCKS - 1
          ? `Block ${i} ${END_MARK}: the last sentence of this long page.`
          : `Block ${i}: the quick brown fox jumps over the lazy dog, number ${i * 7919}.`;
    return { id, parentBlockId: null, type, props, content: [{ type: 'text' as const, text }], position: keys[i]! };
  });

  const seedT0 = performance.now();
  let revision = big.revision;
  for (let i = 0; i < BLOCKS; i += BATCH) {
    const batch = inputs.slice(i, i + BATCH);
    const r = await page.evaluate((input) => window.notes.invoke('blocks.save', input), { pageId: big.id, baseRevision: revision, upserts: batch, deletes: [] });
    if (!r.ok) throw new Error(`blocks.save failed at ${i}: ${r.code} ${r.message}`);
    revision = r.value.revision;
  }
  const seedMs = performance.now() - seedT0;
  console.log(`SPEED seed: ${BLOCKS} blocks saved in ${round(seedMs)} ms (${BLOCKS / BATCH} calls)`);
  await closeApp(run);

  // ---------- 1b. start again, now with the big page in the data ----------
  const second = await timedStart(dataDir);
  run = second.run;
  page = run.page;
  const startWithDataMs = second.ms;
  const problems: string[] = [];
  page.on('pageerror', (err) => problems.push(`pageerror: ${err.message}`));

  // ---------- 3. open the big page from the other page, 3 times ----------
  await expect(rowOf(page, other.id)).toBeVisible();
  await expect(rowOf(page, big.id)).toBeVisible();
  const goOther = async (): Promise<void> => {
    await rowOf(page, other.id).click();
    await expect(page.getByTestId('page-title')).toHaveValue('Other page');
    await expect(page.getByTestId('page-view')).toHaveAttribute('data-page-id', other.id);
    await page.waitForTimeout(500); // let the other page settle
  };
  const openMs: number[] = [];
  const lastId = ids[BLOCKS - 1]!;
  for (let n = 0; n < 3; n += 1) {
    await goOther();
    await page.evaluate((last) => {
      const w = window as unknown as { __open: { t0: number; t1: number } };
      w.__open = { t0: 0, t1: 0 };
      document.addEventListener('click', () => { if (!w.__open.t0) w.__open.t0 = performance.now(); }, { capture: true, once: true });
      // the cheap test for "the last block is drawn": its wrapper exists in the editor
      const found = (): boolean => document.querySelector(`.bn-editor [data-id="${last}"]`) !== null;
      const obs = new MutationObserver(() => {
        if (w.__open.t0 && !w.__open.t1 && found()) {
          obs.disconnect();
          requestAnimationFrame(() => { w.__open.t1 = performance.now(); }); // next frame after the last block is in the DOM
        }
      });
      obs.observe(document.body, { subtree: true, childList: true });
    }, lastId);
    await rowOf(page, big.id).click();
    await page.waitForFunction(() => (window as unknown as { __open: { t1: number } }).__open.t1 > 0, undefined, { timeout: 60_000, polling: 20 });
    const t = await page.evaluate(() => (window as unknown as { __open: { t0: number; t1: number } }).__open);
    openMs.push(t.t1 - t.t0);
    const count = await page.locator('.bn-editor [data-content-type]').count();
    console.log(`SPEED open #${n + 1}: ${round(t.t1 - t.t0)} ms (${count} blocks in the DOM)`);
  }
  const openMedian = median(openMs);

  // ---------- 4. typing delay on the big page ----------
  await expect(page.getByTestId('page-view')).toHaveAttribute('data-page-id', big.id);
  await page.waitForTimeout(1000); // let the page settle after the last open
  const mid = page.locator('.bn-editor [data-content-type="paragraph"]').filter({ hasText: MID_MARK });
  await mid.click();
  await page.keyboard.press('End');
  await page.evaluate(() => {
    const w = window as unknown as { __lat: number[]; __down: number; __waiting: boolean };
    w.__lat = [];
    w.__down = 0;
    w.__waiting = false;
    document.addEventListener('keydown', (e) => { w.__down = e.timeStamp; w.__waiting = true; }, true);
    const editor = document.querySelector('.bn-editor');
    const obs = new MutationObserver(() => {
      if (!w.__waiting) return;
      w.__waiting = false; // first change after the key; the next painted frame ends the measurement
      requestAnimationFrame(() => requestAnimationFrame(() => w.__lat.push(performance.now() - w.__down)));
    });
    if (editor) obs.observe(editor, { subtree: true, childList: true, characterData: true });
  });
  const typed = 'abcdefghijklmnopqrstuvwxyzabcdefghijklmnopqrstuvwx'.slice(0, KEYS);
  for (let i = 0; i < KEYS; i += 1) {
    await page.keyboard.press(typed[i]!);
    await page.waitForFunction((n) => (window as unknown as { __lat: number[] }).__lat.length >= n, i + 1, { timeout: 15_000, polling: 10 });
    await page.waitForTimeout(40);
  }
  const lat = await page.evaluate(() => (window as unknown as { __lat: number[] }).__lat);
  const keyMedian = median(lat);
  const keyP95 = percentile(lat, 95);
  const keyMax = Math.max(...lat);

  // the typed text reaches the disk
  await expect(page.getByTestId('save-status')).toHaveText('Saved', { timeout: 30_000 });
  const stored = await page.evaluate((id) => window.notes.invoke('page.get', { pageId: id }), big.id);
  if (!stored.ok) throw new Error(`page.get failed: ${stored.message}`);
  const midText = stored.value.blocks
    .map((b) => (Array.isArray(b.content) ? b.content.map((n) => (n.type === 'text' ? n.text : '')).join('') : ''))
    .find((t) => t.includes(MID_MARK));
  expect(midText).toContain(typed);

  // ---------- 5. report ----------
  const result = {
    measuredAt: new Date().toISOString(),
    blocks: BLOCKS,
    startEmptyMs: round(startEmptyMs),
    startWithDataMs: round(startWithDataMs),
    openMs: openMs.map(round),
    openMedianMs: round(openMedian),
    keyCount: lat.length,
    keyMedianMs: round(keyMedian),
    keyP95Ms: round(keyP95),
    keyMaxMs: round(keyMax),
    seedMs: round(seedMs),
  };
  console.log(`SPEED start (empty folder): ${result.startEmptyMs} ms`);
  console.log(`SPEED start (with ${BLOCKS}-block page): ${result.startWithDataMs} ms`);
  console.log(`SPEED open ${BLOCKS}-block page: median ${result.openMedianMs} ms (runs ${result.openMs.join(', ')})`);
  console.log(`SPEED typing delay over ${lat.length} keys: median ${result.keyMedianMs} ms, p95 ${result.keyP95Ms} ms, max ${result.keyMaxMs} ms`);
  const dir = join(dirname(fileURLToPath(import.meta.url)), '.results');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'speed.json'), JSON.stringify(result, null, 2));

  await closeApp(run);

  // ---------- 6. generous sanity limits (slow PC); a bad number is still reported above ----------
  expect(problems).toEqual([]);
  expect(lat.length).toBe(KEYS);
  expect(startEmptyMs, 'start on an empty folder').toBeLessThan(15_000);
  expect(startWithDataMs, 'start with the big page').toBeLessThan(15_000);
  expect(openMedian, 'open the big page').toBeLessThan(30_000);
  expect(keyMedian, 'typing delay, median').toBeLessThan(500);
});
