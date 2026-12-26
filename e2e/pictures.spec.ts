// Makes docs/images/*.png from sample notes. Run by hand: PICTURES=1, or the Pictures workflow.
import { test, expect } from '@playwright/test';
import { closeApp, freshDataDir, launch } from './launch.ts';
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
