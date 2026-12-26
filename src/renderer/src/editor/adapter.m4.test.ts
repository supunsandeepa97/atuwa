// M4 block types: picture, sound, file, PDF, web bookmark and link to page. Each one
// round-trips stored -> editor -> stored with the same fingerprint, and keeps its file in props.fileId.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Block } from '../../../data/types.ts';
import { isValidContent } from '../../../data/richtext.ts';
import { EDITOR_BLOCK_TYPES, fingerprint, toBlockInputs, toEditorBlocks } from './adapter.ts';

const FILE = '01938a5e-0000-7000-8000-00000000abcd';
const PAGE = '01938a5e-0000-7000-8000-00000000beef';

function row(id: string, type: Block['type'], props: Record<string, unknown>, position: string, refPageId: string | null = null): Block {
  return { id, pageId: 'p', parentBlockId: null, type, props, content: [], refPageId, position, createdAt: 't', updatedAt: 't' };
}

const rows: Block[] = [
  row('i', 'image', { fileId: FILE, name: 'a.png', size: 120, caption: 'A cat', width: 320, align: 'center', alt: 'A grey cat' }, 'a0'),
  row('s', 'audio', { fileId: FILE, name: 'tone.wav', size: 800, caption: 'Tone' }, 'a2'),
  row('f', 'file', { fileId: FILE, name: 'notes.txt', size: 12, caption: '' }, 'a3'),
  row('d', 'pdf', { fileId: FILE, name: 'paper.pdf', size: 4000, caption: '' }, 'a4'),
  row('b', 'bookmark', { url: 'https://example.org/', title: 'Example', description: 'A page', fileId: '', offline: false }, 'a5'),
  row('l', 'link_to_page', {}, 'a6', PAGE),
];

test('every M4 block type is switched on in the type map', () => {
  for (const type of ['image', 'audio', 'file', 'pdf', 'bookmark', 'linkToPage']) assert.ok(EDITOR_BLOCK_TYPES.includes(type), type);
  // video is switched off (M4): a stored video block is left out of the editor, never saved over
  assert.ok(!EDITOR_BLOCK_TYPES.includes('video'));
  assert.deepEqual(toEditorBlocks([row('v', 'video', { fileId: FILE }, 'a0')]).skipped, ['v']);
});

test('media, bookmark and link-to-page blocks round-trip with the same fingerprint', () => {
  const editor = toEditorBlocks(rows);
  assert.deepEqual(editor.skipped, []);
  assert.deepEqual(editor.blocks.map((b) => b.type), ['image', 'audio', 'file', 'pdf', 'bookmark', 'linkToPage']);
  const known = new Map(rows.map((r) => [r.id, r.position]));
  const back = toBlockInputs(editor.blocks, known);
  assert.equal(back.length, rows.length);
  for (const r of rows) {
    const b = back.find((x) => x.id === r.id)!;
    assert.equal(fingerprint(b), fingerprint(r), r.type);
    assert.ok(isValidContent(b.content));
  }
});

test('a media block keeps its file id in props.fileId (the data layer ties it to the file through block_files)', () => {
  const editor = toEditorBlocks(rows);
  const image = editor.blocks[0]!;
  assert.equal(image.props.fileId, FILE);
  assert.equal(image.props.alt, 'A grey cat');
  const back = toBlockInputs([{ ...image, props: { ...image.props, width: 400 } }], new Map([['i', 'a0']]));
  assert.equal(back[0]!.props.fileId, FILE);
  assert.equal(back[0]!.props.width, 400);
  assert.equal(back[0]!.type, 'image');
});

test('link to page keeps the page in refPageId, not in props', () => {
  const editor = toEditorBlocks(rows);
  const link = editor.blocks.find((b) => b.type === 'linkToPage')!;
  assert.equal(link.props.pageId, PAGE);
  const [stored] = toBlockInputs([link], new Map([['l', 'a6']]));
  assert.equal(stored!.type, 'link_to_page');
  assert.equal(stored!.refPageId, PAGE);
  assert.deepEqual(stored!.props, {});
  // a link not yet pointed at a page is stored with no page
  const [empty] = toBlockInputs([{ id: 'n', type: 'linkToPage', props: { pageId: '' }, children: [] }], new Map());
  assert.equal(empty!.refPageId, null);
});
