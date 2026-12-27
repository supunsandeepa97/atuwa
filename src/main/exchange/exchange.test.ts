// Export to disk and import from disk: what lands where, and what must never happen.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { crc32, deflateRawSync } from 'node:zlib';
import type { Ctx } from '../../data/context.ts';
import { openDatabase } from '../../data/db.ts';
import { filePath, importFile } from '../../data/files.ts';
import { listBlocks, saveBlocks } from '../../data/blocks.ts';
import { uuidv7 } from '../../data/ids.ts';
import { createPage, updatePage } from '../../data/pages.ts';
import { decodeText, openSource } from './readSource.ts';
import { runImport } from './runImport.ts';
import { writeExport } from './writeExport.ts';
import type { JobHooks } from './writeExport.ts';

const HOOKS: JobHooks = { progress: () => undefined, check: () => undefined };
const NAMES = { title: 'Name', tags: 'Tags', view: 'Table' };
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const noPdf = async (): Promise<void> => assert.fail('no PDF was asked for');

/** A temporary folder, a notes folder in it, and the notes. */
function place(t: { after: (fn: () => void) => void }): { dir: string; ctx: Ctx } {
  const dir = mkdtempSync(join(tmpdir(), 'atuwa-exchange-'));
  const dataDir = join(dir, 'data');
  mkdirSync(dataDir);
  const db = openDatabase(join(dataDir, 'notes.db'));
  t.after(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return { dir, ctx: { db, now: () => new Date(), dataDir } };
}

function put(root: string, files: Record<string, string | Buffer>): string {
  for (const [p, data] of Object.entries(files)) {
    mkdirSync(dirname(join(root, p)), { recursive: true });
    writeFileSync(join(root, p), data);
  }
  return root;
}

function all(root: string): string[] {
  return readdirSync(root, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => join(e.parentPath, e.name).slice(root.length + 1).replaceAll('\\', '/')).sort();
}

/** A zip with these files, written by hand so that bad names can be put in too. */
function zip(files: Record<string, string | Buffer>, opts: { lie?: boolean; unmarked?: boolean; latin?: boolean } = {}): Buffer {
  const parts: Buffer[] = [];
  const list: Buffer[] = [];
  let at = 0;
  for (const [name, data] of Object.entries(files)) {
    const raw = Buffer.from(data as string);
    const packed = deflateRawSync(raw);
    const n = Buffer.from(name, opts.latin ? 'latin1' : 'utf8');
    const h = Buffer.alloc(30);
    h.writeUInt32LE(0x04034b50, 0);
    h.writeUInt16LE(20, 4);
    h.writeUInt16LE(opts.unmarked || opts.latin ? 0 : 0x800, 6);
    h.writeUInt16LE(8, 8);
    h.writeUInt32LE(crc32(raw), 14);
    h.writeUInt32LE(packed.length, 18);
    h.writeUInt32LE(opts.lie ? 5 : raw.length, 22);
    h.writeUInt16LE(n.length, 26);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0);
    c.writeUInt16LE(20, 4);
    h.copy(c, 6, 4, 30);
    c.writeUInt32LE(at, 42);
    parts.push(h, n, packed);
    list.push(c, n);
    at += 30 + n.length + packed.length;
  }
  const dir = Buffer.concat(list);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(list.length / 2, 8);
  end.writeUInt16LE(list.length / 2, 10);
  end.writeUInt32LE(dir.length, 12);
  end.writeUInt32LE(at, 16);
  return Buffer.concat([...parts, dir, end]);
}

const run = (ctx: Ctx, path: string, hooks = HOOKS): ReturnType<typeof runImport> => runImport(ctx, { path, names: NAMES, onStored: () => undefined, beforeWrite: () => undefined }, hooks);
const count = (ctx: Ctx, table: string): number => ctx.db.prepare(`select count(*) as n from ${table}`).get<{ n: number }>()!.n;

function withPicture(ctx: Ctx): { pageId: string; fileId: string } {
  const { page } = createPage(ctx, { parentId: null, title: 'Trip: day 1' });
  createPage(ctx, { parentId: page.id, title: 'Inside' });
  const file = importFile(ctx, { bytes: PNG, name: 'my photo (1).png', mime: 'image/png' });
  updatePage(ctx, { pageId: page.id, coverFileId: file.id });
  const revision = ctx.db.prepare('select revision from pages where id = ?').get<{ revision: number }>(page.id)!.revision;
  saveBlocks(ctx, { pageId: page.id, baseRevision: revision, upserts: [{ id: uuidv7(), parentBlockId: null, position: 'a8', type: 'image', props: { fileId: file.id, name: 'my photo (1).png', caption: 'The sea' }, content: [] }], deletes: [] });
  return { pageId: page.id, fileId: file.id };
}

test('export: one page is one file, twice gives two, and nothing is overwritten', async (t) => {
  const { dir, ctx } = place(t);
  const { page } = createPage(ctx, { parentId: null, title: 'Note' });
  const out = join(dir, 'out');
  put(out, { 'Note.md': 'mine' });
  const job = { pageId: page.id, withSubPages: true, format: 'markdown' as const, folder: out, allName: 'All' };
  await writeExport(ctx, job, HOOKS, noPdf);
  await writeExport(ctx, job, HOOKS, noPdf);
  await writeExport(ctx, { ...job, format: 'html' }, HOOKS, noPdf);
  assert.deepEqual(all(out), ['Note 2.md', 'Note 3.md', 'Note.html', 'Note.md']);
  assert.equal(readFileSync(join(out, 'Note.md'), 'utf8'), 'mine');
});

test('export and import: pages, pictures and captions survive the disk', async (t) => {
  const { dir, ctx } = place(t);
  const { pageId } = withPicture(ctx);
  const out = join(dir, 'out');
  mkdirSync(out);
  const done = await writeExport(ctx, { pageId, withSubPages: true, format: 'markdown', folder: out, allName: 'All' }, HOOKS, noPdf);
  assert.deepEqual(all(done.path), ['Trip day 1.md', 'Trip day 1/Inside.md', 'files/my photo (1).png']);
  const html = await writeExport(ctx, { pageId: null, withSubPages: true, format: 'html', folder: out, allName: 'All' }, HOOKS, noPdf);
  assert.match(readFileSync(join(html.path, 'Trip day 1.html'), 'utf8'), /<img src="files\/my%20photo%20%281%29\.png"/);

  const two = place(t);
  const { report } = await run(two.ctx, done.path);
  assert.deepEqual({ ...report, pageId: '' }, { pageId: '', title: 'Trip: day 1', pages: 2, databases: 0, rows: 0, files: 1, unused: 0, skipped: [] });
  const image = listBlocks(two.ctx, report.pageId).find((b) => b.type === 'image')!;
  assert.equal(image.props.caption, 'The sea');
  assert.deepEqual(readFileSync(filePath(two.ctx, String(image.props.fileId))), PNG);
});

test('export: a stored file that is gone is named, and the rest is written', async (t) => {
  const { dir, ctx } = place(t);
  const { pageId, fileId } = withPicture(ctx);
  rmSync(filePath(ctx, fileId));
  const done = await writeExport(ctx, { pageId, withSubPages: true, format: 'markdown', folder: dir, allName: 'All' }, HOOKS, noPdf);
  assert.deepEqual(done.missing, ['my photo (1).png']);
  assert.match(readFileSync(join(done.path, 'Trip day 1.md'), 'utf8'), /The sea/);
});

test('export: the PDF source holds every page, and its temporary files go away', async (t) => {
  const { dir, ctx } = place(t);
  const { pageId } = withPicture(ctx);
  let temp = '';
  const done = await writeExport(ctx, { pageId, withSubPages: true, format: 'pdf', folder: dir, allName: 'All' }, HOOKS, async (html, pdf) => {
    temp = dirname(html);
    const text = readFileSync(html, 'utf8');
    assert.equal(text.match(/<article/g)?.length, 2);
    assert.match(text, /<img src="file:\/\//);
    assert.match(text, /<a href="#p-/);
    writeFileSync(pdf, '%PDF-');
  });
  assert.equal(done.path, join(dir, 'Trip day 1.pdf'));
  assert.ok(temp !== '' && !existsSync(temp));
  await assert.rejects(writeExport(ctx, { pageId, withSubPages: true, format: 'pdf', folder: dir, allName: 'All' }, HOOKS, async (html) => {
    temp = dirname(html);
    throw new Error('printer on fire');
  }), /printer on fire/);
  assert.ok(!existsSync(temp));
});

test('export: very deep pages stay openable', async (t) => {
  const { dir, ctx } = place(t);
  let parent: string | null = null;
  let top = '';
  for (let i = 0; i < 40; i += 1) {
    parent = createPage(ctx, { parentId: parent, title: `Level ${i} ${'x'.repeat(50)}` }).page.id;
    if (i === 0) top = parent;
  }
  const done = await writeExport(ctx, { pageId: top, withSubPages: true, format: 'markdown', folder: dir, allName: 'All' }, HOOKS, noPdf);
  const made = all(done.path);
  assert.equal(made.length, 40);
  assert.ok(Math.max(...made.map((p) => p.length)) < 230);
});

test('import: a zip, a zip in a zip, and a single file', async (t) => {
  const { dir, ctx } = place(t);
  const inner = zip({ 'Export/Day.md': '# Day\n\n![a](a.png)', 'Export/a.png': PNG });
  writeFileSync(join(dir, 'one.zip'), inner);
  writeFileSync(join(dir, 'two.zip'), zip({ 'ExportBlock-Part-1.zip': inner, 'ExportBlock-Part-2.zip': zip({ 'Export/Night.md': 'dark' }) }));
  writeFileSync(join(dir, 'Solo.md'), Buffer.from('caf\xe9', 'latin1'));
  assert.deepEqual([(await run(ctx, join(dir, 'one.zip'))).report].map((r) => [r.title, r.pages, r.files]), [['Day', 1, 1]]);
  assert.deepEqual([(await run(ctx, join(dir, 'two.zip'))).report].map((r) => [r.title, r.pages, r.files]), [['two', 3, 1]]);
  const { report } = await run(ctx, join(dir, 'Solo.md'));
  assert.deepEqual(listBlocks(ctx, report.pageId)[0]!.content, [{ type: 'text', text: 'café' }]);
  assert.equal(statSync(dir).isDirectory(), true);
  assert.deepEqual(readdirSync(dir).sort(), ['Solo.md', 'data', 'one.zip', 'two.zip'], 'nothing is unpacked');
});

test('import: names in a zip that does not say they are UTF-8 are read right', async (t) => {
  const { dir, ctx } = place(t);
  writeFileSync(join(dir, 'mac.zip'), zip({ 'Café සටහන.md': 'x' }, { unmarked: true }));
  // the oldest zips: letters of DOS, where 0x82 is é
  writeFileSync(join(dir, 'dos.zip'), zip({ 'Caf\x82.md': 'x' }, { latin: true }));
  assert.equal((await run(ctx, join(dir, 'mac.zip'))).report.title, 'Café සටහන');
  assert.equal((await run(ctx, join(dir, 'dos.zip'))).report.title, 'Café');
});

test('import: a bad zip is refused in plain words and changes nothing', async (t) => {
  const { dir, ctx } = place(t);
  const bad: Record<string, Buffer> = {
    'cut.zip': zip({ 'a.md': 'x'.repeat(5000) }).subarray(0, 40),
    'not.zip': Buffer.from('hello'),
    'empty.zip': Buffer.alloc(0),
    'up.zip': zip({ '../../evil.md': 'x' }),
    'root.zip': zip({ '/evil.md': 'x' }),
    'lie.zip': zip({ 'a.md': 'x'.repeat(5000) }, { lie: true }),
  };
  for (const [name, bytes] of Object.entries(bad)) {
    writeFileSync(join(dir, name), bytes);
    await assert.rejects(run(ctx, join(dir, name)), { name: 'DataError', message: /zip file cannot be read/ }, name);
  }
  writeFileSync(join(dir, 'web.zip'), zip({ 'a.html': 'x' }));
  await assert.rejects(run(ctx, join(dir, 'web.zip')), { message: /Markdown & CSV/ });
  await assert.rejects(run(ctx, join(dir, 'gone.zip')));
  assert.equal(count(ctx, 'pages'), 0);
});

test('import: stopping leaves the notes as they were', async (t) => {
  const { dir, ctx } = place(t);
  put(join(dir, 'in'), { 'a.md': '![x](x.png)', 'b.md': 'b', 'x.png': PNG });
  let n = 0;
  await assert.rejects(run(ctx, join(dir, 'in'), { progress: () => undefined, check: () => {
    if ((n += 1) === 4) throw new Error('stop');
  } }), /stop/);
  assert.equal(count(ctx, 'pages'), 0);
});

test('import: a file that only says it is a picture is kept as a file', async (t) => {
  const { dir, ctx } = place(t);
  put(join(dir, 'in'), { 'a.md': '![x](x.png)', 'x.png': 'MZ not a picture' });
  const { report } = await run(ctx, join(dir, 'in'));
  assert.equal(listBlocks(ctx, report.pageId)[0]!.type, 'file');
});

test('import: nothing is fetched from the web', async (t) => {
  const { dir, ctx } = place(t);
  let hits = 0;
  const server = createServer((_q, r) => {
    hits += 1;
    r.end();
  });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  t.after(() => server.close());
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/p.png`;
  put(join(dir, 'in'), { 'a.md': `![x](${url}) <img src="${url}"> [y](${url})\n\n<iframe src="${url}"></iframe>` });
  await run(ctx, join(dir, 'in'));
  await new Promise((ok) => setTimeout(ok, 100));
  assert.equal(hits, 0);
});

test('import: five hundred pages are made in good time', async (t) => {
  const { dir, ctx } = place(t);
  const files: Record<string, string> = {};
  for (let i = 0; i < 500; i += 1) files[`f${i % 20}/n${i}.md`] = `# n${i}\n\nSee [[n${(i * 7) % 500}]]\n\n${'- item **bold** text\n'.repeat(20)}`;
  put(join(dir, 'in'), files);
  const started = performance.now();
  const { report } = await run(ctx, join(dir, 'in'));
  const took = performance.now() - started;
  t.diagnostic(`${Math.round(took)} ms`);
  assert.equal(report.pages, 521);
  assert.ok(took < 30_000, `${took} ms`);
  const src = await openSource(join(dir, 'in'));
  assert.equal(src.sizes.size, 500);
});

test('text in other encodings is read', () => {
  assert.equal(decodeText(Buffer.from('\uFEFFසිංහල', 'utf16le')), 'සිංහල');
  assert.equal(decodeText(Buffer.from('සිංහල')), 'සිංහල');
});
