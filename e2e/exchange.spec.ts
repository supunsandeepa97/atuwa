// Page history, export, import and the note about a newer version, on the BUILT app. The system's
// folder dialog is answered by the test; "GitHub" is a small server on this PC. Temp folders only.
import { expect } from '@playwright/test';
import type { ElectronApplication, Page } from '@playwright/test';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { closeApp, freshDataDir, launch, SHOTS_DIR, test } from './launch.ts';
import { newPage, readDb, saved } from './helpers.ts';

mkdirSync(SHOTS_DIR, { recursive: true });
const shot = (name: string): string => join(SHOTS_DIR, name);
const temp = (): string => mkdtempSync(join(tmpdir(), 'notesapp-e2e-exchange-'));

async function pick(app: ElectronApplication, path: string): Promise<void> {
  await app.evaluate(({ dialog }, p) => {
    dialog.showOpenDialog = (async () => ({ canceled: p === '', filePaths: p === '' ? [] : [p] })) as never;
  }, path);
}

async function pageMenu(page: Page, item: string): Promise<void> {
  await page.getByTestId('page-menu-button').click();
  await page.locator(`[data-testid="page-menu"] [data-item="${item}"]`).click();
}

const textOf = (dataDir: string, pageId: string): string => readDb<{ content: string }>(dataDir, 'select content from blocks where page_id = ? order by position', pageId).map((r) => r.content).join('\n');

test('page history: an older version is shown and put back, and the text it replaced is kept', async () => {
  const run = await launch();
  const { page, dataDir } = run;
  const id = await newPage(page, 'Diary');
  await page.keyboard.type('The first words');
  await saved(page);
  await page.keyboard.press('Control+a');
  await page.keyboard.type('Something else');
  await saved(page);
  await expect.poll(() => textOf(dataDir, id)).toContain('Something else');
  expect(textOf(dataDir, id)).not.toContain('first words');

  await pageMenu(page, 'history');
  await expect(page.getByTestId('history-version')).toHaveCount(1);
  await expect(page.getByTestId('history-preview')).toContainText('The first words');
  await page.screenshot({ path: shot('history.png') });
  // the app's own shortcuts and stray letters wait until this window is closed
  for (const key of ['Control+p', 'Control+f', 'Control+t', 'Control+Comma', 'x']) await page.keyboard.press(key);
  await expect(page.getByRole('dialog')).toHaveCount(1);
  await expect(page.getByTestId('history-preview')).toContainText('The first words');
  await page.getByTestId('history-restore').click();
  await expect(page.getByTestId('page-history')).toHaveCount(0);
  await expect(page.getByTestId('page-content')).toContainText('The first words');
  expect(textOf(dataDir, id)).toContain('The first words');
  await expect(page.getByTestId('page-title')).toHaveValue('Diary');

  // typing goes on in the page that came back
  await page.locator('[data-testid="page-content"] .bn-inline-content').first().click();
  await page.keyboard.press('End');
  await page.keyboard.type(' and more');
  await saved(page);
  await expect.poll(() => textOf(dataDir, id)).toContain('The first words and more');

  await pageMenu(page, 'history');
  await expect(page.getByTestId('history-version').first()).toBeVisible();
  await page.getByTestId('history-version').filter({ hasText: 'before a restore' }).click();
  await expect(page.getByTestId('history-preview')).toContainText('Something else');
  await page.getByTestId('history-clear').click();
  await page.getByTestId('confirm-ok').click();
  await expect(page.getByTestId('history-empty')).toBeVisible();
  expect(readDb(dataDir, 'select 1 from page_versions')).toHaveLength(0);
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('page-history')).toHaveCount(0);
  await expect(page.getByTestId('page-content')).toContainText('The first words and more');
  expect(run.problems).toEqual([]);
  await closeApp(run);
});

test('page history: a locked page shows its versions but does not change', async () => {
  const run = await launch();
  const { page } = run;
  await newPage(page, 'Locked');
  await page.keyboard.type('one');
  await saved(page);
  await page.keyboard.press('Control+a');
  await page.keyboard.type('two');
  await saved(page);
  await pageMenu(page, 'lock');
  await expect(page.getByTestId('page-view')).toHaveAttribute('data-locked', 'true');
  await pageMenu(page, 'history');
  await expect(page.getByTestId('history-preview')).toContainText('one');
  await expect(page.getByTestId('history-restore')).toBeDisabled();
  await closeApp(run);
});

test('export as Markdown, HTML and PDF, then import what was exported', async () => {
  const out = temp();
  const run = await launch();
  const { page, app, dataDir } = run;
  await newPage(page, 'Travel: 2026');
  await page.keyboard.type('Bring the ');
  await page.keyboard.press('Control+b');
  await page.keyboard.type('blue');
  await page.keyboard.press('Control+b');
  await page.keyboard.type(' bag');
  // not waited for: the export saves what was typed last by itself

  await pageMenu(page, 'export');
  await page.screenshot({ path: shot('export.png') });
  await pick(app, ''); // Cancel in the folder dialog goes back to the choices
  await page.getByTestId('export-start').click();
  await expect(page.getByTestId('export-start')).toBeVisible();
  await pick(app, out);
  await page.getByTestId('export-start').click();
  await expect(page.getByTestId('exchange-done')).toContainText('1 page written');
  expect(readFileSync(join(out, 'Travel 2026.md'), 'utf8')).toBe('# Travel: 2026\n\nBring the **blue** bag\n');
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('exchange')).toHaveCount(0);

  for (const format of ['html', 'pdf']) {
    await pageMenu(page, 'export');
    await page.getByTestId(`export-${format}`).check();
    await page.getByTestId('export-start').click();
    await expect(page.getByTestId('exchange-done')).toContainText('1 page written', { timeout: 60_000 });
    await page.keyboard.press('Escape');
  }
  expect(readFileSync(join(out, 'Travel 2026.html'), 'utf8')).toContain('<strong>blue</strong>');
  const pdf = readFileSync(join(out, 'Travel 2026.pdf'));
  expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
  expect(statSync(join(out, 'Travel 2026.pdf')).size).toBeGreaterThan(5000);
  expect(app.windows()).toHaveLength(1);

  // everything, from Settings, and back in
  await page.keyboard.press('Control+Comma');
  await page.getByTestId('settings-section-exchange').click();
  await page.screenshot({ path: shot('settings-exchange.png') });
  await page.getByTestId('export-all').click();
  await expect(page.getByTestId('settings')).toHaveCount(0);
  await page.getByTestId('export-start').click();
  await expect(page.getByTestId('exchange-done')).toContainText('page');
  await page.keyboard.press('Escape');
  const all = readdirSync(out).find((n) => n.startsWith('Atuwa export '))!;

  writeFileSync(join(out, all, 'Second.md'), '# Second\n\n- [x] done\n\nSee [[Travel 2026]]\n');
  await page.keyboard.press('Control+Comma');
  await page.getByTestId('settings-section-exchange').click();
  await pick(app, join(out, all));
  await page.getByTestId('import-folder').click();
  await expect(page.getByTestId('exchange-done')).toContainText(all);
  await page.screenshot({ path: shot('import-done.png') });
  await page.getByTestId('import-open').click();
  await expect(page.getByTestId('page-title')).toHaveValue(all);
  const titles = readDb<{ title: string }>(dataDir, 'select title from pages order by title').map((r) => r.title);
  expect(titles.filter((x) => x === 'Travel: 2026')).toHaveLength(2);
  expect(titles).toContain('Second');
  await expect(page.locator('[data-testid="tree-row"]').filter({ hasText: all })).toBeVisible();
  await page.locator('[data-testid="page-content"]').getByText('Second').click();
  await expect(page.getByTestId('page-title')).toHaveValue('Second');
  await expect(page.getByTestId('page-content')).toContainText('See Travel: 2026');
  expect(run.problems).toEqual([]);
  expect(run.outside).toEqual([]);
  await closeApp(run);
});

test('import: what cannot be read is refused in words, and nothing changes', async () => {
  const dir = temp();
  writeFileSync(join(dir, 'bad.zip'), 'no zip');
  const run = await launch();
  const { page, app, dataDir } = run;
  await expect(page.getByTestId('app')).toHaveAttribute('data-ready', 'true');
  const count = (): number => readDb(dataDir, 'select 1 from pages').length;
  const before = count();
  await pick(app, join(dir, 'bad.zip'));
  await page.keyboard.press('Control+Comma');
  await page.getByTestId('settings-section-exchange').click();
  await page.getByTestId('import-file').click();
  await expect(page.getByTestId('exchange-failed')).toContainText('zip file cannot be read');
  await page.keyboard.press('Escape');
  await pick(app, '');
  await page.keyboard.press('Control+Comma');
  await page.getByTestId('settings-section-exchange').click();
  await page.getByTestId('import-file').click();
  await expect(page.getByTestId('exchange')).toHaveCount(0);
  expect(count()).toBe(before);
  await closeApp(run);
});

test('a newer version is announced once, can be hidden, and the check can be switched off', async () => {
  let asked = 0;
  const server = createServer((_req, res) => {
    asked += 1;
    res.writeHead(302, { location: 'https://github.com/supunsandeepa97/atuwa/releases/tag/v99.1.0' }).end();
  });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  const env = { NOTESAPP_UPDATE_TEST_SERVER: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
  try {
    const dataDir = freshDataDir();
    let run = await launch(dataDir, env);
    await expect(run.page.getByTestId('update-notice')).toContainText('Atuwa 99.1.0 is out', { timeout: 20_000 });
    await run.page.screenshot({ path: shot('update-notice.png') });
    const opened = await run.app.evaluate(({ shell }) => {
      const list: string[] = [];
      (globalThis as { opened?: string[] }).opened = list;
      shell.openExternal = (async (url: string) => void list.push(url)) as never;
      return list.length;
    });
    expect(opened).toBe(0);
    await run.page.getByTestId('update-open').click();
    await expect.poll(() => run.app.evaluate(() => (globalThis as { opened?: string[] }).opened)).toEqual(['https://github.com/supunsandeepa97/atuwa/releases']);

    // off: the message goes; on again: it is back without asking a second time that day
    await run.page.keyboard.press('Control+Comma');
    await run.page.getByTestId('settings-section-about').click();
    await expect(run.page.getByTestId('update-check')).toBeChecked();
    await run.page.getByTestId('update-check').click();
    await expect(run.page.getByTestId('update-notice')).toHaveCount(0);
    await run.page.getByTestId('update-check').click();
    await expect(run.page.getByTestId('update-notice')).toBeVisible();
    await run.page.keyboard.press('Escape');
    await run.page.getByTestId('update-dismiss').click();
    await expect(run.page.getByTestId('update-notice')).toHaveCount(0);
    expect(asked).toBe(1);
    await closeApp(run);

    run = await launch(dataDir, env);
    await run.page.waitForTimeout(6500); // past the moment of the check
    await expect(run.page.getByTestId('update-notice')).toHaveCount(0);
    expect(asked).toBe(1);
    await closeApp(run);

    // switched off before the first check: nothing is asked at all
    const quiet = await launch(freshDataDir(), env);
    await quiet.page.keyboard.press('Control+Comma');
    await quiet.page.getByTestId('settings-section-about').click();
    await quiet.page.getByTestId('update-check').click();
    await quiet.page.waitForTimeout(6500);
    expect(asked).toBe(1);
    await closeApp(quiet);
  } finally {
    server.close();
  }
});
