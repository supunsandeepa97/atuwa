// Milestone M4, end to end on the built app: picture, file, PDF, sound, web bookmark and
// link to page, each inserted in the real window with a small file the test makes itself, then
// checked again after a restart.
//
// The system's dialogs and "open with the default app / browser" are replaced inside the main
// process for the test (app.evaluate), so nothing opens on the PC and no dialog waits for a click.
// Paste and drop are sent as synthetic events with a DataTransfer (Playwright cannot paste or drop
// real files into Electron).
import { expect } from '@playwright/test';
import type { ElectronApplication, Page } from '@playwright/test';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';
import { editorBlocks, newPage, readDb, saved, slash } from './helpers.ts';
import { closeApp, freshDataDir, launch, SHOTS_DIR, test } from './launch.ts';

mkdirSync(SHOTS_DIR, { recursive: true });
const shot = (name: string): string => join(SHOTS_DIR, name);

// ---------- small test files ----------

function crc32(buf: Buffer): number {
  let c = ~0;
  for (const b of buf) {
    c ^= b;
    for (let k = 0; k < 8; k += 1) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return ~c >>> 0;
}

/** A solid-colour PNG, w x h. Different colours give different bytes (the store de-duplicates). */
function png(w: number, h: number, rgb: [number, number, number]): Buffer {
  const chunk = (type: string, data: Buffer): Buffer => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(td));
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y += 1) for (let x = 0; x < w; x += 1) raw.set(rgb, y * (w * 3 + 1) + 1 + x * 3);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

/** Half a second of a 440 Hz tone as a WAV file. */
function wav(): Buffer {
  const rate = 8000;
  const n = rate / 2;
  const data = Buffer.alloc(n * 2);
  for (let i = 0; i < n; i += 1) data.writeInt16LE(Math.round(Math.sin((2 * Math.PI * 440 * i) / rate) * 8000), i * 2);
  const h = Buffer.alloc(44);
  h.write('RIFF', 0);
  h.writeUInt32LE(36 + data.length, 4);
  h.write('WAVEfmt ', 8);
  h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20);
  h.writeUInt16LE(1, 22);
  h.writeUInt32LE(rate, 24);
  h.writeUInt32LE(rate * 2, 28);
  h.writeUInt16LE(2, 32);
  h.writeUInt16LE(16, 34);
  h.write('data', 36);
  h.writeUInt32LE(data.length, 40);
  return Buffer.concat([h, data]);
}

const PDF = Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[]/Count 0>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n');

// ---------- the main process, stubbed for the test ----------

interface Stubs {
  opened: string[];
  external: string[];
}

async function stubShell(app: ElectronApplication, saveTo: string): Promise<void> {
  await app.evaluate(({ dialog, shell }, target) => {
    const g = globalThis as unknown as { __m4: { pick: string; opened: string[]; external: string[] } };
    g.__m4 = { pick: '', opened: [], external: [] };
    dialog.showOpenDialog = (async () => ({ canceled: g.__m4.pick === '', filePaths: g.__m4.pick === '' ? [] : [g.__m4.pick] })) as never;
    dialog.showSaveDialog = (async () => ({ canceled: false, filePath: target })) as never;
    shell.openPath = (async (p: string) => {
      g.__m4.opened.push(p);
      return '';
    }) as never;
    shell.openExternal = (async (u: string) => {
      g.__m4.external.push(u);
    }) as never;
  }, saveTo);
}

async function setPick(app: ElectronApplication, path: string): Promise<void> {
  await app.evaluate((_e, p) => {
    (globalThis as unknown as { __m4: { pick: string } }).__m4.pick = p;
  }, path);
}

async function stubs(app: ElectronApplication): Promise<Stubs> {
  return app.evaluate(() => {
    const g = (globalThis as unknown as { __m4: Stubs }).__m4;
    return { opened: [...g.opened], external: [...g.external] };
  });
}

/** Drops a file on the page body at the last block, the way a file dragged from Explorer arrives. */
async function dropFile(page: Page, name: string, type: string, bytes: Buffer | number[]): Promise<void> {
  await page.evaluate(
    ({ name, type, data }) => {
      const dt = new DataTransfer();
      dt.items.add(new File([new Uint8Array(data)], name, { type }));
      const blocks = document.querySelectorAll('.bn-editor .bn-block-outer');
      const last = blocks[blocks.length - 1] as HTMLElement;
      const r = last.getBoundingClientRect();
      const target = document.querySelector('.bn-editor') as HTMLElement;
      target.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, clientX: r.left + 20, clientY: r.bottom - 2, bubbles: true, cancelable: true }));
    },
    { name, type, data: Array.from(bytes) },
  );
}

/** Pastes a file where the caret is (a copied file or a screenshot on the clipboard). */
async function pasteFile(page: Page, name: string, type: string, bytes: Buffer): Promise<void> {
  await page.evaluate(
    ({ name, type, data }) => {
      const dt = new DataTransfer();
      dt.items.add(new File([new Uint8Array(data)], name, { type }));
      const target = document.activeElement as HTMLElement;
      target.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
    },
    { name, type, data: Array.from(bytes) },
  );
}

async function newLine(page: Page): Promise<void> {
  await editorBlocks(page, 'paragraph').last().locator('.bn-inline-content').click();
  await page.keyboard.press('End');
}

test('picture, file, PDF and sound blocks: slash menu, paste and drop, tools, restart', async () => {
  const dataDir = freshDataDir();
  const work = join(dataDir, '..', `${dataDir.split(/[\\/]/).pop()}-files`);
  mkdirSync(work, { recursive: true });
  const redPath = join(work, 'red square.png');
  writeFileSync(redPath, png(120, 80, [220, 30, 30]));
  const saveTo = join(work, 'downloaded.png');

  let run = await launch(dataDir);
  let { page, app } = run;
  await stubShell(app, saveTo);
  const pageId = await newPage(page, 'Media page');
  await page.keyboard.type('First line');
  await page.keyboard.press('Enter');

  // --- picture from the slash menu, through the (stubbed) system chooser ---
  await slash(page, 'picture', 'Picture');
  await expect(page.getByTestId('image-empty')).toBeVisible();
  await setPick(app, redPath);
  await page.getByTestId('media-choose').click();
  const image = page.getByTestId('image-block');
  await expect(image).toBeVisible();
  await expect.poll(() => image.getByTestId('image-element').evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(120);
  expect(await image.getByTestId('image-element').getAttribute('src')).toMatch(/^notesfile:\/\/file\//);

  // caption, alignment, description (alt text)
  await image.getByTestId('media-caption').fill('A red square');
  await image.getByTestId('media-caption').press('Enter');
  await image.getByTestId('image-element').hover({ force: true, position: { x: 4, y: 4 } });
  await image.getByTestId('media-align-center').click();
  await image.getByTestId('media-alt').click();
  await page.getByTestId('media-alt-input').fill('Red test square');
  await page.getByTestId('media-alt-input').press('Enter');
  await expect(image.getByTestId('image-element')).toHaveAttribute('alt', 'Red test square');

  // resize by dragging the handle on the right edge
  await image.getByTestId('image-element').hover({ force: true, position: { x: 4, y: 4 } });
  await image.getByTestId('media-resize').hover(); // waits until it no longer moves
  const handle = await image.getByTestId('media-resize').boundingBox();
  expect(handle).not.toBeNull();
  await page.mouse.move(handle!.x + handle!.width / 2, handle!.y + handle!.height / 2);
  await page.mouse.down();
  await page.mouse.move(handle!.x - 300, handle!.y + handle!.height / 2, { steps: 6 });
  await page.mouse.up();
  await expect(image.getByTestId('media-resize')).toHaveAttribute('aria-valuenow', '64'); // the smallest width

  // full screen, closed with Escape
  await image.getByTestId('image-element').hover({ force: true, position: { x: 4, y: 4 } });
  await image.getByTestId('media-full').click();
  await expect(page.getByTestId('media-fullscreen')).toBeVisible();
  await page.screenshot({ path: shot('S04-image-fullscreen.png') });
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('media-fullscreen')).toHaveCount(0);

  // download: the (stubbed) save-as dialog gets a copy of the stored bytes
  await image.getByTestId('image-element').hover({ force: true, position: { x: 4, y: 4 } });
  await image.getByTestId('media-download').click();
  await expect.poll(() => { try { return readFileSync(saveTo).equals(readFileSync(redPath)); } catch { return false; } }).toBe(true);

  // --- a pasted picture (a screenshot on the clipboard) ---
  await newLine(page);
  await page.keyboard.press('Enter');
  await pasteFile(page, 'image.png', 'image/png', png(40, 40, [30, 30, 220]));
  await expect(page.getByTestId('image-block')).toHaveCount(2);

  // --- dropped files: a text file, a PDF, a sound file, a script ---
  await dropFile(page, 'hello.txt', 'text/plain', Buffer.from('hello world'));
  await expect(page.getByTestId('file-block')).toHaveCount(1);
  await expect(page.getByTestId('file-block').getByTestId('file-name')).toHaveText('hello.txt');
  await expect(page.getByTestId('file-block').getByTestId('file-size')).toHaveText('11 bytes');

  await dropFile(page, 'paper.pdf', 'application/pdf', PDF);
  await expect(page.getByTestId('pdf-block')).toHaveCount(1);
  await dropFile(page, 'tone.wav', 'audio/wav', wav());
  await expect(page.getByTestId('audio-block')).toHaveCount(1);
  await dropFile(page, 'run me.bat', '', Buffer.from('@echo off\r\necho hi\r\n'));
  await expect(page.getByTestId('file-block')).toHaveCount(2);

  // the sound plays from notesfile:// (range requests): its length is known
  await expect.poll(() => page.getByTestId('audio-element').evaluate((a: HTMLAudioElement) => (Number.isFinite(a.duration) ? Math.round(a.duration * 10) / 10 : 0)), { timeout: 15_000 }).toBe(0.5);
  const played = await page.getByTestId('audio-element').evaluate(async (a: HTMLAudioElement) => {
    a.muted = true;
    try {
      await a.play();
      // opening the sound device can take a moment
      for (let i = 0; i < 50 && a.currentTime === 0; i += 1) await new Promise((r) => setTimeout(r, 100));
      const t = a.currentTime;
      a.pause();
      return t;
    } catch (e) {
      return String(e);
    }
  });
  expect(played).toBeGreaterThan(0);

  // bytes that only claim to be a video: the video block says so (real clips: e2e/fixes.spec.ts)
  await dropFile(page, 'clip.mp4', 'video/mp4', Buffer.from('not really a video, only bytes'));
  await expect(page.getByTestId('media-broken')).toContainText('clip.mp4 cannot be played here.');

  // open with the system's app: by stored id only; a script is refused
  await page.getByTestId('file-block').first().getByTestId('file-open').click();
  await page.getByTestId('pdf-block').getByTestId('file-open').click();
  await page.getByTestId('file-block').nth(1).getByTestId('file-open').click();
  await expect(page.getByTestId('file-block').nth(1).getByRole('alert')).toContainText('could run a program');
  await expect.poll(async () => (await stubs(app)).opened.length).toBe(2);
  const opened = (await stubs(app)).opened;
  expect(opened[0]).toMatch(/\.txt$/);
  expect(opened[1]).toMatch(/\.pdf$/);
  for (const p of opened) expect(p.startsWith(dataDir)).toBe(true);

  await saved(page);
  await page.screenshot({ path: shot('S04-media.png'), fullPage: true });

  // the notesfile:// address refuses what is not a picture, sound or video, and sends nosniff
  const fileRows = readDb<{ id: string; mime: string; original_name: string }>(dataDir, 'select id, mime, original_name from files');
  const pdfRow = fileRows.find((f) => f.original_name === 'paper.pdf')!;
  const wavRow = fileRows.find((f) => f.original_name === 'tone.wav')!;
  // (the window itself may not fetch at all: connect-src 'none'; so the address is asked from the main process)
  const blocked = await page.evaluate(async (id) => fetch(`notesfile://file/${id}`).then(() => 'fetched', () => 'blocked'), wavRow.id);
  expect(blocked).toBe('blocked');
  const answers = await app.evaluate(async ({ net }, { pdf, wav }) => {
    const a = await net.fetch(`notesfile://file/${pdf}`);
    const b = await net.fetch(`notesfile://file/${wav}`, { headers: { range: 'bytes=0-43' } });
    return { pdf: a.status, wav: b.status, range: b.headers.get('content-range'), sniff: b.headers.get('x-content-type-options'), length: (await b.arrayBuffer()).byteLength };
  }, { pdf: pdfRow.id, wav: wavRow.id });
  expect(answers).toEqual({ pdf: 403, wav: 206, range: `bytes 0-43/${wav().length}`, sniff: 'nosniff', length: 44 });
  expect(fileRows.find((f) => f.original_name === 'run me.bat')!.mime).toBe('application/octet-stream');

  await closeApp(run);
  // the one refusal expected: the window's own fetch above, blocked by connect-src
  expect(run.problems.filter((p) => !/connect-src|Content Security Policy/.test(p))).toEqual([]);
  expect(run.outside).toEqual([]);

  // --- on disk: each block keeps its file id, tied through block_files ---
  const rows = readDb<{ id: string; type: string; props: string }>(dataDir, 'select id, type, props from blocks where page_id = ?', pageId);
  const byType = (type: string) => rows.filter((r) => r.type === type).map((r) => JSON.parse(r.props) as Record<string, unknown>);
  expect(byType('image')).toHaveLength(2);
  expect(byType('file')).toHaveLength(2);
  expect(byType('pdf')).toHaveLength(1);
  expect(byType('audio')).toHaveLength(1);
  expect(byType('video')).toHaveLength(1);
  const red = byType('image').find((p) => p.name === 'red square.png')!;
  expect(red.caption).toBe('A red square');
  expect(red.align).toBe('center');
  expect(red.alt).toBe('Red test square');
  expect(red.width as number).toBeGreaterThan(0);
  expect(red.width as number).toBeLessThan(120);
  const tied = readDb<{ n: number }>(dataDir, 'select count(*) as n from block_files bf join blocks b on b.id = bf.block_id where b.page_id = ?', pageId)[0]!.n;
  expect(tied).toBe(7); // 2 pictures, 2 files, 1 video, 1 PDF, 1 sound

  // --- restart: everything comes back ---
  run = await launch(dataDir);
  page = run.page;
  await expect(page.getByTestId('page-title')).toHaveValue('Media page');
  await expect(page.getByTestId('image-block')).toHaveCount(2);
  const back = page.getByTestId('image-block').filter({ has: page.locator('img[alt="Red test square"]') });
  await expect.poll(() => back.getByTestId('image-element').evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(120);
  await expect(back.getByTestId('media-caption')).toHaveValue('A red square');
  await expect(page.getByTestId('file-block').first().getByTestId('file-name')).toHaveText('hello.txt');
  await expect(page.getByTestId('pdf-block')).toContainText('paper.pdf');
  await expect.poll(() => page.getByTestId('audio-element').evaluate((a: HTMLAudioElement) => a.readyState), { timeout: 15_000 }).toBeGreaterThanOrEqual(1);
  await page.screenshot({ path: shot('S04-media-reopened.png'), fullPage: true });
  await page.waitForTimeout(600);
  await closeApp(run);
  expect(run.problems).toEqual([]);
  expect(run.outside).toEqual([]);
});

test('web bookmark (local test server and offline) and link to page, then restart', async () => {
  let hits = 0;
  const pic = png(30, 20, [10, 160, 90]);
  const server = createServer((req, res) => {
    hits += 1;
    if (req.url === '/pic.png') {
      res.writeHead(200, { 'content-type': 'image/png' });
      res.end(pic);
      return;
    }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end('<html><head><title>Fallback</title><meta property="og:title" content="Local test page"><meta name="description" content="Served by the test itself"><meta property="og:image" content="/pic.png"></head><body>hi</body></html>');
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as AddressInfo).port;
  // a port nothing listens on: the "offline" answer
  const closed = createServer();
  await new Promise<void>((r) => closed.listen(0, '127.0.0.1', r));
  const deadPort = (closed.address() as AddressInfo).port;
  await new Promise<void>((r) => closed.close(() => r()));

  const dataDir = freshDataDir();
  let run = await launch(dataDir);
  let { page, app } = run;
  await stubShell(app, join(dataDir, 'unused.bin'));
  const targetId = await newPage(page, 'Target page');
  await page.keyboard.type('Linked to');
  const pageId = await newPage(page, 'Links page');
  await page.keyboard.type('Start');
  await page.keyboard.press('Enter');

  // bookmark: typed address, preview read by the main process
  await slash(page, 'web bookmark', 'Web bookmark');
  await expect(page.getByTestId('bookmark-input')).toBeFocused();
  await page.keyboard.type(`http://127.0.0.1:${port}/article`);
  await page.keyboard.press('Enter');
  const mark = page.getByTestId('bookmark-block').first();
  await expect(mark.getByTestId('bookmark-title')).toHaveText('Local test page');
  await expect(mark.getByTestId('bookmark-description')).toHaveText('Served by the test itself');
  await expect(mark.getByTestId('bookmark-image')).toHaveAttribute('src', /^notesfile:\/\/file\//);
  await expect.poll(() => mark.getByTestId('bookmark-image').evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(30);
  expect(hits).toBe(2); // the page and its picture, both fetched by the main process
  await mark.getByTestId('bookmark-open').click();
  await expect.poll(async () => (await stubs(app)).external).toEqual([`http://127.0.0.1:${port}/article`]);

  // a page that cannot be reached: the block keeps the link and says so
  await newLine(page);
  await page.keyboard.press('Enter');
  await slash(page, 'web bookmark', 'Web bookmark');
  await page.keyboard.type(`http://127.0.0.1:${deadPort}/gone`);
  await page.keyboard.press('Enter');
  const off = page.getByTestId('bookmark-block').nth(1);
  await expect(off).toHaveAttribute('data-state', 'offline');
  await expect(off.getByTestId('bookmark-title')).toHaveText(`127.0.0.1:${deadPort}`);
  // only web addresses are accepted
  await newLine(page);
  await page.keyboard.press('Enter');
  await slash(page, 'web bookmark', 'Web bookmark');
  await page.keyboard.type('file:///C:/Windows/win.ini');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('bookmark-empty').getByRole('alert')).toBeVisible();
  const refused = await page.evaluate(() => window.notes.invoke('app.openExternal', { url: 'file:///C:/Windows/win.ini' }));
  expect(refused.ok).toBe(false);

  // link to page
  await newLine(page);
  await page.keyboard.press('Enter');
  await slash(page, 'link to page', 'Link to page');
  await page.getByTestId('link-to-page-search').fill('Target');
  await page.getByTestId('link-to-page-option').filter({ hasText: 'Target page' }).click();
  await expect(page.getByTestId('link-to-page-block')).toContainText('Target page');
  await saved(page);
  await page.screenshot({ path: shot('S04-bookmark-link.png'), fullPage: true });
  await closeApp(run);
  expect(run.problems).toEqual([]);
  expect(run.outside).toEqual([]);

  const link = readDb<{ ref_page_id: string }>(dataDir, "select ref_page_id from blocks where page_id = ? and type = 'link_to_page'", pageId);
  expect(link).toEqual([{ ref_page_id: targetId }]);
  expect(readDb<{ kind: string }>(dataDir, 'select kind from page_links where source_page_id = ? and target_page_id = ?', pageId, targetId)).toEqual([{ kind: 'link_to_page' }]);
  const marks = readDb<{ props: string }>(dataDir, "select props from blocks where page_id = ? and type = 'bookmark' order by position", pageId).map((r) => JSON.parse(r.props) as Record<string, unknown>);
  expect(marks.filter((m) => m.url !== '')).toHaveLength(2);
  expect(marks[0]!.title).toBe('Local test page');
  expect(marks[1]!.offline).toBe(true);
  expect(readDb<{ n: number }>(dataDir, "select count(*) as n from block_files bf join blocks b on b.id = bf.block_id where b.type = 'bookmark'")[0]!.n).toBe(1);

  // --- restart with the server gone: the stored preview still shows, the link opens its page ---
  await new Promise<void>((r) => server.close(() => r()));
  run = await launch(dataDir);
  page = run.page;
  await expect(page.getByTestId('page-title')).toHaveValue('Links page');
  await expect(page.getByTestId('bookmark-block').first().getByTestId('bookmark-title')).toHaveText('Local test page');
  await expect.poll(() => page.getByTestId('bookmark-image').evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(30);
  await page.getByTestId('link-to-page-block').click();
  await expect(page.getByTestId('page-view')).toHaveAttribute('data-page-id', targetId);
  await expect(editorBlocks(page, 'paragraph').first()).toContainText('Linked to');
  await page.waitForTimeout(600);
  await closeApp(run);
  expect(run.problems).toEqual([]);
  expect(run.outside).toEqual([]);
});
