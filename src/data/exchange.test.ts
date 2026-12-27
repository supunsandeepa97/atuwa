// Export and import, against each other and against folders written by hand.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { listBlocks, saveBlocks } from './blocks.ts';
import { readCsv, writeCsv } from './csv.ts';
import { createDatabase, createProperty, createRow, listProperties, loadRows } from './databases.ts';
import { openDatabase } from './db.ts';
import { fileTitle, pageTree, planExport, relativeHref } from './exportPlan.ts';
import type { ExportPlan, Links } from './exportPlan.ts';
import { blocksHtml, documentStart, webHref } from './htmlOut.ts';
import { guessType, planImport, writeImport } from './importTree.ts';
import type { FileKind } from './importTree.ts';
import { readMarkdown } from './markdownIn.ts';
import { pageMarkdown } from './markdownOut.ts';
import { keysBetween } from './order.ts';
import { createPage, getPage } from './pages.ts';
import { trashPage } from './trash.ts';
import { plainText } from './richtext.ts';
import { BLOCK_TYPES } from './types.ts';
import type { BlockContent, BlockType, InlineNode } from './types.ts';
import type { Ctx } from './context.ts';
import { uuidv7 } from './ids.ts';

const NAMES = { title: 'Name', tags: 'Tags', view: 'Table' };
const kindOf = (n: string): FileKind => (/\.png$/i.test(n) ? 'image' : /\.pdf$/i.test(n) ? 'pdf' : 'file');

function ctx(): Ctx {
  return { db: openDatabase(':memory:'), now: () => new Date(), dataDir: null };
}

interface B {
  type: BlockType;
  props?: Record<string, unknown>;
  content?: BlockContent;
  ref?: string;
  kids?: B[];
}

const t = (text: string, styles?: Record<string, boolean | string>): InlineNode => (styles ? { type: 'text', text, styles } : { type: 'text', text });

function fill(c: Ctx, pageId: string, blocks: B[]): void {
  const upserts: Parameters<typeof saveBlocks>[1]['upserts'] = [];
  const put = (list: B[], parentBlockId: string | null): void => {
    const keys = keysBetween(null, null, list.length);
    list.forEach((b, i) => {
      const id = uuidv7();
      upserts.push({ id, parentBlockId, position: `${keys[i]}`, type: b.type, props: b.props ?? {}, content: b.content ?? [], ...(b.ref ? { refPageId: b.ref } : {}) });
      if (b.kids) put(b.kids, id);
    });
  };
  put(blocks, null);
  saveBlocks(c, { pageId, baseRevision: getPage(c, pageId).revision, upserts, deletes: [] });
}

function links(c: Ctx, plan: ExportPlan, from: string): Links {
  return {
    title: (id) => getPage(c, id).title,
    page: (id) => (plan.byId.has(id) ? relativeHref(from, plan.byId.get(id)!.path) : null),
    file: () => null,
  };
}

/** Everything as Markdown files, by path. */
function exportAll(c: Ctx, pageId: string | null = null): Map<string, string> {
  const plan = planExport(c, { pageId, withSubPages: true, format: 'markdown' });
  const out = new Map<string, string>();
  for (const item of plan.items) {
    if (item.table) out.set(item.path, writeCsv([item.table.columns, ...item.table.rows.map((r) => r.cells)]));
    else out.set(item.path, pageMarkdown({ title: item.page.title, properties: item.properties }, pageTree(c, item.page.id), links(c, plan, item.path)));
  }
  return out;
}

function importAll(c: Ctx, files: Map<string, string>, name = 'Import'): ReturnType<typeof writeImport>['result'] & { unused: string[] } {
  const plan = planImport({ name, paths: [...files.keys()], texts: files, kindOf });
  return { ...writeImport(c, plan, { fileId: () => null, names: NAMES }).result, unused: plan.unused };
}

/** The page as nested plain values, without ids. */
function shape(c: Ctx, pageId: string): unknown[] {
  const seen = (n: InlineNode): unknown => (n.type === 'mention' ? { mention: getPage(c, n.pageId).title } : n.type === 'link' ? { link: n.href.replace(/page\/.*/, 'page'), content: n.content.map(seen) } : n.type === 'text' && n.styles === undefined ? n.text : n);
  const walk = (nodes: ReturnType<typeof pageTree>): unknown[] =>
    nodes.map(({ block: b, children }) => ({
      type: b.type,
      ...(Array.isArray(b.content) ? (b.content.length > 0 ? { content: b.content.map(seen) } : {}) : { rows: b.content.rows.map((r) => r.map((x) => x.map(seen))) }),
      ...(b.props.level !== undefined ? { level: b.props.level } : {}),
      ...(b.props.checked !== undefined ? { checked: b.props.checked } : {}),
      ...(b.props.emoji !== undefined ? { emoji: b.props.emoji } : {}),
      ...(b.props.language !== undefined ? { language: b.props.language } : {}),
      ...(b.refPageId ? { page: getPage(c, b.refPageId).title } : {}),
      ...(children.length > 0 ? { children: walk(children) } : {}),
    }));
  return walk(pageTree(c, pageId));
}

const childrenOf = (c: Ctx, id: string | null): { id: string; title: string; kind: string }[] => c.db.prepare('select id, title, kind from pages where parent_id is ? and data_source_id is null order by position').all(id);

test('csv: quotes, commas, line breaks and a byte order mark survive', () => {
  const rows = [['Name', 'a,b'], ['say "hi"', 'two\nlines'], [' space ', ''], ['සිංහල', 'தமிழ்']];
  const text = writeCsv(rows);
  assert.equal(text.charCodeAt(0), 0xfeff);
  assert.deepEqual(readCsv(text), rows);
  assert.deepEqual(readCsv('a,b\r\n1\r\n\r\n2,3,4'), [['a', 'b', ''], ['1', '', ''], ['2', '3', '4']]);
  assert.deepEqual(readCsv(''), []);
});

test('file names are safe on every system', () => {
  assert.equal(fileTitle('a/b:c*?'), 'a b c');
  assert.equal(fileTitle('CON'), '_CON');
  assert.equal(fileTitle('nul.txt'), '_nul.txt');
  assert.equal(fileTitle('..'), 'Untitled');
  assert.equal(fileTitle('  '), 'Untitled');
  assert.equal(fileTitle('end. . '), 'end');
  assert.equal(fileTitle('../../etc/passwd').replace('.. ', ''), 'etc passwd');
  assert.ok([...fileTitle('😀'.repeat(300))].length <= 60);
  assert.equal(relativeHref('A/B.md', 'A (1)/C d.md'), '../A%20%281%29/C%20d.md');
});

test('two pages with one name, or names that differ in capitals only, get their own files', () => {
  const c = ctx();
  for (const title of ['Plan', 'plan', 'PLAN', 'files']) createPage(c, { parentId: null, title });
  const paths = [...exportAll(c).keys()];
  assert.equal(new Set(paths.map((p) => p.toLowerCase())).size, 4);
  assert.ok(!paths.includes('files.md'), 'the folder for stored files keeps its name');
});

const EVERYTHING: B[] = [
  { type: 'heading', props: { level: 1 }, content: [t('Part one')] },
  { type: 'heading', props: { level: 3 }, content: [t('Small')] },
  { type: 'paragraph', content: [t('plain '), t('bold', { bold: true }), t(' and '), t('slanted', { italic: true }), t(' '), t('gone', { strike: true }), t(' '), t('under', { underline: true }), t(' '), t('co`de', { code: true }), t(' end')] },
  { type: 'paragraph', content: [t('both', { bold: true, italic: true }), t('next')] },
  { type: 'paragraph', content: [t('in'), t('side', { bold: true }), t('word and '), t('(x)', { bold: true }), t('y')] },
  { type: 'paragraph', content: [t('first line\nsecond line')] },
  { type: 'paragraph', content: [t('# not a heading')] },
  { type: 'paragraph', content: [t('1. not a list')] },
  { type: 'paragraph', content: [t('- not a list')] },
  { type: 'paragraph', content: [t('> not a quote')] },
  { type: 'paragraph', content: [t('---')] },
  { type: 'paragraph', content: [t('stars * and *more* and _this_ and snake_case_name and [x](y) and <b>tag</b> & &amp; and `tick` and $5 or $6 and a\\b')] },
  { type: 'paragraph', content: [t('see '), { type: 'link', href: 'https://example.com/a_(b)?q=1&r=2', content: [t('the page')] }, t('.')] },
  { type: 'paragraph', content: [t('so '), { type: 'equation', expression: 'a^2+b_1' }, t(' holds')] },
  { type: 'bulleted_list_item', content: [t('one')], kids: [{ type: 'bulleted_list_item', content: [t('deeper')], kids: [{ type: 'paragraph', content: [t('text in it')] }] }] },
  { type: 'bulleted_list_item', content: [t('two')] },
  { type: 'numbered_list_item', content: [t('first')], kids: [{ type: 'numbered_list_item', content: [t('inner')] }] },
  { type: 'numbered_list_item', content: [t('second')] },
  { type: 'to_do', props: { checked: true }, content: [t('done')], kids: [{ type: 'to_do', props: { checked: false }, content: [t('sub')] }] },
  { type: 'to_do', props: { checked: false }, content: [t('open')] },
  { type: 'toggle', content: [t('Click '), t('me', { bold: true })], kids: [{ type: 'paragraph', content: [t('hidden')] }, { type: 'code', props: { language: 'html' }, content: [t('<details>\n</details>')] }] },
  { type: 'quote', content: [t('said\nso')] },
  { type: 'callout', props: { emoji: '🔥' }, content: [t('hot')], kids: [{ type: 'bulleted_list_item', content: [t('item')] }] },
  { type: 'divider' },
  { type: 'code', props: { language: 'python' }, content: [t('if x:\n    print("```")\n\n# end')] },
  { type: 'equation', content: [{ type: 'equation', expression: '\\frac{1}{2}' }] },
  { type: 'table', props: { headerRows: 1 }, content: { type: 'table', rows: [[[t('A')], [t('B')]], [[t('x|y')], [t('l1\nl2')]], [[t('b', { bold: true })], []]] } },
  { type: 'paragraph', content: [t('සිංහල සහ தமிழ் 😀')] },
];

test('markdown: every kind of text comes back as it was', () => {
  const c = ctx();
  const { page } = createPage(c, { parentId: null, title: 'All *kinds*' });
  fill(c, page.id, EVERYTHING);
  const files = exportAll(c, page.id);
  const d = ctx();
  const back = importAll(d, files);
  assert.equal(back.title, 'All *kinds*');
  const a = shape(c, page.id);
  const b = shape(d, back.pageId);
  for (let i = 0; i < Math.max(a.length, b.length); i += 1) assert.deepEqual(b[i], a[i], `block ${i}\n${[...files.values()][0]}`);
});

test('markdown: a tree of pages with links and a table comes back', () => {
  const c = ctx();
  const root = createPage(c, { parentId: null, title: 'Home' }).page;
  const kid = createPage(c, { parentId: root.id, title: 'Kid: one?' }).page;
  const deep = createPage(c, { parentId: kid.id, title: 'Deep' }).page;
  const db = createDatabase(c, { parentId: root.id, inline: false, title: 'Tasks', names: NAMES }).bundle;
  const src = db.dataSources[0]!.id;
  const n = createProperty(c, { dataSourceId: src, type: 'number', name: 'Hours' }).property;
  const d1 = createProperty(c, { dataSourceId: src, type: 'date', name: 'Due' }).property;
  const ck = createProperty(c, { dataSourceId: src, type: 'checkbox', name: 'Paid' }).property;
  const r1 = createRow(c, { dataSourceId: src, title: 'Write, then rest', values: { [n.id]: 1.5, [d1.id]: { start: '2026-12-27' }, [ck.id]: true } }).row;
  createRow(c, { dataSourceId: src, title: 'Same', values: { [n.id]: 2, [d1.id]: { start: '2026-12-28' } } });
  createRow(c, { dataSourceId: src, title: 'Same', values: { [n.id]: 3, [d1.id]: { start: '2026-12-29' } } });
  fill(c, r1.id, [{ type: 'paragraph', content: [t('row text')] }]);
  fill(c, deep.id, [{ type: 'paragraph', content: [t('up to '), { type: 'mention', pageId: root.id }, t(' and '), { type: 'link', href: `notesapp://page/${kid.id}`, content: [t('that one')] }] }, { type: 'link_to_page', ref: r1.id }]);

  const d = ctx();
  const back = importAll(d, exportAll(c));
  assert.deepEqual({ title: back.title, pages: back.pages, databases: back.databases, rows: back.rows }, { title: 'Home', pages: 3, databases: 1, rows: 3 });
  const kids = childrenOf(d, back.pageId);
  assert.deepEqual(kids.map((k) => [k.title, k.kind]), [['Kid: one?', 'page'], ['Tasks', 'database']]);
  const deep2 = childrenOf(d, kids[0]!.id)[0]!;
  assert.deepEqual(shape(d, deep2.id), shape(c, deep.id));
  const src2 = d.db.prepare('select id from data_sources').get<{ id: string }>()!.id;
  const props = listProperties(d, src2);
  assert.deepEqual(props.map((p) => [p.name, p.type]), [['Name', 'title'], ['Tags', 'text'], ['Hours', 'number'], ['Due', 'date'], ['Paid', 'checkbox']]);
  const rows = loadRows(d, src2);
  assert.deepEqual(rows.map((r) => [r.title, r.values[props[2]!.id], (r.values[props[3]!.id] as { start: string }).start]), [['Write, then rest', 1.5, '2026-12-27'], ['Same', 2, '2026-12-28'], ['Same', 3, '2026-12-29']]);
  assert.deepEqual(shape(d, rows[0]!.id), [{ type: 'paragraph', content: ['row text'] }], 'the property lines are not repeated in the text');
});

test('trashed pages are not exported', () => {
  const c = ctx();
  const a = createPage(c, { parentId: null, title: 'Kept' }).page;
  const b = createPage(c, { parentId: null, title: 'Thrown' }).page;
  fill(c, a.id, [{ type: 'link_to_page', ref: b.id }]);
  trashPage(c, b.id);
  const files = exportAll(c);
  assert.deepEqual([...files.keys()], ['Kept.md']);
  assert.equal(files.get('Kept.md'), '# Kept\n\nThrown\n');
});

test('html: every block type is written, and nothing in a note can run', () => {
  const c = ctx();
  const { page } = createPage(c, { parentId: null, title: '<script>alert(1)</script>' });
  const other = createPage(c, { parentId: null, title: 'Other' }).page;
  const bad = '"><img src=x onerror=alert(1)>';
  const text = [t(bad), { type: 'link' as const, href: 'javascript:alert(1)', content: [t('link')] }];
  const nodes = BLOCK_TYPES.map((type) => ({
    block: { id: uuidv7(), pageId: page.id, parentBlockId: null, position: 'a0', type, props: { name: bad, caption: bad, title: bad, url: 'javascript:alert(1)', emoji: bad, textColor: bad, fileId: 'f', language: bad }, content: (type === 'table' ? { type: 'table', rows: [[text]] } : text) as BlockContent, refPageId: other.id },
    children: [],
  }));
  const html = blocksHtml(nodes as never, { title: () => bad, page: () => bad, file: () => ({ href: bad, name: bad }) }, { database: () => null });
  assert.ok(!/<img src=x|javascript:|<script/i.test(html), html);
  assert.match(documentStart('x</title><script>'), /<title>x&#60;/);
  assert.equal(webHref('file:///c:/x'), null);
  assert.equal(webHref('mailto:a@b.c'), 'mailto:a@b.c');
});

const ID = (n: number): string => String(n).padStart(32, 'a');

test('a Notion export: ids go, tables get their rows, links find their pages', () => {
  const c = ctx();
  const files = new Map([
    [`Work ${ID(1)}.md`, `# Work: plans\n\nHello [Sub page](Work%20${ID(1)}/Sub%20page%20${ID(2)}.md)\n\n[Sub page](Work%20${ID(1)}/Sub%20page%20${ID(2)}.md)\n\n[Tasks](Work%20${ID(1)}/Tasks%20${ID(3)}.csv)\n\n![photo.png](Work%20${ID(1)}/photo.png)\n\n<aside>\n💡 Remember **this**\n\n</aside>\n\n- a\n    - b\n        \n        inside b\n        \n- [x]  done\n\n![Far](https://example.com/far.png)\n`],
    [`Work ${ID(1)}/Sub page ${ID(2)}.md`, `# Sub page\n\n[back](../Work%20${ID(1)}.md) and [there](https://www.notion.so/Tasks-${ID(3)}?pvs=21)\n`],
    [`Work ${ID(1)}/Tasks ${ID(3)}.csv`, '\uFEFFName,Status,Done,When\nOne,Open,Yes,"December 27, 2026"\n'],
    [`Work ${ID(1)}/Tasks ${ID(3)}_all.csv`, '\uFEFFName,Status,Done,When\nOne,Open,Yes,"December 27, 2026"\nTwo,Open,No,"December 28, 2026 3:05 PM"\nThree,Shut,No,\nFour,Shut,No,\n'],
    [`Work ${ID(1)}/Tasks/One ${ID(4)}.md`, '# One\n\nStatus: Open\nDone: Yes\nWhen: December 27, 2026\n\nBody of one\n'],
    [`Work ${ID(1)}/photo.png`, ''],
    [`Work ${ID(1)}/lost.bin`, ''],
    ['__MACOSX/._x.md', 'x'],
  ]);
  const plan = planImport({ name: 'Export', paths: [...files.keys()], texts: files, kindOf });
  assert.deepEqual(plan.used, [`Work ${ID(1)}/photo.png`]);
  assert.deepEqual(plan.unused, [`Work ${ID(1)}/lost.bin`]);
  const { result } = writeImport(c, plan, { fileId: () => null, names: NAMES });
  assert.deepEqual({ ...result, pageId: '' }, { pageId: '', title: 'Work: plans', pages: 2, databases: 1, rows: 4 });
  const got = shape(c, result.pageId) as { type: string }[];
  assert.deepEqual(got.map((b) => b.type), ['paragraph', 'child_page', 'child_page', 'paragraph', 'callout', 'bulleted_list_item', 'to_do', 'paragraph']);
  assert.deepEqual(got[0], { type: 'paragraph', content: ['Hello ', { mention: 'Sub page' }] });
  assert.deepEqual(got[4], { type: 'callout', emoji: '💡', content: ['Remember ', { type: 'text', text: 'this', styles: { bold: true } }] });
  assert.deepEqual(got[5], { type: 'bulleted_list_item', content: ['a'], children: [{ type: 'bulleted_list_item', content: ['b'], children: [{ type: 'paragraph', content: ['inside b'] }] }] });
  assert.deepEqual(got[7], { type: 'paragraph', content: [{ link: 'https://example.com/far.png', content: ['Far'] }] }, 'a picture on the web stays a link');
  const sub = childrenOf(c, result.pageId).find((x) => x.title === 'Sub page')!;
  assert.deepEqual(shape(c, sub.id), [{ type: 'paragraph', content: [{ link: 'notesapp://page', content: ['back'] }, ' and ', { link: 'notesapp://page', content: ['there'] }] }]);
  const src = c.db.prepare('select id from data_sources').get<{ id: string }>()!.id;
  const props = listProperties(c, src);
  assert.deepEqual(props.map((p) => p.type), ['title', 'select', 'checkbox', 'date']);
  const rows = loadRows(c, src);
  assert.deepEqual(rows.map((r) => r.title), ['One', 'Two', 'Three', 'Four']);
  assert.equal((rows[1]!.values[props[3]!.id] as { start: string }).start, '2026-12-28T15:05');
  assert.deepEqual(shape(c, rows[0]!.id), [{ type: 'paragraph', content: ['Body of one'] }]);
});

test('a folder of notes: folders become pages, [[links]] and front matter are kept', () => {
  const c = ctx();
  const files = new Map([
    ['vault/Index.md', '---\ntags: [a]\n---\nGo to [[Ideas]] or [[Trips/Kandy|the trip]] or [[Nowhere]]\n\n> [!warning] Careful\n> hot\n'],
    ['vault/Ideas.md', '## First\ntext\nsame paragraph'],
    ['vault/Trips/Kandy.md', '# A different heading\n\nx'],
    ['vault/.obsidian/app.json', '{}'],
    ['vault/pics/a.png', ''],
  ]);
  const r = importAll(c, files, 'vault');
  assert.equal(r.title, 'vault');
  assert.deepEqual(r.unused, ['vault/pics/a.png']);
  const kids = childrenOf(c, r.pageId);
  assert.deepEqual(kids.map((k) => k.title), ['Ideas', 'Index', 'Trips']);
  assert.deepEqual(shape(c, kids[1]!.id), [
    { type: 'code', language: 'yaml', content: ['tags: [a]'] },
    { type: 'paragraph', content: ['Go to ', { mention: 'Ideas' }, ' or ', { link: 'notesapp://page', content: ['the trip'] }, ' or Nowhere'] },
    { type: 'callout', emoji: '⚠️', content: ['Careful'], children: [{ type: 'paragraph', content: ['hot'] }] },
  ]);
  const kandy = childrenOf(c, kids[2]!.id)[0]!;
  assert.equal(kandy.title, 'Kandy');
  assert.equal((shape(c, kandy.id)[0] as { type: string }).type, 'heading', 'a heading that is not the title stays');
});

test('import: links that point outside, or that could run something, become text', () => {
  const none = { link: () => null, wiki: () => null };
  const [b] = readMarkdown('[a](javascript:alert(1)) <a href="file:///etc/passwd">b</a> <img src=x onerror=alert(1)>', none);
  assert.equal(plainText(b!.content).trim(), 'a (javascript:alert(1)) b (file:///etc/passwd) x');
  assert.ok((b!.content as InlineNode[]).every((n) => n.type === 'text'));
  const files = new Map([['a.md', '[x](../../secret.txt) [y](/etc/passwd)']]);
  const plan = planImport({ name: 'n', paths: ['a.md'], texts: files, kindOf });
  assert.deepEqual(plan.used, []);
});

test('import: nothing is made when one page cannot be written', () => {
  const c = ctx();
  const plan = planImport({ name: 'n', paths: ['a.md', 'b.md'], texts: new Map([['a.md', 'x'], ['b.md', 'y']]), kindOf });
  plan.root.children[1]!.blocks.push({ type: 'nonsense' as never, props: {}, content: [], children: [] });
  assert.throws(() => writeImport(c, plan, { fileId: () => null, names: NAMES }));
  assert.equal(c.db.prepare('select count(*) as n from pages').get<{ n: number }>()!.n, 0);
});

test('column types: only what is certain', () => {
  assert.equal(guessType(['Yes', 'No', ''], 0), 'checkbox');
  assert.equal(guessType(['1', '2.50', '1,200'], 0), 'number');
  assert.equal(guessType(['007', '12'], 0), 'text', 'leading zeros are not a number');
  assert.equal(guessType(['+94 77 123 4567'], 0), 'text');
  assert.equal(guessType(['December 27, 2026 → December 28, 2026'], 0), 'date');
  assert.equal(guessType(['https://a.b/c'], 0), 'url');
  assert.equal(guessType(['a@b.co'], 0), 'email');
  assert.equal(guessType(['red', 'blue', 'red', 'blue'], 0), 'select');
  assert.equal(guessType(['red, blue', 'red', 'blue', 'red, blue'], 0), 'multi_select');
  assert.equal(guessType(['one thing', 'another thing'], 0), 'text');
  assert.equal(guessType(['', ''], 0), 'text');
});

test('import: a large file is read in good time, and odd input does not stop it', () => {
  const none = { link: () => null, wiki: () => null };
  const started = performance.now();
  readMarkdown('word **bold** [l](x) $a$ '.repeat(8000), none);
  readMarkdown('$'.repeat(20000), none);
  readMarkdown('[['.repeat(10000), none);
  readMarkdown('- a\n'.repeat(20000), none);
  readMarkdown('<aside>'.repeat(2000), none);
  assert.ok(performance.now() - started < 20000, `${performance.now() - started} ms`);
  for (const s of ['', '\n\n', '```', '$$', '<details>', '</details>', '| a |', '![', '<!-- x', '---\n---', '&#x110000;', '&#0;', '\u0000']) readMarkdown(s, none);
});

// ---------- what the review of 0.3 found ----------

function importTexts(files: Record<string, string>, others: string[] = []): { c: Ctx; all: () => { title: string; kind: string; text: string }[]; unused: string[] } {
  const c = ctx();
  const plan = planImport({ name: 'In', paths: [...Object.keys(files), ...others], texts: new Map(Object.entries(files)), kindOf });
  c.db.exec('begin');
  for (const p of plan.used) c.db.prepare("insert into files (id, original_name, mime, size_bytes, sha256, rel_path, created_at) values (?, ?, 'image/png', 1, 'x', ?, '2026-12-27T00:00:00.000Z')").run(`file-${p}`, p, p);
  c.db.exec('commit');
  writeImport(c, plan, { fileId: (p) => ({ id: `file-${p}`, name: p, kind: 'image' }), names: NAMES });
  return {
    c,
    unused: plan.unused,
    all: () =>
      c.db.prepare('select id, title, kind from pages order by title').all<{ id: string; title: string; kind: string }>().map((p) => ({ title: p.title, kind: p.kind, text: listBlocks(c, p.id).map((b) => plainText(b.content) || b.type).join('\n') })),
  };
}

const NOWHERE = { link: (a: string) => (/^https?:/.test(a) ? { web: a } : null), wiki: () => null };
const textOf = (md: string): string => readMarkdown(md, NOWHERE).map((b) => plainText(b.content)).join('\n');

test('import: a picture that is a link is one link, never a link in a link', () => {
  const [b] = readMarkdown('[![build](https://img.example/b.svg)](https://ci.example)', NOWHERE);
  assert.deepEqual(b!.content, [{ type: 'link', href: 'https://ci.example', content: [{ type: 'text', text: 'build' }] }]);
  const c = ctx();
  const { page } = createPage(c, { parentId: null, title: 'x' });
  const bad: InlineNode[] = [{ type: 'link', href: 'a', content: [{ type: 'link', href: 'b', content: [t('x')] }] }];
  assert.throws(() => fill(c, page.id, [{ type: 'paragraph', content: bad }]), /wrong shape/);
});

test('import: words in angle brackets, odd names and lines that look like definitions stay', () => {
  assert.equal(textOf('Use List<String> here, a <placeholder> and x<y>z, <b>bold</b>'), 'Use List<String> here, a <placeholder> and x<y>z, bold');
  assert.equal(textOf('<your name>'), '<your name>');
  assert.equal(textOf('Write <title> here. <time datetime="2026">Now</time> <svg width="1"><path d="M0"/></svg>'), 'Write <title> here. Now');
  assert.equal(textOf('b &toString; &constructor; &amp;'), 'b &toString; &constructor; &');
  assert.deepEqual(readMarkdown('> [!constructor] Hi', NOWHERE)[0]!.props, { emoji: '💡' });
  assert.equal(textOf('[note]: remember'), '[note]: remember');
  assert.equal(textOf('See [the site][1].\n\n[1]: https://example.com'), 'See the site.');
  assert.equal(textOf('see [](https://example.com) now'), 'see https://example.com now');
  assert.equal(textOf('<video src="https://example.com/a.mp4" controls></video>'), 'https://example.com/a.mp4');
  assert.equal(textOf('[Plan](Plan.md) ![](gone.png) [up](#top)'), 'Plan (Plan.md) gone.png up');
  assert.equal(textOf('![](data:image/png;base64,AAAA)'), '[image/png]');
});

test('an empty to-do survives export and import', () => {
  for (const checked of [false, true]) {
    const c = ctx();
    const { page } = createPage(c, { parentId: null, title: 'Todo' });
    fill(c, page.id, [{ type: 'to_do', props: { checked } }, { type: 'to_do', props: { checked }, content: [t('words')] }]);
    const md = [...exportAll(c).values()][0]!;
    const back = readMarkdown(md, NOWHERE).slice(1);
    assert.deepEqual(back.map((b) => [b.type, b.props.checked, plainText(b.content)]), [['to_do', checked, ''], ['to_do', checked, 'words']]);
  }
});

test('import: names that differ only in capitals are two pages with their own text', () => {
  const pages = importTexts({ 'Note.md': 'UPPER text', 'note.md': 'lower text', 'a/Ideas.md': 'one', 'A/ideas.md': 'two [n](../note.md)' }).all();
  const said = pages.map((p) => p.text);
  for (const words of ['UPPER text', 'lower text', 'one']) assert.ok(said.includes(words), words);
  assert.ok(said.some((x) => x.startsWith('two')));
});

test('import: the first lines of a row page go only when the table says the same', () => {
  const texts = (md: string, csv: string): string => importTexts({ 'T.csv': csv, 'T/A.md': md }).all().find((p) => p.title === 'A')!.text;
  assert.equal(texts('# A\n\nStatus: blocked on the vendor\n\nrest', 'Name,Status\nA,\n'), 'Status: blocked on the vendor\nrest');
  assert.equal(texts('# A\n\nStatus: Open\n\nrest', 'Name,Status\nA,Open\n'), 'rest');
  assert.equal(texts('# A\n\nno colon here\n\nrest', 'Name,Status,\nA,Open,x\n'), 'no colon here\nrest');
});

test('import: addresses from the top of an Obsidian vault, or only a name, are found', () => {
  const r = importTexts({ 'notes/day.md': '![](pic.png)\n\n![](attachments/x.png)\n\n[Plan](Plan.md)', 'Plan.md': 'the plan' }, ['attachments/pic.png', 'attachments/x.png']);
  assert.deepEqual(r.unused, []);
  assert.equal(r.all().find((p) => p.title === 'day')!.text, 'image\nimage\nlink_to_page');
});

test('import: a table in the folder of a table keeps its columns and rows', () => {
  const r = importTexts({ 'T.csv': 'Name,X\nA,1\n', 'T/A.md': 'a', 'T/Sub.csv': 'Name,Q\nk,important\n' });
  assert.deepEqual(r.all().filter((p) => p.kind === 'database').map((p) => p.title), ['Sub', 'T']);
  assert.ok(r.c.db.prepare("select 1 from properties where name = 'Q'").get());
  assert.ok(r.all().some((p) => p.title === 'k'));
});

test('import: a title line above a table does not cut the columns off', () => {
  assert.deepEqual(readCsv('Sales\nName,Sum\nA,1\n'), [['Sales', ''], ['Name', 'Sum'], ['A', '1']]);
  assert.deepEqual(readCsv('a,b\n1,2,,\n'), [['a', 'b'], ['1', '2']]);
});

test('import: thousands of tags that are never closed, and lists far too deep, come in quickly', () => {
  const start = Date.now();
  assert.ok(readMarkdown('<details>\n\nx\n\n'.repeat(4000), NOWHERE).length > 0);
  assert.ok(readMarkdown('> '.repeat(5000) + 'deep', NOWHERE).length > 0);
  assert.ok(Date.now() - start < 15_000, `${Date.now() - start} ms`);
});
