import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BlockNoteEditor } from '@blocknote/core';
import { assignPositions, diffBlocks, fingerprint, inlineToEditor, inlineToStored, toBlockInputs, toEditorBlocks, UnmappedBlockError } from './adapter.ts';
import type { EditorBlock } from './adapter.ts';
import { isOrderKey } from '../../../data/order.ts';
import { isValidContent } from '../../../data/richtext.ts';
import { readMarkdown } from '../../../data/markdownIn.ts';
import { BLOCK_TYPES } from '../../../data/types.ts';
import type { Block } from '../../../data/types.ts';

const P = { textColor: 'default', backgroundColor: 'default', textAlignment: 'left' };
const text = (t: string, styles: Record<string, unknown> = {}) => ({ type: 'text', text: t, styles });
const para = (id: string, t: string, children: EditorBlock[] = []): EditorBlock => ({ id, type: 'paragraph', props: { ...P }, content: t === '' ? [] : [text(t)], children });

function stored(rows: ReturnType<typeof toBlockInputs>): Block[] {
  return rows.map((r) => ({ ...r, pageId: 'page', refPageId: r.refPageId ?? null, createdAt: 't', updatedAt: 't' }));
}

test('every M0 block type goes to storage and comes back the same', () => {
  const doc: EditorBlock[] = [
    { id: 'h', type: 'heading', props: { ...P, level: 2, isToggleable: false }, content: [text('Plan')], children: [] },
    para('p', 'Body', [
      { id: 'b1', type: 'bulletListItem', props: { ...P }, content: [text('one')], children: [{ id: 'b2', type: 'bulletListItem', props: { ...P }, content: [text('deeper')], children: [] }] },
    ]),
    { id: 'n', type: 'numberedListItem', props: { ...P }, content: [text('first')], children: [] },
    { id: 'c', type: 'checkListItem', props: { ...P, checked: true }, content: [text('done')], children: [] },
    { id: 'q', type: 'quote', props: { ...P }, content: [text('said')], children: [] },
    { id: 's', type: 'childPage', props: { pageId: 'sub-page-id' }, children: [] },
    para('z', 'tail'),
  ];
  const rows = toBlockInputs(doc, new Map());
  assert.deepEqual(rows.map((r) => r.type), ['heading', 'paragraph', 'bulleted_list_item', 'bulleted_list_item', 'numbered_list_item', 'to_do', 'quote', 'child_page', 'paragraph']);
  for (const r of rows) {
    assert.ok((BLOCK_TYPES as readonly string[]).includes(r.type));
    assert.ok(isOrderKey(r.position), `order key ${r.position}`);
    assert.ok(isValidContent(r.content));
  }
  assert.equal(rows.find((r) => r.id === 'b1')!.parentBlockId, 'p');
  assert.equal(rows.find((r) => r.id === 'b2')!.parentBlockId, 'b1');
  assert.deepEqual(rows.find((r) => r.id === 's'), { id: 's', parentBlockId: null, type: 'child_page', props: {}, content: [], refPageId: 'sub-page-id', position: rows.find((r) => r.id === 's')!.position });
  assert.equal(rows.find((r) => r.id === 'c')!.props.checked, true);
  assert.equal(rows.find((r) => r.id === 'h')!.props.level, 2);

  const back = toEditorBlocks(stored(rows));
  assert.deepEqual(back.skipped, []);
  assert.deepEqual(back.blocks, doc);
});

test('inline content: styles, links and page mentions both ways', () => {
  const editor = [
    text('plain '),
    text('bold', { bold: true, textColor: 'red' }),
    { type: 'link', href: 'https://example.org', content: [text('site', { italic: true })] },
    { type: 'pageMention', props: { pageId: 'abc' } },
  ];
  const kept = inlineToStored(editor);
  assert.deepEqual(kept, [
    { type: 'text', text: 'plain ' },
    { type: 'text', text: 'bold', styles: { bold: true, textColor: 'red' } },
    { type: 'link', href: 'https://example.org', content: [{ type: 'text', text: 'site', styles: { italic: true } }] },
    { type: 'mention', pageId: 'abc' },
  ]);
  assert.ok(isValidContent(kept));
  assert.deepEqual(inlineToEditor(kept), editor);
  assert.deepEqual(inlineToStored('just text'), [{ type: 'text', text: 'just text' }]);
  assert.deepEqual(inlineToStored(undefined), []);
});

test('a stored type the editor cannot show is skipped, with what is nested in it, not turned into text', () => {
  const rows: Block[] = [
    { id: 'a', pageId: 'p', parentBlockId: null, type: 'paragraph', props: {}, content: [{ type: 'text', text: 'x' }], refPageId: null, position: 'a0', createdAt: 't', updatedAt: 't' },
    { id: 't', pageId: 'p', parentBlockId: null, type: 'breadcrumb', props: {}, content: [], refPageId: null, position: 'a1', createdAt: 't', updatedAt: 't' },
    { id: 'd', pageId: 'p', parentBlockId: 't', type: 'paragraph', props: {}, content: [], refPageId: null, position: 'a2', createdAt: 't', updatedAt: 't' },
  ];
  const out = toEditorBlocks(rows);
  assert.deepEqual(out.blocks.map((b) => b.id), ['a']);
  assert.deepEqual(out.skipped, ['t']); // 'd' sits inside 't', so it is never reached
});

test('a block type outside the schema map is refused, never saved as something else', () => {
  assert.throws(() => toBlockInputs([{ id: 'x', type: 'breadcrumb', props: {}, children: [] }], new Map()), UnmappedBlockError);
});

test('order keys: known keys are kept, only new and moved blocks get one', () => {
  const known = new Map([
    ['a', 'a0'],
    ['b', 'a1'],
    ['c', 'a2'],
    ['d', 'a3'],
  ]);
  assert.deepEqual(assignPositions(['a', 'b', 'c', 'd'], known), ['a0', 'a1', 'a2', 'a3']);

  // a new block in the middle: one new key between its neighbours, nothing else changes
  const mid = assignPositions(['a', 'b', 'new', 'c', 'd'], known);
  assert.deepEqual([mid[0], mid[1], mid[3], mid[4]], ['a0', 'a1', 'a2', 'a3']);
  assert.ok(mid[2]! > 'a1' && mid[2]! < 'a2' && isOrderKey(mid[2]));

  // moving the last block to the front re-keys that block alone
  const moved = assignPositions(['d', 'a', 'b', 'c'], known);
  assert.deepEqual(moved.slice(1), ['a0', 'a1', 'a2']);
  assert.ok(moved[0]! < 'a0' && isOrderKey(moved[0]));

  // moving the first block to the end
  const toEnd = assignPositions(['b', 'c', 'd', 'a'], known);
  assert.deepEqual(toEnd.slice(0, 3), ['a1', 'a2', 'a3']);
  assert.ok(toEnd[3]! > 'a3');

  // nothing known: fresh keys in order
  const fresh = assignPositions(['x', 'y', 'z'], new Map());
  assert.ok(fresh[0]! < fresh[1]! && fresh[1]! < fresh[2]!);
  for (const k of fresh) assert.ok(isOrderKey(k));

  // two blocks holding the same key: one of them is re-keyed so the order is strict
  const tie = assignPositions(['a', 'b'], new Map([['a', 'a0'], ['b', 'a0']]));
  assert.ok(tie[0]! < tie[1]!);

  // a long page stays strictly ordered when 50 blocks are added at the top
  const many = Array.from({ length: 50 }, (_, i) => `n${i}`);
  const top = assignPositions([...many, 'a', 'b'], known);
  for (let i = 1; i < top.length; i += 1) assert.ok(top[i - 1]! < top[i]!);
  assert.deepEqual(top.slice(-2), ['a0', 'a1']);
});

test('the empty paragraph the editor keeps at the end is not saved, unless it is already stored', () => {
  const doc = [para('a', 'text'), para('tail', '')];
  assert.deepEqual(toBlockInputs(doc, new Map()).map((r) => r.id), ['a']);
  assert.deepEqual(toBlockInputs(doc, new Map([['tail', 'a5']])).map((r) => r.id), ['a', 'tail']);
  // an empty paragraph in the middle is a real block
  assert.deepEqual(toBlockInputs([para('a', ''), para('b', 'x'), para('tail', '')], new Map()).map((r) => r.id), ['a', 'b']);
  // an empty page saves nothing
  assert.deepEqual(toBlockInputs([para('tail', '')], new Map()), []);
});

test('blocks nested under a sub-page block are lifted out to follow it', () => {
  const doc: EditorBlock[] = [{ id: 's', type: 'childPage', props: { pageId: 'pg' }, children: [para('x', 'was nested')] }, para('y', 'after')];
  const rows = toBlockInputs(doc, new Map());
  assert.deepEqual(rows.map((r) => [r.id, r.parentBlockId]), [['s', null], ['x', null], ['y', null]]);
  assert.ok(rows[0]!.position < rows[1]!.position && rows[1]!.position < rows[2]!.position);
});

test('diff: only blocks that differ are sent, and blocks that are gone are deleted', () => {
  const doc = [para('a', 'one'), para('b', 'two'), para('c', 'three')];
  const rows = toBlockInputs(doc, new Map());
  const base = new Map(rows.map((r) => [r.id, fingerprint(r)]));
  const known = new Map(rows.map((r) => [r.id, r.position]));
  assert.deepEqual(diffBlocks(base, toBlockInputs(doc, known)), { upserts: [], deletes: [] });

  const edited = [para('a', 'one'), para('b', 'two!'), para('c', 'three')];
  const d1 = diffBlocks(base, toBlockInputs(edited, known));
  assert.deepEqual(d1.upserts.map((u) => u.id), ['b']);
  assert.deepEqual(d1.deletes, []);

  const inserted = [para('a', 'one'), para('new', 'between'), para('b', 'two'), para('c', 'three')];
  const d2 = diffBlocks(base, toBlockInputs(inserted, known));
  assert.deepEqual(d2.upserts.map((u) => u.id), ['new']);

  const removed = [para('a', 'one'), para('c', 'three')];
  assert.deepEqual(diffBlocks(base, toBlockInputs(removed, known)), { upserts: [], deletes: ['b'] });

  // key order inside props must not matter
  const reordered: EditorBlock[] = [{ id: 'a', type: 'paragraph', props: { textAlignment: 'left', backgroundColor: 'default', textColor: 'default' }, content: [text('one')], children: [] }];
  assert.equal(fingerprint(toBlockInputs(reordered, known)[0]!), base.get('a'));

  // nesting a block under another changes that block only
  const nested = [para('a', 'one', [para('b', 'two')]), para('c', 'three')];
  assert.deepEqual(diffBlocks(base, toBlockInputs(nested, known)).upserts.map((u) => [u.id, u.parentBlockId]), [['b', 'a']]);
});

test('text the editor would refuse opens all the same: code that is bold or a link, a link in a link', () => {
  const styles = ['bold', 'italic', 'underline', 'strike', 'code'];
  const nodes = styles.flatMap((a) => styles.map((b) => ({ type: 'text' as const, text: `${a} ${b} `, styles: { [a]: true, [b]: true } })));
  const old = [...nodes, ...nodes.map((n) => ({ type: 'link' as const, href: 'https://example.com', content: [n, { type: 'link' as const, href: 'https://example.org', content: [n] }] }))];
  const editor = BlockNoteEditor.create({ initialContent: [{ type: 'paragraph', content: inlineToEditor(old) as never }] });
  assert.equal(editor.document.length, 1);

  const none = { link: (a: string) => ({ web: a }), wiki: () => null };
  const md = 'See [`code`](https://example.com), **`bold code`**, *`x`*, ~~`y`~~, <b><code>z</code></b>, [**b** `c` ![p](https://example.com/p.png)](https://example.com)';
  for (const b of readMarkdown(md, none)) {
    const inline = inlineToEditor(b.content as never);
    assert.deepEqual(inlineToStored(inline as never), inlineToStored(inlineToEditor(inlineToStored(inline as never)) as never));
    BlockNoteEditor.create({ initialContent: [{ type: 'paragraph', content: inline }] } as never);
  }
});
