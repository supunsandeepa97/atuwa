// Milestone M0, end to end, on the BUILT app (strict content security policy, sandboxed
// window). Every test gets its own throwaway data folder. Screenshots go to e2e/.shots.
import { expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { spawn } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import electron from 'electron';
import { APP_DIR, closeApp, freshDataDir, launch, SHOTS_DIR, test } from './launch.ts';

mkdirSync(SHOTS_DIR, { recursive: true });
/** Outside Electron the package is the path of its program. */
const electronPath = electron as unknown as string;
const shot = (name: string): string => join(SHOTS_DIR, name);

/** Reads the app's database file from outside the app (read only), as proof of what is on disk. */
function readDb<T>(dataDir: string, sql: string, ...params: (string | number)[]): T[] {
  const db = new DatabaseSync(join(dataDir, 'notes.db'), { readOnly: true });
  try {
    return db.prepare(sql).all(...params) as T[];
  } finally {
    db.close();
  }
}

async function saved(page: Page): Promise<void> {
  await expect(page.getByTestId('save-status')).toHaveText('Saved');
}

async function newPage(page: Page, title: string): Promise<string> {
  await page.getByTestId('new-page').click();
  await expect(page.getByTestId('page-title')).toBeFocused();
  await expect(page.getByTestId('page-title')).toHaveValue('');
  await page.keyboard.type(title);
  await page.keyboard.press('Enter'); // moves to the first block
  return (await page.getByTestId('page-view').getAttribute('data-page-id')) ?? '';
}

const editorBlocks = (page: Page, type: string) => page.locator(`.bn-editor [data-content-type="${type}"]`);

test('create a page, write, close, reopen, find it by search', async () => {
  const dataDir = freshDataDir();
  let run = await launch(dataDir);
  let { page } = run;

  // --- first start: nothing yet ---
  await expect(page.getByTestId('no-page')).toBeVisible();
  await expect(page.getByTestId('sidebar')).toContainText('No pages yet');
  const info = await page.evaluate(() => window.notes.invoke('app.info', undefined));
  expect(info.ok && info.value.dataDir).toBe(dataDir);
  expect(info.ok && info.value.packaged).toBe(false);
  await page.screenshot({ path: shot('S01-empty.png') });

  // --- a new page: title, paragraph, heading, bullet list, to-do ---
  const pageId = await newPage(page, 'Trip plan');
  await page.screenshot({ path: shot('S05.png') }); // new page: title typed, body empty
  await page.keyboard.type('Pack the bags the night before.');
  await page.keyboard.press('Enter');
  await page.keyboard.type('# Route');
  await page.keyboard.press('Enter');
  await page.keyboard.type('- First stop');
  await page.keyboard.press('Enter');
  await page.keyboard.type('Second stop');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Enter'); // an empty item leaves the list
  await page.keyboard.type('[] Book the tickets');
  await page.keyboard.press('Enter');
  await page.keyboard.type('Charge the camera');
  await saved(page);

  await expect(editorBlocks(page, 'heading')).toHaveText(['Route']);
  await expect(editorBlocks(page, 'bulletListItem')).toHaveText(['First stop', 'Second stop']);
  await expect(editorBlocks(page, 'checkListItem')).toHaveText(['Book the tickets', 'Charge the camera']);
  await editorBlocks(page, 'checkListItem').first().locator('input[type=checkbox]').check();
  await saved(page);

  // the sidebar and the window title follow the page title
  await expect(page.getByTestId('tree-row')).toHaveText(['Trip plan']);
  await expect(page.getByTestId('tree-row')).toHaveAttribute('aria-current', 'page');
  await expect(page).toHaveTitle('Trip plan - Atuwa');
  await page.screenshot({ path: shot('S04.png') });
  await page.screenshot({ path: shot('S01.png') });
  await page.getByTestId('sidebar').screenshot({ path: shot('S02.png') });

  // --- Tailwind 4 compiled the token theme (the two points tailwind.theme.css flags, and more) ---
  const css = await page.evaluate(() => {
    const read = (el: Element | null, ...props: string[]): string[] => (el ? props.map((p) => getComputedStyle(el).getPropertyValue(p)) : []);
    const sidebar = document.querySelector('[data-testid="sidebar"]');
    const label = [...(sidebar?.querySelectorAll('div') ?? [])].find((d) => d.textContent === 'Pages') ?? null;
    return {
      sidebar: read(sidebar, 'padding-top', 'background-color', 'width'),
      label: read(label, 'font-size', 'line-height', 'font-weight', 'color'),
      strip: read(document.querySelector('[data-testid="window-strip"]'), 'height'),
      title: read(document.querySelector('[data-testid="page-title"]'), 'font-size', 'font-weight'),
    };
  });
  expect(css.sidebar).toEqual(['8px', 'rgb(245, 246, 248)', '260px']); // p-2 on the 4 px unit, bg-surface, sidebar-width
  expect(css.label).toEqual(['12px', '16px', '500', 'rgb(89, 97, 112)']); // text-xs with its line height and weight, text-faint
  expect(css.strip).toEqual(['40px']);
  expect(css.title).toEqual(['40px', '700']);
  const builtCss = readdirSync(join(APP_DIR, 'out', 'renderer', 'assets'))
    .filter((f) => f.endsWith('.css'))
    .map((f) => readFileSync(join(APP_DIR, 'out', 'renderer', 'assets', f), 'utf8'))
    .join('\n');
  expect(builtCss).toContain('--tk-surface');
  expect(builtCss).toMatch(/transition-duration:\s*var\(--tw-duration,\s*var\(--tk-motion-fast\)\)|--default-transition-duration:\s*var\(--tk-motion-fast\)/);

  // --- close right after typing: the close must wait for the save ---
  await editorBlocks(page, 'checkListItem').last().click();
  await page.keyboard.press('End');
  await page.keyboard.type(' and the spare battery');
  await closeApp(run); // no wait for "Saved"
  expect(run.problems).toEqual([]);
  expect(run.outside).toEqual([]); // works offline: the window asked the network for nothing
  expect(readdirSync(dataDir)).not.toContain('notes.db-wal'); // the write-ahead log was folded back on quit

  const rows = readDb<{ type: string; plain_text: string; props: string }>(
    dataDir,
    'select type, plain_text, props from blocks where page_id = ? order by position',
    pageId,
  );
  expect(rows.map((r) => [r.type, r.plain_text])).toEqual([
    ['paragraph', 'Pack the bags the night before.'],
    ['heading', 'Route'],
    ['bulleted_list_item', 'First stop'],
    ['bulleted_list_item', 'Second stop'],
    ['to_do', 'Book the tickets'],
    ['to_do', 'Charge the camera and the spare battery'],
  ]);
  expect(JSON.parse(rows[4]!.props).checked).toBe(true);

  // --- reopen: the page comes back as it was ---
  run = await launch(dataDir);
  page = run.page;
  await expect(page.getByTestId('page-title')).toHaveValue('Trip plan');
  await expect(editorBlocks(page, 'paragraph').first()).toHaveText('Pack the bags the night before.');
  await expect(editorBlocks(page, 'heading')).toHaveText(['Route']);
  await expect(editorBlocks(page, 'bulletListItem')).toHaveText(['First stop', 'Second stop']);
  await expect(editorBlocks(page, 'checkListItem')).toHaveText(['Book the tickets', 'Charge the camera and the spare battery']);
  await expect(editorBlocks(page, 'checkListItem').first().locator('input[type=checkbox]')).toBeChecked();
  await expect(editorBlocks(page, 'checkListItem').last().locator('input[type=checkbox]')).not.toBeChecked();
  const revisionBefore = readDb<{ revision: number }>(dataDir, 'select revision from pages where id = ?', pageId)[0]!.revision;

  // --- search: by a word in the text, then by the title ---
  await newPage(page, 'Another page');
  await page.keyboard.type('Nothing about travel here.');
  await saved(page);
  await page.keyboard.press('Control+p');
  await expect(page.getByTestId('search-dialog')).toBeVisible();
  await expect(page.getByTestId('search-input')).toBeFocused();
  await page.screenshot({ path: shot('S09-recent.png') });
  await page.keyboard.type('battery');
  await expect(page.getByTestId('search-result')).toHaveCount(1);
  await expect(page.getByTestId('search-result')).toContainText('Trip plan');
  await expect(page.getByTestId('search-result').locator('mark')).toHaveText('battery');
  await page.screenshot({ path: shot('S09.png') });
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('search-dialog')).toBeHidden();
  await expect(page.getByTestId('page-title')).toHaveValue('Trip plan');

  await page.getByTestId('open-search').click();
  await page.keyboard.type('trip');
  await expect(page.getByTestId('search-result').first()).toContainText('Trip plan');
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('search-dialog')).toBeHidden();
  await page.getByTestId('open-search').click();
  await page.keyboard.type('zzzz-nothing');
  await expect(page.getByTestId('search-dialog')).toContainText('No results for');
  await page.screenshot({ path: shot('S09-empty.png') });
  await page.keyboard.press('Escape');

  await closeApp(run);
  expect(run.problems).toEqual([]);
  expect(run.outside).toEqual([]);
  // opening and reading a page writes nothing to its blocks
  expect(readDb<{ revision: number }>(dataDir, 'select revision from pages where id = ?', pageId)[0]!.revision).toBe(revisionBefore);
});

test('only changed blocks are written by a save', async () => {
  const run = await launch();
  const { page, dataDir } = run;
  const pageId = await newPage(page, 'Changed blocks');
  for (const line of ['Line one', 'Line two', 'Line three', 'Line four']) {
    await page.keyboard.type(line);
    await page.keyboard.press('Enter');
  }
  await saved(page);
  const read = () => readDb<{ id: string; plain_text: string; updated_at: string; position: string }>(dataDir, 'select id, plain_text, updated_at, position from blocks where page_id = ? order by position', pageId);
  const revision = () => readDb<{ revision: number }>(dataDir, 'select revision from pages where id = ?', pageId)[0]!.revision;
  const before = read();
  expect(before.map((b) => b.plain_text)).toEqual(['Line one', 'Line two', 'Line three', 'Line four']);
  const rev0 = revision();
  await page.waitForTimeout(20); // so a rewritten row would get a later time stamp

  // edit one block
  await editorBlocks(page, 'paragraph').nth(2).click();
  await page.keyboard.press('End');
  await page.keyboard.type(', edited');
  await saved(page);
  const afterEdit = read();
  expect(afterEdit.map((b) => b.plain_text)).toEqual(['Line one', 'Line two', 'Line three, edited', 'Line four']);
  expect(afterEdit.filter((b, i) => b.updated_at !== before[i]!.updated_at).map((b) => b.plain_text)).toEqual(['Line three, edited']);

  // add one block in the middle: one new row, no other row touched (its order key fits between its neighbours)
  await editorBlocks(page, 'paragraph').nth(0).click();
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  await page.keyboard.type('Between one and two');
  await saved(page);
  const afterInsert = read();
  expect(afterInsert.map((b) => b.plain_text)).toEqual(['Line one', 'Between one and two', 'Line two', 'Line three, edited', 'Line four']);
  const untouched = afterInsert.filter((b) => b.plain_text !== 'Between one and two');
  expect(untouched.map((b) => [b.id, b.updated_at, b.position])).toEqual(afterEdit.map((b) => [b.id, b.updated_at, b.position]));
  expect(revision()).toBeGreaterThan(rev0);

  await closeApp(run);
  expect(run.problems).toEqual([]);
});

test('sub-page block, page mention, and deleting several blocks at once', async () => {
  const run = await launch();
  const { page, dataDir } = run;
  const parentId = await newPage(page, 'Parent');
  await page.keyboard.type('Alpha');
  await page.keyboard.press('Enter');
  await page.keyboard.type('Beta');
  await page.keyboard.press('Enter');
  await page.keyboard.type('Gamma');
  await page.keyboard.press('Enter');
  await page.keyboard.type('Typed just before the sub-page was added'); // not saved yet when the next click lands

  // --- a sub-page made from the sidebar shows up as a block in its parent ---
  const parentRow = page.locator(`[data-testid="tree-row"][data-page-id="${parentId}"]`);
  await parentRow.hover();
  await parentRow.getByTestId('tree-add-child').click();
  await expect(page.getByTestId('page-title')).toBeFocused();
  await expect(page.getByTestId('page-title')).toHaveValue('');
  const childId = (await page.getByTestId('page-view').getAttribute('data-page-id')) ?? '';
  expect(childId).not.toBe(parentId);
  await page.keyboard.type('Child');
  await page.keyboard.press('Enter');
  await page.keyboard.type('Inside the child page.');
  await saved(page);
  await expect(page.getByTestId('tree-row')).toHaveText(['Parent', 'Child']);
  await expect(page.locator(`[data-testid="tree-row"][data-page-id="${childId}"]`)).toHaveAttribute('aria-level', '2');

  await parentRow.click();
  await expect(page.getByTestId('page-title')).toHaveValue('Parent');
  const subBlock = page.getByTestId('child-page-block');
  await expect(subBlock).toHaveCount(1);
  await expect(subBlock).toHaveText('Child');
  // the typing that was unsaved when the sub-page was added is still there, and so is the block
  await expect(editorBlocks(page, 'paragraph').filter({ hasText: 'Typed just before' })).toHaveCount(1);
  const stored = readDb<{ type: string; plain_text: string; ref_page_id: string | null }>(dataDir, 'select type, plain_text, ref_page_id from blocks where page_id = ? order by position', parentId);
  expect(stored.map((b) => b.type).sort()).toEqual(['child_page', 'paragraph', 'paragraph', 'paragraph', 'paragraph']);
  expect(stored.find((b) => b.type === 'child_page')!.ref_page_id).toBe(childId);
  expect(stored.map((b) => b.plain_text)).toContain('Typed just before the sub-page was added');

  // --- a page mention ---
  await editorBlocks(page, 'paragraph').filter({ hasText: 'Typed just before' }).click();
  await page.keyboard.press('End');
  await page.keyboard.type(' see @Chi');
  const menuItem = page.locator('.bn-suggestion-menu-item', { hasText: 'Child' });
  await expect(menuItem).toBeVisible();
  await page.keyboard.press('Enter');
  const mention = page.getByTestId('page-mention');
  await expect(mention).toHaveCount(1);
  await expect(mention).toHaveText('Child');
  await saved(page);
  const links = readDb<{ n: number }>(dataDir, 'select count(*) as n from page_links where target_page_id = ?', childId);
  expect(links[0]!.n).toBe(1);
  await page.screenshot({ path: shot('S04-subpage-mention.png') });

  // --- select several blocks and delete them ---
  await editorBlocks(page, 'paragraph').filter({ hasText: 'Alpha' }).click();
  await page.keyboard.press('Home');
  await page.keyboard.down('Shift');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('End');
  await page.keyboard.up('Shift');
  await page.screenshot({ path: shot('S04-several-blocks-selected.png') });
  await page.keyboard.press('Delete');
  await saved(page);
  const afterDelete = readDb<{ type: string; plain_text: string }>(dataDir, 'select type, plain_text from blocks where page_id = ? order by position', parentId);
  expect(afterDelete.map((b) => b.plain_text).filter((t) => ['Alpha', 'Beta', 'Gamma'].includes(t))).toEqual([]);
  expect(afterDelete.filter((b) => b.type === 'child_page')).toHaveLength(1); // the sub-page block was not in the selection

  // --- the mention and the sub-page block both open the page ---
  await mention.click();
  await expect(page.getByTestId('page-title')).toHaveValue('Child');
  await expect(editorBlocks(page, 'paragraph').first()).toHaveText('Inside the child page.');
  await parentRow.click();
  await expect(page.getByTestId('page-title')).toHaveValue('Parent');
  await page.getByTestId('child-page-block').click();
  await expect(page.getByTestId('page-title')).toHaveValue('Child');

  // --- renaming the child updates the block and the mention in the parent ---
  await page.getByTestId('page-title').click();
  await page.keyboard.press('End');
  await page.keyboard.type(' renamed');
  await parentRow.click();
  await expect(page.getByTestId('child-page-block')).toHaveText('Child renamed');
  await expect(page.getByTestId('page-mention')).toHaveText('Child renamed');

  // --- the tree folds and unfolds ---
  await parentRow.getByTestId('tree-toggle').click();
  await expect(page.getByTestId('tree-row')).toHaveText(['Parent']);
  await expect(parentRow).toHaveAttribute('aria-expanded', 'false');
  await parentRow.getByTestId('tree-toggle').click();
  await expect(page.getByTestId('tree-row')).toHaveText(['Parent', 'Child renamed']);
  await page.getByTestId('sidebar').screenshot({ path: shot('S02-tree.png') });

  await closeApp(run);
  expect(run.problems).toEqual([]);
  expect(run.outside).toEqual([]);
});

test('killed in the middle of non-stop typing: at most the last 2 seconds are missing', async () => {
  const typingMs = Number(process.env.NOTESAPP_KILL_TYPING_MS ?? 15_000);
  test.setTimeout(typingMs + 90_000);
  const dataDir = freshDataDir();
  const run = await launch(dataDir);
  const { page } = run;
  const pageId = await newPage(page, 'Typing without a pause');

  const token = (i: number): string => `w${String(i).padStart(5, '0')}`;
  const typedAt: number[] = []; // typedAt[i] = when token i had been typed in full
  let stop = false;
  const typing = (async () => {
    for (let i = 0; !stop; i += 1) {
      try {
        await page.keyboard.type(`${token(i)} `, { delay: 12 }); // a key every 12 ms: the 500 ms quiet time never comes
        typedAt.push(Date.now());
        if (i % 15 === 14) await page.keyboard.press('Enter'); // new blocks too, not one ever-growing block
      } catch {
        break; // the app is gone
      }
    }
  })();

  await new Promise((resolve) => setTimeout(resolve, typingMs));
  // Kill the whole process tree with no goodbye, WHILE the keys keep coming: taskkill runs beside
  // the typing loop, and the moment of death is when the app's process is seen to exit. (Stopping
  // the typing first would give the 500 ms quiet-time save a chance and prove nothing.)
  const proc = run.app.process();
  const died = new Promise<number>((resolve) => proc.once('exit', () => resolve(Date.now())));
  const lastKeyBeforeKill = typedAt.length;
  if (process.platform === 'win32') spawn('taskkill', ['/F', '/T', '/PID', String(proc.pid)], { stdio: 'ignore' });
  else proc.kill('SIGKILL');
  const killedAt = await died;
  stop = true;
  await typing;
  await new Promise((resolve) => setTimeout(resolve, 500));
  expect(typedAt.length, 'typing was still going on when the app died').toBeGreaterThan(lastKeyBeforeKill - 1);
  expect(killedAt - typedAt[typedAt.length - 1]!, 'the last word was typed within half a second of the kill').toBeLessThan(500);

  const text = readDb<{ plain_text: string }>(dataDir, 'select plain_text from blocks where page_id = ? order by position', pageId)
    .map((r) => r.plain_text)
    .join(' ');
  const storedTokens = new Set(text.split(/\s+/).filter((t) => /^w\d{5}$/.test(t)));
  let lastStored = -1;
  for (let i = 0; i < typedAt.length; i += 1) if (storedTokens.has(token(i))) lastStored = i;
  expect(lastStored).toBeGreaterThan(10);
  for (let i = 0; i <= lastStored; i += 1) expect(storedTokens.has(token(i)), `token ${i} is stored`).toBe(true); // no holes
  const lostMs = killedAt - typedAt[lastStored]!;
  console.log(`kill test: typed ${typedAt.length} words in ${typingMs} ms, ${lastStored + 1} on disk, last ${lostMs} ms of typing missing`);
  expect(lostMs).toBeLessThanOrEqual(2000);
  expect(readDb<{ integrity_check: string }>(dataDir, 'pragma integrity_check')[0]!.integrity_check).toBe('ok');

  // the app starts again on the same folder and shows what was saved
  const again = await launch(dataDir);
  await expect(again.page.getByTestId('page-title')).toHaveValue('Typing without a pause');
  await expect(again.page.locator('.bn-editor')).toContainText(token(lastStored));
  await expect(again.page.locator('.bn-editor')).toContainText(token(0));
  await closeApp(again);
  expect(again.problems).toEqual([]);
});

test('one running copy per data folder, and the window is locked down', async () => {
  const run = await launch();
  const { page, dataDir } = run;
  await expect(page.getByTestId('app')).toHaveAttribute('data-ready', 'true');

  // a second start on the same folder gives up at once and leaves the first running
  // (a plain process: it is gone before Playwright could attach to it)
  const env: NodeJS.ProcessEnv = { ...process.env, NOTESAPP_DATA_DIR: dataDir };
  delete env.ELECTRON_RUN_AS_NODE;
  const other = spawn(electronPath, [APP_DIR], { cwd: APP_DIR, env, stdio: 'ignore' });
  const second = await new Promise<string>((resolve) => {
    other.once('exit', (code) => resolve(code === 0 ? 'quit' : `exit code ${code}`));
    other.once('error', (err) => resolve(err.message));
    setTimeout(() => resolve('still running'), 15_000);
  });
  if (second === 'still running') other.kill();
  expect(second).toBe('quit');
  expect(await run.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(1);
  expect(await page.evaluate(() => window.notes.invoke('app.info', undefined))).toMatchObject({ ok: true });

  // the window has no Node; the only bridge is window.notes
  const world = await page.evaluate(() => ({
    require: typeof (globalThis as Record<string, unknown>).require,
    process: typeof (globalThis as Record<string, unknown>).process,
    bridge: Object.keys(window.notes).sort(),
  }));
  expect(world).toEqual({ require: 'undefined', process: 'undefined', bridge: ['flushed', 'invoke', 'on'] });
  // an unknown command comes back as a refusal with a code, not as a crash
  const unknown = await page.evaluate(() => (window.notes.invoke as (n: string, i: unknown) => Promise<unknown>)('fs.readFile', { path: 'C:/' }));
  expect(unknown).toMatchObject({ ok: false, code: 'invalid' });

  // the content security policy stops a script that did not come with the app's files
  const blocked = await page.evaluate(
    () =>
      new Promise<string>((resolve) => {
        document.addEventListener('securitypolicyviolation', (e) => resolve(e.violatedDirective), { once: true });
        const s = document.createElement('script');
        s.textContent = 'window.__injected = true';
        document.head.appendChild(s);
        setTimeout(() => resolve((window as unknown as { __injected?: boolean }).__injected ? 'it ran' : 'no report'), 2000);
      }),
  );
  expect(blocked).toContain('script-src');

  await closeApp(run);
});

test('headings 1 to 3, a numbered list and a quote are typed with their shortcuts and come back after a restart', async () => {
  const dataDir = freshDataDir();
  let run = await launch(dataDir);
  const pageId = await newPage(run.page, 'Headings');
  for (const [mark, text] of [['#', 'Level one'], ['##', 'Level two'], ['###', 'Level three']] as const) {
    await run.page.keyboard.type(`${mark} ${text}`);
    await run.page.keyboard.press('Enter');
  }
  // a numbered list and a quote, typed with their shortcuts
  await run.page.keyboard.type('1. Step one');
  await run.page.keyboard.press('Enter');
  await run.page.keyboard.type('Step two');
  await run.page.keyboard.press('Enter');
  await run.page.keyboard.press('Enter');
  await run.page.keyboard.type('" A quoted line');
  await saved(run.page);
  const others = readDb<{ type: string; plain_text: string }>(dataDir, "select type, plain_text from blocks where page_id = ? and type in ('numbered_list_item', 'quote') order by position", pageId);
  expect(others.map((b) => [b.type, b.plain_text])).toEqual([['numbered_list_item', 'Step one'], ['numbered_list_item', 'Step two'], ['quote', 'A quoted line']]);
  const stored = readDb<{ type: string; plain_text: string; props: string }>(dataDir, "select type, plain_text, props from blocks where page_id = ? and type = 'heading' order by position", pageId);
  expect(stored.map((b) => [b.plain_text, JSON.parse(b.props).level])).toEqual([['Level one', 1], ['Level two', 2], ['Level three', 3]]);
  await closeApp(run);

  run = await launch(dataDir);
  // wait for the reopened page to be drawn before reading it (M2: read straight away raced the load)
  await expect(run.page.locator('.bn-editor [data-content-type="heading"]')).toHaveCount(3);
  const levels = await run.page.locator('.bn-editor [data-content-type="heading"]').evaluateAll((els) =>
    els.map((el) => {
      const h = el.querySelector('h1,h2,h3,h4,h5,h6');
      return [el.textContent, h?.tagName ?? 'none', h ? getComputedStyle(h).fontSize : ''];
    }),
  );
  expect(levels.map(([t, tag]) => [t, tag])).toEqual([['Level one', 'H1'], ['Level two', 'H2'], ['Level three', 'H3']]);
  // sizes come from the type tokens: 2xl, xl, lg
  expect(levels.map(([, , size]) => size)).toEqual(['30px', '24px', '20px']);
  await expect(run.page.locator('.bn-editor [data-content-type="numberedListItem"]')).toHaveText(['Step one', 'Step two']);
  await expect(run.page.locator('.bn-editor [data-content-type="quote"]')).toHaveText(['A quoted line']);
  await closeApp(run);
  expect(run.problems).toEqual([]);
});

test('keys typed straight after "New page" all land in the title', async () => {
  const run = await launch();
  const { page } = run;
  await expect(page.getByTestId('app')).toHaveAttribute('data-ready', 'true');
  for (const title of ['Quick first page', 'Quick second page']) {
    await page.getByTestId('new-page').click();
    await page.keyboard.type(title); // no wait for the page to load
    await expect(page.getByTestId('page-title')).toHaveValue(title);
  }
  await expect(page.getByTestId('tree-row')).toHaveText(['Quick first page', 'Quick second page']);
  await closeApp(run);
  expect(run.problems).toEqual([]);
});

test('typing in the title without a pause is still saved every 1.5 seconds', async () => {
  const run = await launch();
  const { page, dataDir } = run;
  const pageId = await newPage(page, 'T');
  await page.getByTestId('page-title').click();
  await page.keyboard.press('End');
  const seen = new Set<string>();
  const until = Date.now() + 4000;
  while (Date.now() < until) {
    await page.keyboard.type('x', { delay: 0 });
    await page.waitForTimeout(60); // a key every 60 ms: the 400 ms quiet time never comes
    seen.add(readDb<{ title: string }>(dataDir, 'select title from pages where id = ?', pageId)[0]!.title);
  }
  // the stored title moved on more than once while the typing went on
  expect(seen.size).toBeGreaterThanOrEqual(3);
  await closeApp(run);
  expect(run.problems).toEqual([]);
});
