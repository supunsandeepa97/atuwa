// Makes docs/images/*.png from sample notes. Run by hand: PICTURES=1, or the Pictures workflow.
import { expect } from '@playwright/test';
import { closeApp, freshDataDir, launch, test } from './launch.ts';
import { newPage, slash } from './helpers.ts';
test('pictures for the README', async () => {
  test.skip(process.env.PICTURES !== '1', 'only made on request');
  const run = await launch(freshDataDir()); const { page } = run;
  await run.app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0]!.setSize(1240, 800); });
  await newPage(page, 'Recipes'); await page.keyboard.type('Dhal curry, pol sambol and hoppers.');
  await newPage(page, 'Reading list'); await page.keyboard.type('Books to borrow from the library.');
  // database
  await page.getByTestId('new-page').click(); await page.keyboard.type('Garden log');
  await page.getByTestId('starter-database').click();
  const v = page.getByTestId('database-view'); await expect(v).toBeVisible();
  for (const [name, type] of [['Bed', 'select'], ['Harvested', 'checkbox']] as const) {
    await v.getByTestId('add-property-button').click();
    await page.keyboard.type(name);
    await page.getByTestId('add-property').locator(`[data-testid="type-option"][data-type="${type}"]`).click();
    await expect(page.getByTestId('add-property')).toBeHidden();
  }
  const col = async (n: string) => (await v.locator('[data-testid="db-column"]', { hasText: n }).getAttribute('data-prop-id'))!;
  const bed = await col('Bed'), tags = await col('Tags'), done = await col('Harvested');
  const rows: [string, string, string, boolean][] = [['Gotukola', 'North bed', 'greens', true], ['Green chillies', 'Pots', 'spice', false], ['Long beans', 'South bed', 'vegetable', false], ['Curry leaves', 'Pots', 'spice', true], ['Pumpkin', 'South bed', 'vegetable', false]];
  for (const [title, b, t, h] of rows) {
    await v.getByTestId('new-row-button').click();
    await expect(v.getByTestId('cell-input')).toBeFocused();
    await page.keyboard.type(title); await page.keyboard.press('Enter');
    const r = v.locator('[data-testid="db-row"]', { hasText: title });
    const c = (id: string) => r.locator(`[data-testid="db-cell"][data-prop-id="${id}"]`);
    await c(tags).click(); await expect(page.getByTestId('option-search')).toBeFocused(); await page.keyboard.type(t); await page.waitForTimeout(150); await page.keyboard.press('Enter'); await page.keyboard.press('Escape');
    await expect(c(tags).getByTestId('option-chip')).toHaveCount(1);
    await c(bed).click(); await expect(page.getByTestId('option-search')).toBeFocused(); await page.keyboard.type(b); await page.waitForTimeout(150); await page.keyboard.press('Enter');
    await expect(c(bed).getByTestId('option-chip')).toHaveCount(1);
    if (h) await c(done).click();
  }
  await page.keyboard.press('Control+,');
  await page.getByTestId('settings-dialog').or(page.getByRole('dialog')).first().waitFor();
  await page.locator('[data-value="dark"]').click(); await page.keyboard.press('Escape');
  await page.waitForTimeout(600); await page.screenshot({ path: 'docs/images/database-dark.png' });
  await page.keyboard.press('Control+,'); await page.locator('[data-value="light"]').click(); await page.keyboard.press('Escape');
  await newPage(page, 'Weekend trip to Ella');
  await page.keyboard.type('Train leaves Colombo Fort at 5:55. Pack light and bring a rain jacket.');
  await page.keyboard.press('Enter');
  await slash(page, 'heading 2', 'Heading 2'); await page.keyboard.type('Before we go'); await page.keyboard.press('Enter');
  await slash(page, 'to-do', 'To-do'); await page.keyboard.type('Book the guest house'); await page.keyboard.press('Enter');
  await page.keyboard.type('Download the hiking map'); await page.keyboard.press('Enter');
  await page.keyboard.type('Charge the camera');
  await page.waitForTimeout(800);
  await page.screenshot({ path: 'docs/images/page-light.png' });
  await closeApp(run);
});

test('a tour in pictures, to look at by eye: light, dark and a 150 % screen', async () => {
  test.skip(process.env.PICTURES !== '1', 'only made on request');
  test.setTimeout(240_000);
  for (const [look, scale] of [['light', '1'], ['dark', '1'], ['light', '1.5'], ['dark', '1.5']] as const) {
    const run = await launch(freshDataDir(), {}, [`--force-device-scale-factor=${scale}`]); const { page } = run;
    const shot = async (name: string): Promise<void> => { await page.waitForTimeout(400); await page.screenshot({ path: `e2e/.results/tour/${look}-${scale}-${name}.png` }); };
    await shot('0-start');
    await page.keyboard.press('Control+,'); await page.locator(`[data-value="${look}"]`).click(); await shot('1-settings'); await page.keyboard.press('Escape');
    await newPage(page, 'Everything on one page');
    await page.keyboard.type('Bold words'); await page.keyboard.press('Shift+Home'); await page.keyboard.press('Control+b'); await shot('2-toolbar'); await page.keyboard.press('End'); await page.keyboard.press('Enter');
    await page.keyboard.type('# First'); await page.keyboard.press('Enter');
    await page.keyboard.type('[] a task'); await page.keyboard.press('Enter'); await page.keyboard.press('Enter');
    await page.keyboard.type('## Second'); await page.keyboard.press('Enter');
    await slash(page, 'callout', 'Callout'); await page.keyboard.type('Mind the step'); await page.keyboard.press('Enter');
    await slash(page, 'code', 'Code'); await page.keyboard.type('const a = 1;'); await page.keyboard.press('Control+Enter');
    await page.keyboard.type('/'); await shot('3-slash'); await page.keyboard.press('Escape'); await page.keyboard.press('Backspace');
    await shot('4-page');
    await page.locator('.bn-editor [data-content-type="checkListItem"]').hover(); await page.locator('.bn-side-menu [draggable="true"]').click(); await shot('5-block-menu'); await page.keyboard.press('Escape');
    await page.getByTestId('page-menu-button').click(); await shot('6-page-menu'); await page.keyboard.press('Escape');
    await page.keyboard.press('Control+p'); await page.keyboard.type('page'); await shot('7-search'); await page.keyboard.press('Escape');
    await page.getByTestId('page-title').hover(); await page.getByTestId('add-icon').click(); await shot('8-emoji'); await page.keyboard.press('Escape');
    await newPage(page, 'Table of things'); await page.getByTestId('starter-database').click();
    const v = page.getByTestId('database-view'); await expect(v).toBeVisible();
    await v.getByTestId('new-row-button').click(); await expect(v.getByTestId('cell-input')).toBeFocused(); await page.keyboard.type('Row'); await page.keyboard.press('Enter'); await shot('9-database');
    await v.locator('[data-testid="db-column"]').nth(1).click(); await shot('a-property-menu'); await page.keyboard.press('Escape');
    await page.getByTestId('open-trash').click(); await shot('b-trash'); await page.keyboard.press('Escape');
    await page.keyboard.press('Control+\\'); await shot('c-no-sidebar');
    await closeApp(run);
  }
});
