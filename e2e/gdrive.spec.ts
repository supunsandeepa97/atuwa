// Google Drive backup and restore, driven through Settings on the BUILT app against a fake Google
// (src/main/gdrive/fakeDrive.ts) on 127.0.0.1. The app reaches it only through
// NOTESAPP_GDRIVE_TEST_SERVER, which the packaged app ignores. Temp data folders only.
// After each dialog step a marker word is typed into a page and checked in notes.db on disk
// (the phase 1 lesson: keys going nowhere after a dialog).
import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { backupNow, listBackups } from '../src/data/backup.ts';
import type { Ctx } from '../src/data/context.ts';
import { MIGRATIONS, openDatabase } from '../src/data/db.ts';
import { importFile } from '../src/data/files.ts';
import { createPage } from '../src/data/pages.ts';
import { startFakeDrive } from '../src/main/gdrive/fakeDrive.ts';
import type { FakeDrive } from '../src/main/gdrive/fakeDrive.ts';
import { createGDrive } from '../src/main/gdrive/sync.ts';
import { testEndpoints } from '../src/main/gdrive/endpoints.ts';
import { closeApp, freshDataDir, launch, SHOTS_DIR } from './launch.ts';
import { newPage, readDb, saved } from './helpers.ts';

mkdirSync(SHOTS_DIR, { recursive: true });
const shot = (name: string): string => join(SHOTS_DIR, name);
const PASS = 'a long backup passphrase';

async function openBackups(page: Page): Promise<void> {
  await page.keyboard.press('Control+Comma');
  await expect(page.getByTestId('settings')).toBeVisible();
  await page.getByTestId('settings-section-backups').click();
  await expect(page.getByTestId('gdrive-section')).toBeVisible();
}

async function closeSettings(page: Page): Promise<void> {
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('settings')).toHaveCount(0);
}

/** Types a marker at the end of the open page and checks it reached notes.db on disk. */
async function marker(page: Page, dataDir: string, word: string): Promise<void> {
  await page.locator('.bn-editor [data-content-type="paragraph"]').last().locator('.bn-inline-content').click();
  await page.keyboard.press('End');
  await page.keyboard.type(` ${word}`);
  await saved(page);
  await expect
    .poll(() => readDb<{ t: string | null }>(dataDir, "select group_concat(plain_text, ' ') as t from blocks")[0]?.t ?? '')
    .toContain(word);
}

const dbCopies = (fake: FakeDrive) => [...fake.objects.values()].filter((o) => o.appProperties.atuwa === 'db');

test('google drive: off until Connect, connect, passphrase, back up, restore, disconnect', async () => {
  const fake = await startFakeDrive();
  const dataDir = freshDataDir();
  const run = await launch(dataDir, { NOTESAPP_GDRIVE_TEST_SERVER: fake.url });
  const { page } = run;
  try {
    await expect(page.getByTestId('app')).toHaveAttribute('data-ready', 'true');
    await newPage(page, 'Before');
    await page.keyboard.type('Written before the Drive backup.');
    await saved(page);

    // --- off: nothing is sent until Connect ---
    await openBackups(page);
    await expect(page.getByTestId('gdrive-off')).toContainText('Nothing leaves this computer');
    await page.waitForTimeout(6000); // past the start-up upload check (5 s)
    expect(fake.requests).toEqual([]);

    // --- typing into the new fields lands (Settings had no text fields before) ---
    await page.getByTestId('gdrive-client-id').click();
    await page.keyboard.type(fake.clientId);
    await expect(page.getByTestId('gdrive-client-id')).toHaveValue(fake.clientId);
    await page.getByTestId('gdrive-client-secret').click();
    await page.keyboard.type(fake.clientSecret);
    await page.getByTestId('gdrive-save').click();
    await expect(page.getByTestId('gdrive-message')).toHaveText('Saved.');
    // the secret is not shown again and is not in the plain state file
    await expect(page.getByTestId('gdrive-client-secret')).toHaveValue('');
    expect(readFileSync(join(dataDir, 'gdrive.json'), 'utf8')).not.toContain(fake.clientSecret);

    // --- connect (the "browser" is the fake sign-in page, which redirects to the loopback) ---
    await page.getByTestId('gdrive-connect').click();
    await expect(page.getByTestId('gdrive-account')).toHaveText('Connected as someone@example.com');
    await expect(page.getByTestId('gdrive-warning')).toContainText('nobody can open the copies');
    await page.screenshot({ path: shot('gdrive-passphrase.png') });

    // passphrases must match
    await page.getByTestId('gdrive-passphrase').click();
    await page.keyboard.type(PASS);
    await page.getByTestId('gdrive-passphrase2').click();
    await page.keyboard.type(`${PASS}x`);
    await page.getByTestId('gdrive-set-passphrase').click();
    await expect(page.getByTestId('gdrive-passphrase-problem')).toHaveText('The two passphrases are not the same.');
    await page.getByTestId('gdrive-passphrase2').fill('');
    await page.getByTestId('gdrive-passphrase2').click();
    await page.keyboard.type(PASS);
    await page.getByTestId('gdrive-set-passphrase').click();

    // on: the newest local backup goes up on its own
    await expect(page.getByTestId('gdrive-last-upload')).toContainText('Last upload:');
    await expect.poll(() => dbCopies(fake).length).toBe(1);
    await expect(page.getByTestId('gdrive-last-upload')).not.toContainText('none yet');
    for (const o of fake.objects.values()) expect(o.data.subarray(0, 7).toString('latin1')).toBe('ATUWAE1');

    // the secrets file is sealed by Windows: no refresh token or client secret in plain text
    const sealed = readFileSync(join(dataDir, 'gdrive-secrets.bin'));
    expect(sealed.includes(Buffer.from('1//fake-'))).toBe(false);
    expect(sealed.includes(Buffer.from(fake.clientSecret))).toBe(false);

    // back up now
    await page.getByTestId('gdrive-backup-now').click();
    await expect(page.getByTestId('gdrive-message')).toHaveText('Uploaded to Google Drive.');
    expect(dbCopies(fake).length).toBe(2);
    await page.screenshot({ path: shot('gdrive-connected.png') });
    await closeSettings(page);
    await marker(page, dataDir, 'MARKERAFTERCONNECT');

    // written after the copy: the restore takes it away
    await newPage(page, 'After');
    await page.keyboard.type('Written after the Drive backup.');
    await saved(page);
    await expect(page.getByTestId('tree-row')).toHaveCount(2);

    // --- restore from Drive: list, confirm (Cancel first), restore the newest copy ---
    await openBackups(page);
    await page.getByTestId('gdrive-show-copies').click();
    const rows = page.getByTestId('gdrive-copy-row');
    await expect(rows).toHaveCount(2);
    await expect(rows.first()).toContainText(/KB|B/);
    await page.screenshot({ path: shot('gdrive-copies.png') });
    await rows.first().getByTestId('gdrive-copy-restore').click();
    await expect(page.getByTestId('confirm-dialog')).toContainText('fresh backup');
    await page.getByTestId('confirm-cancel').click();
    await expect(page.getByTestId('confirm-dialog')).toHaveCount(0);
    await rows.first().getByTestId('gdrive-copy-restore').click();
    await page.getByTestId('confirm-ok').click();

    // the window reloads on the restored data
    await expect(page.getByTestId('app')).toHaveAttribute('data-ready', 'true');
    await expect(page.getByTestId('tree-row')).toHaveText(['Before']);
    expect(readDb<{ title: string }>(dataDir, 'select title from pages order by title').map((r) => r.title)).toEqual(['Before']);
    // the app still writes: open the page, type, check on disk
    await page.getByTestId('tree-row').first().click();
    await expect(page.getByTestId('page-title')).toHaveValue('Before');
    await marker(page, dataDir, 'MARKERAFTERRESTORE');

    // the connection survived the restore (its state is beside notes.db, not in it)
    await openBackups(page);
    await expect(page.getByTestId('gdrive-account')).toHaveText('Connected as someone@example.com');

    // --- disconnect: confirm, then off; the copies stay in Drive ---
    const objects = fake.objects.size;
    await page.getByTestId('gdrive-disconnect').click();
    await expect(page.getByTestId('confirm-dialog')).toContainText('stay there');
    await page.getByTestId('confirm-ok').click();
    await expect(page.getByTestId('gdrive-off')).toBeVisible();
    expect(fake.revoked.length).toBe(1);
    expect(fake.objects.size).toBe(objects);
    await closeSettings(page);
    await marker(page, dataDir, 'MARKERAFTERDISCONNECT');

    expect(run.outside).toEqual([]); // the window itself never touched the network
    await closeApp(run);
    expect(run.problems).toEqual([]);
  } finally {
    await fake.close();
  }
});

test('google drive: a new PC connects, unlocks with the passphrase and restores pages and files', async () => {
  const fake = await startFakeDrive();
  try {
    // the "old PC": made in this test process with the same code the app runs
    const oldDir = mkdtempSync(join(tmpdir(), 'notesapp-e2e-oldpc-'));
    let clock = Date.parse('2026-11-29T08:00:00Z');
    const ctx: Ctx = { db: openDatabase(join(oldDir, 'notes.db')), now: () => new Date((clock += 1000)), dataDir: oldDir };
    createPage(ctx, { parentId: null, title: 'From the old PC' });
    const bytes = randomBytes(40_000);
    const pic = importFile(ctx, { bytes, name: 'photo.jpg', mime: 'image/jpeg' });
    const sealer = { available: () => true, seal: (t: string) => Buffer.from(t, 'utf8').reverse(), open: (b: Buffer) => Buffer.from(b).reverse().toString('utf8') };
    const old = createGDrive({
      dataDir: oldDir,
      endpoints: testEndpoints(fake.url),
      sealer,
      openBrowser: async (url) => {
        await (await fetch(url)).text();
      },
      makeLocalBackup: () => {
        const p = backupNow(ctx).path;
        return { path: p, name: p.split(/[\\/]/).pop()! };
      },
      newestLocalBackup: () => {
        const b = listBackups(ctx)[0];
        return b ? { path: b.path, name: b.name } : null;
      },
      restoreFile: () => undefined,
      knownSchemaVersions: MIGRATIONS.map((m) => m.version),
      logN: 12,
    });
    old.configure({ clientId: fake.clientId, clientSecret: fake.clientSecret });
    await old.connect();
    await old.setPassphrase(PASS);
    await old.idle();
    await old.backupNow();
    ctx.db.close();

    // the new PC: an empty data folder
    const dataDir = freshDataDir();
    const run = await launch(dataDir, { NOTESAPP_GDRIVE_TEST_SERVER: fake.url });
    const { page } = run;
    await expect(page.getByTestId('app')).toHaveAttribute('data-ready', 'true');
    await openBackups(page);
    await page.getByTestId('gdrive-client-id').fill(fake.clientId);
    await page.getByTestId('gdrive-client-secret').fill(fake.clientSecret);
    await page.getByTestId('gdrive-connect').click();
    await expect(page.getByTestId('gdrive-unlock-form')).toBeVisible();

    // a wrong passphrase is refused in words
    await page.getByTestId('gdrive-unlock-input').click();
    await page.keyboard.type('not the passphrase');
    await page.getByTestId('gdrive-unlock').click();
    await expect(page.getByTestId('gdrive-error')).toHaveText('That passphrase does not open the backups in this Google Drive.');
    await page.getByTestId('gdrive-unlock-input').fill(PASS);
    await page.getByTestId('gdrive-unlock').click();
    await expect(page.getByTestId('gdrive-backup-now')).toBeVisible();

    // restore the old PC's copy (the one holding its page), not this PC's own first upload
    await page.getByTestId('gdrive-show-copies').click();
    await expect(page.getByTestId('gdrive-copy-row').first()).toBeVisible();
    // the old PC's copy is dated 29 Nov; this PC's own first upload is dated today
    const oldCopy = [...fake.objects.values()].find((o) => o.appProperties.atuwa === 'db' && o.appProperties.createdAt!.startsWith('2026-11-29'))!;
    expect(oldCopy).toBeTruthy();
    const oldRow = page.locator(`[data-testid="gdrive-copy-row"][data-id="${oldCopy.id}"]`);
    await expect(oldRow).toBeVisible();
    await oldRow.getByTestId('gdrive-copy-restore').click();
    await page.getByTestId('confirm-ok').click();

    await expect(page.getByTestId('app')).toHaveAttribute('data-ready', 'true');
    await expect(page.getByTestId('tree-row')).toHaveText(['From the old PC']);
    const target = join(dataDir, ...pic.relPath.split('/'));
    expect(existsSync(target)).toBe(true);
    expect(readFileSync(target).equals(bytes)).toBe(true);

    await page.getByTestId('tree-row').first().click();
    await expect(page.getByTestId('page-title')).toHaveValue('From the old PC');
    await page.locator('.bn-editor').click();
    await page.keyboard.type('MARKERNEWPC');
    await saved(page);
    await expect
      .poll(() => readDb<{ t: string | null }>(dataDir, "select group_concat(plain_text, ' ') as t from blocks")[0]?.t ?? '')
      .toContain('MARKERNEWPC');

    expect(run.outside).toEqual([]);
    await closeApp(run);
    expect(run.problems).toEqual([]);
  } finally {
    await fake.close();
  }
});

test('google drive: offline error in words, then after a restart the start-up job uploads the missed copy', async () => {
  test.setTimeout(240_000); // offline tries wait 2 s, 8 s and 30 s per request (D24)
  const fake = await startFakeDrive();
  const dataDir = freshDataDir();
  try {
    let run = await launch(dataDir, { NOTESAPP_GDRIVE_TEST_SERVER: fake.url });
    let { page } = run;
    await expect(page.getByTestId('app')).toHaveAttribute('data-ready', 'true');
    await newPage(page, 'Offline day');
    await page.keyboard.type('Written while Drive was away.');
    await saved(page);

    await openBackups(page);
    await page.getByTestId('gdrive-client-id').fill(fake.clientId);
    await page.getByTestId('gdrive-client-secret').fill(fake.clientSecret);
    await page.getByTestId('gdrive-connect').click();
    await page.getByTestId('gdrive-passphrase').fill(PASS);
    await page.getByTestId('gdrive-passphrase2').fill(PASS);
    await page.getByTestId('gdrive-set-passphrase').click();
    await expect.poll(() => dbCopies(fake).length).toBe(1);

    // offline: Back up now fails in plain words, and Settings keeps showing the problem
    await fake.stop();
    await page.getByTestId('gdrive-backup-now').click();
    const offline = 'No connection to Google Drive. The app will try again later.';
    await expect(page.getByTestId('gdrive-error')).toHaveText(offline, { timeout: 120_000 });
    await expect(page.getByTestId('gdrive-last-error')).toContainText(offline);
    await closeSettings(page);
    await marker(page, dataDir, 'MARKERWHILEOFFLINE');
    await closeApp(run);
    expect(run.problems).toEqual([]);

    // back online, next start: the sealed sign-in opens in a new process and the missed copy goes up
    await fake.start();
    run = await launch(dataDir, { NOTESAPP_GDRIVE_TEST_SERVER: fake.url });
    page = run.page;
    await expect(page.getByTestId('app')).toHaveAttribute('data-ready', 'true');
    await expect.poll(() => dbCopies(fake).length, { timeout: 30_000 }).toBe(2);
    await openBackups(page);
    await expect(page.getByTestId('gdrive-account')).toHaveText('Connected as someone@example.com');
    await expect(page.getByTestId('gdrive-last-error')).toHaveCount(0);
    await expect(page.getByTestId('gdrive-last-upload')).toContainText('Last upload:');
    await closeSettings(page);
    expect(run.outside).toEqual([]);
    await closeApp(run);
    expect(run.problems).toEqual([]);
  } finally {
    await fake.close();
  }
});
