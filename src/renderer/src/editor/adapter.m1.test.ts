// Adapter tests for the block types switched on in M1.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fingerprint, toBlockInputs, toEditorBlocks } from './adapter.ts';
import { isValidContent } from '../../../data/richtext.ts';
import type { Block } from '../../../data/types.ts';

function row(id: string, type: Block['type'], props: Record<string, unknown>, content: Block['content'], parentBlockId: string | null = null, position = 'a0'): Block {
  return { id, pageId: 'p', parentBlockId, type, props, content, refPageId: null, position, createdAt: 't', updatedAt: 't' };
}

/** stored -> editor -> stored gives the same rows back (so opening a page never causes a save). */
function roundTrip(rows: Block[]): void {
  const { blocks, skipped } = toEditorBlocks(rows);
  assert.deepEqual(skipped, []);
  const back = toBlockInputs(blocks, new Map(rows.map((r) => [r.id, r.position])));
  assert.deepEqual(
    back.map((b) => fingerprint(b)),
    rows.map((r) => fingerprint(r)),
  );
  for (const b of back) assert.ok(isValidContent(b.content), `content of ${b.id} passes the data layer's check`);
}

test('M1 text blocks map both ways: toggle, code, callout, toggle heading', () => {
  roundTrip([
    row('a', 'toggle', { backgroundColor: 'default', textColor: 'default', textAlignment: 'left' }, [{ type: 'text', text: 'Open me' }], null, 'a0'),
    row('a1', 'paragraph', {}, [{ type: 'text', text: 'inside' }], 'a', 'a0'),
    row('b', 'code', { language: 'python' }, [{ type: 'text', text: 'print(1)\nprint(2)' }], null, 'a1'),
    row('c', 'callout', { emoji: '📌', backgroundColor: 'blue', textColor: 'default' }, [{ type: 'text', text: 'Note', styles: { bold: true } }], null, 'a2'),
    row('d', 'heading', { level: 2, isToggleable: true }, [{ type: 'text', text: 'Fold' }], null, 'a3'),
  ]);
  const { blocks } = toEditorBlocks([row('b', 'code', { language: 'python' }, [{ type: 'text', text: 'x = 1' }]), row('t', 'toggle', {}, [])]);
  assert.equal(blocks[0]!.type, 'codeBlock');
  assert.equal(blocks[0]!.props.language, 'python');
  assert.equal(blocks[1]!.type, 'toggleListItem');
});

test('M1 blocks without text: divider, contents, columns keep their nested blocks', () => {
  roundTrip([
    row('a', 'divider', {}, [], null, 'a0'),
    row('b', 'table_of_contents', {}, [], null, 'a1'),
    row('c', 'column_list', {}, [], null, 'a2'),
    row('c1', 'column', { width: 1 }, [], 'c', 'a0'),
    row('c1p', 'paragraph', {}, [{ type: 'text', text: 'left' }], 'c1', 'a0'),
    row('c2', 'column', { width: 1.5 }, [], 'c', 'a1'),
    row('c2p', 'paragraph', {}, [{ type: 'text', text: 'right' }], 'c2', 'a0'),
  ]);
  const { blocks } = toEditorBlocks([row('c', 'column_list', {}, []), row('c1', 'column', { width: 1 }, [], 'c')]);
  assert.equal(blocks[0]!.content, undefined);
  assert.equal(blocks[0]!.type, 'columnList');
  assert.equal(blocks[0]!.children![0]!.type, 'column');
});

test('the equation block keeps its formula as searchable content, not in props', () => {
  const out = toBlockInputs([{ id: 'e', type: 'equation', props: { expression: 'E = mc^2' }, children: [] }], new Map());
  assert.deepEqual(out[0]!.content, [{ type: 'equation', expression: 'E = mc^2' }]);
  assert.deepEqual(out[0]!.props, {});
  const { blocks } = toEditorBlocks([row('e', 'equation', {}, [{ type: 'equation', expression: '\\sqrt{2}' }])]);
  assert.equal(blocks[0]!.props.expression, '\\sqrt{2}');
  roundTrip([row('e', 'equation', {}, [{ type: 'equation', expression: 'a^2+b^2' }])]);
  const empty = toBlockInputs([{ id: 'e', type: 'equation', props: { expression: '' }, children: [] }], new Map());
  assert.deepEqual(empty[0]!.content, []);
});

const cell = (text: string, props: Record<string, unknown> = {}) => ({
  type: 'tableCell',
  props: { backgroundColor: 'default', textColor: 'default', textAlignment: 'left', colspan: 1, rowspan: 1, ...props },
  content: text === '' ? [] : [{ type: 'text', text, styles: {} }],
});

test('a table keeps its cells, header row and column, widths and cell colours', () => {
  const editorTable = {
    id: 't',
    type: 'table',
    props: { textColor: 'default' },
    content: {
      type: 'tableContent',
      columnWidths: [120, undefined],
      headerRows: 1,
      headerCols: 1,
      rows: [{ cells: [cell('Name', { backgroundColor: 'yellow' }), cell('Age', { textColor: 'red' })] }, { cells: [cell('Ann'), cell('', { textAlignment: 'center' })] }],
    },
    children: [],
  };
  const [stored] = toBlockInputs([editorTable], new Map());
  assert.deepEqual(stored!.content, { type: 'table', rows: [[[{ type: 'text', text: 'Name' }], [{ type: 'text', text: 'Age' }]], [[{ type: 'text', text: 'Ann' }], []]] });
  assert.ok(isValidContent(stored!.content));
  assert.deepEqual(stored!.props.columnWidths, [120, null]);
  assert.equal(stored!.props.headerRows, 1);
  assert.equal(stored!.props.headerCols, 1);
  const back = toEditorBlocks([row('t', 'table', stored!.props, stored!.content)]).blocks[0]!;
  assert.deepEqual(back.props, { textColor: 'default' });
  const content = back.content as { columnWidths: unknown[]; headerRows: number; rows: { cells: { props: Record<string, unknown> }[] }[] };
  assert.deepEqual(content.columnWidths, [120, undefined]);
  assert.equal(content.headerRows, 1);
  assert.equal(content.rows[0]!.cells[0]!.props.backgroundColor, 'yellow');
  assert.equal(content.rows[1]!.cells[1]!.props.textAlignment, 'center');
  // the same table again: nothing to save
  const again = toBlockInputs([back], new Map([['t', stored!.position]]));
  assert.equal(fingerprint(again[0]!), fingerprint(stored!));
});

test('a stored table is never loaded as text, and text is never loaded as a table', () => {
  const out = toEditorBlocks([row('t', 'table', {}, [{ type: 'text', text: 'x' }]), row('p', 'paragraph', {}, { type: 'table', rows: [] })]);
  assert.deepEqual([...out.skipped].sort(), ['p', 't']);
});

test('a date mention is stored as an inline date and comes back as one', () => {
  const editorPara = { id: 'd', type: 'paragraph', props: {}, content: [{ type: 'text', text: 'Due ', styles: {} }, { type: 'dateMention', props: { date: '2026-12-01' } }], children: [] };
  const [stored] = toBlockInputs([editorPara], new Map());
  assert.deepEqual(stored!.content, [{ type: 'text', text: 'Due ' }, { type: 'date', date: '2026-12-01' }]);
  assert.ok(isValidContent(stored!.content));
  roundTrip([row('d', 'paragraph', {}, [{ type: 'text', text: 'Due ' }, { type: 'date', date: '2026-12-01' }])]);
});
