// Backup to a folder, driven through Settings on the BUILT app. The system's folder dialog is
// answered by the test. Temp folders only.
import { expect } from '@playwright/test';
import type { ElectronApplication, Page } from '@playwright/test';
import { mkdirSync, mkdtempSync, readdirSync, renameSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { closeApp, freshDataDir, launch, SHOTS_DIR, test } from './launch.ts';
import { newPage, readDb, saved } from './helpers.ts';

mkdirSync(SHOTS_DIR, { recursive: true });
const shot = (name: string): string => join(SHOTS_DIR, name);
const PASS = 'a long backup passphrase';

async function openBackups(page: Page): Promise<void> {
  await page.keyboard.press('Control+Comma');
  await page.getByTestId('settings-section-backups').click();
  await expect(page.getByTestId('folder-section')).toBeVisible();
}

/** The next folder dialog answers this path ('' = Cancel). */
async function pick(app: ElectronApplication, path: string): Promise<void> {
  await app.evaluate(({ dialog }, p) => {
    dialog.showOpenDialog = (async () => ({ canceled: p === '', filePaths: p === '' ? [] : [p] })) as never;
  }, path);
}

const copies = (stick: string): string[] => readdirSync(join(stick, 'Atuwa backup', 'copies'), { recursive: true }).map(String).filter((f) => f.endsWith('.db.gz.enc'));

test('backup folder: choose, passphrase, back up, stick out and in, restore, then a new PC', async () => {
  const stick = mkdtempSync(join(tmpdir(), 'notesapp-e2e-stick-'));
  const dataDir = freshDataDir();
  const run = await launch(dataDir);
  const { page, app } = run;
  await expect(page.getByTestId('app')).toHaveAttribute('data-ready', 'true');
  await newPage(page, 'Before');
  await page.keyboard.type('Written before the copy.');
  await saved(page);

  await openBackups(page);
  await expect(page.getByTestId('folder-off')).toBeVisible();
  await expect(page.getByTestId('gdrive-off')).toBeVisible();
  await page.screenshot({ path: shot('folder-off.png') });

  // Cancel changes nothing; the app's own folder is refused in words
  await pick(app, '');
  await page.getByTestId('folder-choose').click();
  await expect(page.getByTestId('folder-choose')).toBeEnabled();
  await expect(page.getByTestId('folder-off')).toBeVisible();
  await pick(app, dataDir);
  await page.getByTestId('folder-choose').click();
  await expect(page.getByTestId('folder-error')).toContainText('where Atuwa keeps your notes');

  await pick(app, stick);
  await page.getByTestId('folder-choose').click();
  await expect(page.getByTestId('folder-account')).toHaveText(`Folder: ${join(stick, 'Atuwa backup')}`);
  await expect(page.getByTestId('folder-error')).toHaveCount(0);
  await page.getByTestId('folder-passphrase').click();
  await page.keyboard.type(PASS);
  await page.getByTestId('folder-passphrase2').click();
  await page.keyboard.type(PASS);
  await page.screenshot({ path: shot('folder-passphrase.png') });
  await page.getByTestId('folder-set-passphrase').click();
  await expect(page.getByTestId('folder-last-upload')).not.toContainText('none yet');
  await expect(page.getByTestId('folder-backup-now')).toBeEnabled();
  const first = copies(stick).length;
  expect(first).toBe(1);
  await page.getByTestId('folder-backup-now').click();
  await expect(page.getByTestId('folder-message')).toHaveText('Copied to the backup folder.');
  expect(copies(stick).length).toBe(2);
  // Google Drive stays off
  await expect(page.getByTestId('gdrive-off')).toBeVisible();

  // the stick is pulled out, then back in
  renameSync(stick, `${stick}-away`);
  await page.getByTestId('folder-backup-now').click();
  await expect(page.getByTestId('folder-error')).toContainText('cannot be reached');
  renameSync(`${stick}-away`, stick);
  await page.getByTestId('folder-backup-now').click();
  await expect(page.getByTestId('folder-message')).toHaveText('Copied to the backup folder.');
  await expect(page.getByTestId('folder-last-error')).toHaveCount(0);
  await page.screenshot({ path: shot('folder-ready.png') });
  await page.keyboard.press('Escape');

  // written after the copy: the restore takes it away
  await newPage(page, 'After');
  await saved(page);
  await openBackups(page);
  await page.getByTestId('folder-show-copies').click();
  await expect(page.getByTestId('folder-copy-row')).toHaveCount(3);
  await page.screenshot({ path: shot('folder-copies.png') });
  await page.getByTestId('folder-copy-row').first().getByTestId('folder-copy-restore').click();
  await page.getByTestId('confirm-ok').click();
  await expect(page.getByTestId('tree-row')).toHaveText(['Before']);
  await expect(page.getByTestId('app')).toHaveAttribute('data-ready', 'true');
  await openBackups(page);
  await expect(page.getByTestId('folder-account')).toContainText(stick);
  expect(run.outside).toEqual([]);
  await closeApp(run);
  expect(run.problems).toEqual([]);

  // a new PC with the same stick
  const newDir = freshDataDir();
  const second = await launch(newDir);
  await expect(second.page.getByTestId('app')).toHaveAttribute('data-ready', 'true');
  await openBackups(second.page);
  await pick(second.app, stick);
  await second.page.getByTestId('folder-choose').click();
  await second.page.getByTestId('folder-unlock-input').fill('not the passphrase');
  await second.page.getByTestId('folder-unlock').click();
  await expect(second.page.getByTestId('folder-error')).toHaveText('That passphrase does not open the backups in this folder.');
  await second.page.getByTestId('folder-unlock-input').fill(PASS);
  await second.page.getByTestId('folder-unlock').click();
  await second.page.getByTestId('folder-show-copies').click();
  await second.page.getByTestId('folder-copy-row').first().getByTestId('folder-copy-restore').click();
  await second.page.getByTestId('confirm-ok').click();
  await expect(second.page.getByTestId('tree-row')).toHaveText(['Before']);
  expect(readDb<{ title: string }>(newDir, 'select title from pages').map((r) => r.title)).toEqual(['Before']);

  // stop using it: the copies stay
  await expect(second.page.getByTestId('app')).toHaveAttribute('data-ready', 'true');
  await openBackups(second.page);
  const kept = copies(stick).length;
  await second.page.getByTestId('folder-disconnect').click();
  await second.page.getByTestId('confirm-ok').click();
  await expect(second.page.getByTestId('folder-off')).toBeVisible();
  expect(copies(stick).length).toBe(kept);
  await closeApp(second);
  expect(second.problems).toEqual([]);
});
