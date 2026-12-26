// Milestone M1, end to end: typing shortcuts, formatting, the block menu, nesting, undo and
// redo, F6, and moving a block to another page. Every result is checked on disk.
import { expect, test } from '@playwright/test';
import { join } from 'node:path';
import { closeApp, launch, SHOTS_DIR } from './launch.ts';
import { editorBlocks, newPage, openBlockMenu, readDb, saved } from './helpers.ts';

const shot = (name: string): string => join(SHOTS_DIR, name);

test('typing shortcuts, formatting, nesting, undo and redo, F6', async () => {
  const run = await launch();
  const { page, dataDir } = run;
  const pageId = await newPage(page, 'Shortcuts');

  // Markdown-style shortcuts at the start of a line
  await page.keyboard.type('## Small title');
  await page.keyboard.press('Enter');
  await page.keyboard.type('1. First');
  await page.keyboard.press('Enter');
  await page.keyboard.type('Second');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Enter');
  await page.keyboard.type('> Quoted');
  await page.keyboard.press('Enter');
  await page.keyboard.type('* Point');
  await page.keyboard.press('Enter');
  await page.keyboard.type('Nested point');
  await page.keyboard.press('Tab'); // indent under "Point"
  await page.keyboard.press('Enter');
  await page.keyboard.press('Shift+Tab'); // and back out
  await page.keyboard.press('Enter');
  await page.keyboard.press('Enter');

  // inline formatting by keyboard
  await page.keyboard.type('plain ');
  await page.keyboard.press('Control+b');
  await page.keyboard.type('bold');
  await page.keyboard.press('Control+b');
  await page.keyboard.type(' ');
  await page.keyboard.press('Control+i');
  await page.keyboard.type('italic');
  await page.keyboard.press('Control+i');
  await page.keyboard.type(' ');
  await page.keyboard.press('Control+u');
  await page.keyboard.type('under');
  await page.keyboard.press('Control+u');
  await page.keyboard.type(' ');
  await page.keyboard.press('Control+Shift+s');
  await page.keyboard.type('gone');
  await page.keyboard.press('Control+Shift+s');
  await page.keyboard.type(' `code` end');
  await page.keyboard.press('Enter');
  await page.keyboard.type('" Said');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Enter'); // an empty quote line leaves the quote
  await page.keyboard.type('a **strong** word');
  await page.keyboard.press('Enter');
  await page.keyboard.type('---');
  await expect(editorBlocks(page, 'divider')).toHaveCount(1);
  await saved(page);

  const rows = () =>
    readDb<{ id: string; type: string; plain_text: string; content: string; props: string; parent_block_id: string | null }>(
      dataDir,
      'select id, type, plain_text, content, props, parent_block_id from blocks where page_id = ? order by parent_block_id is not null, position',
      pageId,
    );
  let r = rows();
  const byText = (t: string) => r.find((x) => x.plain_text === t)!;
  expect(byText('Small title').type).toBe('heading');
  expect(JSON.parse(byText('Small title').props).level).toBe(2);
  expect(byText('First').type).toBe('numbered_list_item');
  expect(byText('Second').type).toBe('numbered_list_item');
  expect(byText('Quoted').type).toBe('quote');
  expect(byText('Point').type).toBe('bulleted_list_item');
  expect(byText('Nested point').parent_block_id).toBe(byText('Point').id);
  const styled = r.find((x) => x.plain_text.startsWith('plain '))!;
  expect(styled.plain_text).toBe('plain bold italic under gone code end');
  const nodes = JSON.parse(styled.content) as { text: string; styles?: Record<string, unknown> }[];
  const style = (t: string) => nodes.find((n) => n.text === t)?.styles ?? {};
  expect(style('bold')).toEqual({ bold: true });
  expect(style('italic')).toEqual({ italic: true });
  expect(style('under')).toEqual({ underline: true });
  expect(style('gone')).toEqual({ strike: true });
  expect(style('code')).toEqual({ code: true });
  expect(r.some((x) => x.type === 'divider')).toBe(true);
  expect(r.find((x) => x.plain_text === 'Said')?.type).toBe('quote');
  const strong = JSON.parse(r.find((x) => x.plain_text === 'a strong word')!.content) as { text: string; styles?: Record<string, unknown> }[];
  expect(strong.find((n) => n.text === 'strong')?.styles).toEqual({ bold: true });

  // text colour from the selection toolbar (our label)
  await editorBlocks(page, 'paragraph').filter({ hasText: 'plain bold' }).locator('.bn-inline-content').dblclick({ position: { x: 5, y: 5 } }); // selects "plain"
  const colourButton = page.locator('.bn-formatting-toolbar [aria-label="Colour"], .bn-formatting-toolbar [data-test="colors"]').first();
  await expect(colourButton).toBeVisible();
  await page.screenshot({ path: shot('S06-format-toolbar.png') });
  await colourButton.click();
  await page.locator('[data-test="text-color-red"]').click();
  await saved(page);
  r = rows();
  const coloured = JSON.parse(r.find((x) => x.plain_text.startsWith('plain '))!.content) as { text: string; styles?: Record<string, unknown> }[];
  expect(coloured.find((n) => n.text === 'plain')?.styles).toEqual({ textColor: 'red' });
  // the colour on screen is our token, not BlockNote's own
  const shown = await page.evaluate(() => {
    const span = document.querySelector('.bn-editor [data-style-type="textColor"][data-value="red"]');
    const probe = document.createElement('span');
    probe.style.color = 'var(--tk-block-red)';
    document.body.append(probe);
    const want = getComputedStyle(probe).color;
    probe.remove();
    return { got: span ? getComputedStyle(span).color : null, want };
  });
  expect(shown.got).toBe(shown.want);

  // undo and redo
  await editorBlocks(page, 'quote').filter({ hasText: 'Quoted' }).click();
  await page.keyboard.press('End');
  await page.keyboard.type(' again');
  await expect(editorBlocks(page, 'quote').filter({ hasText: 'Quoted' })).toHaveText('Quoted again');
  await page.keyboard.press('Control+z');
  await expect(editorBlocks(page, 'quote').filter({ hasText: 'Quoted' })).toHaveText('Quoted');
  await page.keyboard.press('Control+y');
  await expect(editorBlocks(page, 'quote').filter({ hasText: 'Quoted' })).toHaveText('Quoted again');
  await page.keyboard.press('Control+z');
  await expect(editorBlocks(page, 'quote').filter({ hasText: 'Quoted' })).toHaveText('Quoted');
  await page.keyboard.press('Control+Shift+z');
  await expect(editorBlocks(page, 'quote').filter({ hasText: 'Quoted' })).toHaveText('Quoted again');
  await saved(page);
  expect(rows().find((x) => x.type === 'quote' && x.plain_text.startsWith('Quoted'))!.plain_text).toBe('Quoted again');

  // F6 leaves the editor for the sidebar; Shift+F6 from the editor goes to the title
  await page.keyboard.press('F6');
  await expect(page.locator('[data-testid="sidebar"] :focus')).toHaveCount(1);
  await editorBlocks(page, 'quote').filter({ hasText: 'Quoted' }).click();
  await page.keyboard.press('Shift+F6');
  await expect(page.getByTestId('page-title')).toBeFocused();

  await closeApp(run);
  expect(run.problems).toEqual([]);
});

test('block menu: turn into, colour, duplicate, move up and down, move to page, delete', async () => {
  const run = await launch();
  const { page, dataDir } = run;
  const targetId = await newPage(page, 'Target');
  await page.keyboard.type('Already here');
  await saved(page);
  const pageId = await newPage(page, 'Source');
  for (const line of ['Alpha', 'Beta', 'Gamma', 'Leaving']) {
    await page.keyboard.type(line);
    await page.keyboard.press('Enter');
  }
  await saved(page);
  const order = () => readDb<{ id: string; type: string; plain_text: string; props: string }>(dataDir, 'select id, type, plain_text, props from blocks where page_id = ? order by position', pageId);

  // turn into
  await openBlockMenu(page, 'Alpha');
  await page.screenshot({ path: shot('S08-block-menu.png') });
  await page.getByTestId('block-menu-turn-into').click();
  await page.locator('.bn-menu-item', { hasText: 'To-do list' }).click();
  await expect(editorBlocks(page, 'checkListItem')).toHaveText(['Alpha']);

  // colour
  await openBlockMenu(page, 'Beta');
  await page.locator('.bn-drag-handle-menu .bn-menu-item', { hasText: 'Colour' }).click();
  await page.locator('[data-test="background-color-blue"]').click(); // the highlight row
  await page.keyboard.press('Escape');

  // duplicate
  await openBlockMenu(page, 'Gamma');
  await page.getByTestId('block-menu-duplicate').click();
  await expect(editorBlocks(page, 'paragraph').filter({ hasText: 'Gamma' })).toHaveCount(2);

  // move up
  await openBlockMenu(page, 'Beta');
  await page.getByTestId('block-menu-up').click();
  await saved(page);
  expect(order().map((b) => b.plain_text)).toEqual(['Beta', 'Alpha', 'Gamma', 'Gamma', 'Leaving']);
  expect(JSON.parse(order()[0]!.props).backgroundColor).toBe('blue');
  expect(order()[1]!.type).toBe('to_do');

  // move down
  await openBlockMenu(page, 'Beta');
  await page.getByTestId('block-menu-down').click();
  await saved(page);
  expect(order().map((b) => b.plain_text)).toEqual(['Alpha', 'Beta', 'Gamma', 'Gamma', 'Leaving']);

  // delete one of the copies
  await openBlockMenu(page, 'Gamma');
  await page.getByTestId('block-menu-delete').click();
  await expect(editorBlocks(page, 'paragraph').filter({ hasText: 'Gamma' })).toHaveCount(1);

  // move to another page
  await openBlockMenu(page, 'Leaving');
  await page.getByTestId('block-menu-move-to').click();
  await page.getByTestId('move-to-target').filter({ hasText: 'Target' }).click();
  await expect(editorBlocks(page, 'paragraph').filter({ hasText: 'Leaving' })).toHaveCount(0);
  await saved(page);
  // keep typing on the source page: saves still work after the move
  await editorBlocks(page, 'paragraph').filter({ hasText: 'Gamma' }).click();
  await page.keyboard.press('End');
  await page.keyboard.type(' still saves');
  await saved(page);
  expect(order().map((b) => b.plain_text)).toEqual(['Alpha', 'Beta', 'Gamma still saves']);
  const target = readDb<{ plain_text: string }>(dataDir, 'select plain_text from blocks where page_id = ? order by position', targetId);
  expect(target.map((b) => b.plain_text)).toEqual(['Already here', 'Leaving']);
  await expect(page.getByTestId('save-failed')).toHaveCount(0);

  // several blocks at once: select Beta and Gamma, turn both into bulleted list items
  await editorBlocks(page, 'paragraph').filter({ hasText: 'Beta' }).click();
  await page.keyboard.press('Home');
  await page.keyboard.press('Shift+ArrowDown');
  await page.keyboard.press('Shift+End');
  await openBlockMenu(page, 'Beta');
  await page.getByTestId('block-menu-turn-into').click();
  await page.locator('.bn-menu-item', { hasText: 'Bulleted list' }).click();
  await expect(editorBlocks(page, 'bulletListItem')).toHaveCount(2);
  await saved(page);
  expect(order().map((b) => b.type)).toEqual(['to_do', 'bulleted_list_item', 'bulleted_list_item']);

  await page.locator(`[data-testid="tree-row"][data-page-id="${targetId}"]`).click();
  await expect(editorBlocks(page, 'paragraph').filter({ hasText: 'Leaving' })).toHaveCount(1);

  await closeApp(run);
  expect(run.problems).toEqual([]);
});

test('links with Ctrl+K, emoji with ":", a date with "@", drag a block by its grip', async () => {
  const run = await launch();
  const { page, dataDir } = run;
  const pageId = await newPage(page, 'Links and emoji');
  for (const line of ['One', 'Two', 'Three']) {
    await page.keyboard.type(line);
    await page.keyboard.press('Enter');
  }
  // a link on selected text
  await page.keyboard.type('Visit the site');
  await page.keyboard.press('Shift+Home');
  await page.keyboard.press('Control+k');
  const url = page.locator('.bn-form-popover input').last();
  await expect(url).toBeVisible();
  await url.fill('https://example.org/');
  await page.keyboard.press('Enter');
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  // emoji picker
  await page.keyboard.type(':grinning');
  await expect(page.getByRole('gridcell', { name: 'Grinning face', exact: true })).toBeVisible();
  await page.keyboard.press('Enter');
  // a date after "@"
  await page.keyboard.type(' Due ');
  await page.keyboard.type('@tomor');
  await expect(page.locator('.bn-suggestion-menu-item').first()).toContainText('Tomorrow');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('date-mention')).toHaveCount(1);
  await saved(page);

  // drag "Three" by its grip and drop it on the top half of "One"
  const blockOf = (t: string) => page.locator('.bn-editor .bn-block-outer').filter({ hasText: t }).last();
  await blockOf('Three').locator('.bn-inline-content').hover();
  const grip = page.locator('.bn-side-menu [draggable="true"]');
  await expect(grip).toBeVisible();
  const box = (await blockOf('One').locator('.bn-inline-content').boundingBox())!;
  const at = { clientX: box.x + 10, clientY: box.y + 2 };
  const dt = await page.evaluateHandle(() => new DataTransfer());
  await grip.dispatchEvent('dragstart', { dataTransfer: dt });
  const surface = blockOf('One').locator('.bn-inline-content');
  await surface.dispatchEvent('dragover', { dataTransfer: dt, ...at });
  await surface.dispatchEvent('drop', { dataTransfer: dt, ...at });
  await grip.dispatchEvent('dragend', { dataTransfer: dt });
  await saved(page);
  const rows = readDb<{ plain_text: string; content: string }>(dataDir, 'select plain_text, content from blocks where page_id = ? and parent_block_id is null order by position', pageId);
  expect(rows.slice(0, 3).map((r) => r.plain_text)).toEqual(['Three', 'One', 'Two']);
  const link = JSON.parse(rows.find((r) => r.plain_text === 'Visit the site')!.content)[0];
  expect(link.type).toBe('link');
  expect(link.href).toBe('https://example.org/');
  expect(rows[rows.length - 1]!.plain_text).toMatch(/\p{Extended_Pictographic}/u);
  const due = JSON.parse(rows[rows.length - 1]!.content) as { type: string; date?: string }[];
  const tomorrow = new Date();
  tomorrow.setDate(tomorrow.getDate() + 1);
  const want = `${tomorrow.getFullYear()}-${String(tomorrow.getMonth() + 1).padStart(2, '0')}-${String(tomorrow.getDate()).padStart(2, '0')}`;
  expect(due.find((n) => n.type === 'date')?.date).toBe(want);

  await closeApp(run);
  expect(run.problems).toEqual([]);
  // the date comes back after a restart
  const again = await launch(dataDir);
  await expect(again.page.getByTestId('date-mention')).toHaveAttribute('data-date', want);
  await closeApp(again);
  expect(again.problems).toEqual([]);
});
