// The pure media helpers of the main process: stored types, what notesfile:// may serve, byte
// ranges, web address checks and reading a page's preview.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { extractPreview, isRiskyToOpen, kindOfMime, mimeForName, parseRange, readCapped, safeFileName, SERVABLE, storedMime, webUrl } from './media.ts';

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]);

test('the stored type comes from the ending, and a picture only when its bytes are one', () => {
  assert.equal(storedMime('a.PNG', PNG), 'image/png');
  assert.equal(storedMime('fake.png', new TextEncoder().encode('<html>')), 'application/octet-stream');
  assert.equal(storedMime('x.svg', new TextEncoder().encode('<svg/>')), 'application/octet-stream');
  assert.equal(mimeForName('page.html'), 'application/octet-stream');
  assert.equal(mimeForName('song.mp3'), 'audio/mpeg');
  assert.equal(kindOfMime('application/pdf'), 'pdf');
  assert.equal(kindOfMime('video/webm'), 'video');
  assert.equal(kindOfMime('audio/wav'), 'audio');
  assert.equal(kindOfMime('application/octet-stream'), 'file');
});

test('notesfile:// serves pictures, sound and video only: never HTML, SVG, scripts or PDFs', () => {
  for (const bad of ['text/html', 'image/svg+xml', 'application/javascript', 'application/pdf', 'application/octet-stream', 'text/plain']) assert.ok(!SERVABLE.has(bad), bad);
  for (const good of ['image/png', 'video/mp4', 'audio/wav']) assert.ok(SERVABLE.has(good), good);
});

test('byte ranges for the players', () => {
  assert.equal(parseRange(null, 100), null);
  assert.deepEqual(parseRange('bytes=0-', 100), { start: 0, end: 99 });
  assert.deepEqual(parseRange('bytes=10-19', 100), { start: 10, end: 19 });
  assert.deepEqual(parseRange('bytes=90-500', 100), { start: 90, end: 99 });
  assert.deepEqual(parseRange('bytes=-10', 100), { start: 90, end: 99 });
  assert.equal(parseRange('bytes=100-', 100), 'bad');
  assert.equal(parseRange('bytes=5-2', 100), 'bad');
  assert.equal(parseRange('items=0-1', 100), 'bad');
});

test('only http and https addresses are opened or fetched', () => {
  assert.ok(webUrl('https://example.org/x'));
  assert.ok(webUrl('http://127.0.0.1:8080/'));
  for (const bad of ['file:///C:/Windows/notepad.exe', 'javascript:alert(1)', 'notesfile://file/x', 'ms-settings:', 'not a url', 42]) assert.equal(webUrl(bad), null, String(bad));
});

test('files that would run a program are not opened; names never become paths', () => {
  for (const bad of ['setup.exe', 'run.BAT', 'x.ps1', 'link.lnk', 'page.html', 'a.js', 'tool.py', 'tool.pyw', 'app.appref-ms', 'x.settingcontent-ms', 'trick.exe.', 'trick.exe ', 'a.txt.EXE']) assert.ok(isRiskyToOpen(bad), bad);
  for (const ok of ['notes.txt', 'paper.pdf', 'sheet.xlsx', 'noending']) assert.ok(!isRiskyToOpen(ok), ok);
  assert.equal(safeFileName('..\\..\\Windows\\evil.txt'), 'evil.txt');
  assert.equal(safeFileName('a/b/c:d?.txt'), 'c_d_.txt');
  assert.equal(safeFileName('...'), 'file');
});

test('a page preview is read from its meta tags as text, picture address made absolute', () => {
  const html = `<html><head><title>Plain &amp; simple</title>
    <meta property="og:title" content="Open title">
    <meta name="description" content="About   this page">
    <meta property="og:image" content="/pic.png"><script>alert(1)</script></head></html>`;
  assert.deepEqual(extractPreview(html, 'http://localhost:9/a/b'), { title: 'Open title', description: 'About this page', imageUrl: 'http://localhost:9/pic.png' });
  assert.deepEqual(extractPreview('<title>Only &amp; title</title><meta property="og:image" content="javascript:x">', 'https://e.org/'), { title: 'Only & title', description: '', imageUrl: null });
});

test('a body larger than the cap is refused, or cut when asked', async () => {
  const body = (): ReadableStream<Uint8Array> => new ReadableStream({ start(c) { c.enqueue(new Uint8Array(6)); c.enqueue(new Uint8Array(6)); c.close(); } });
  assert.equal(await readCapped(body(), 10), null);
  assert.equal((await readCapped(body(), 10, true))!.length, 10);
  assert.equal((await readCapped(body(), 100))!.length, 12);
});
