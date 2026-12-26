import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  calculate,
  calculationsFor,
  conditionsFor,
  defaultsFromFilter,
  isEmptyValue,
  matchesFilter,
  rowValue,
  runQuery,
  searchRows,
  sortRows,
  viewConfig,
} from './query.ts';
import { isId } from './ids.ts';
import { PROPERTY_TYPES } from './dbtypes.ts';
import type { Calculation, Condition, FilterGroup, FilterNode, FilterRule, Property, PropertyType, RowData, SortRule } from './dbtypes.ts';

// ---------- fixtures ----------

const prop = (id: string, type: PropertyType, config: Record<string, unknown> = {}): Property => ({
  id, dataSourceId: 'ds', name: id, type, config, description: '', position: id, deletedAt: null,
});

const SELECT_CFG = {
  options: [{ id: 'o1', name: 'Red' }, { id: 'o2', name: 'Blue' }, { id: 'o3', name: 'Green' }],
  sort: 'manual',
};
const STATUS_CFG = {
  options: [
    { id: 's1', name: 'Later', group: 'todo' },
    { id: 's2', name: 'Working', group: 'in_progress' },
    { id: 's3', name: 'Finished', group: 'complete' },
    { id: 's4', name: 'Soon', group: 'todo' },
  ],
};

const TITLE = prop('title', 'title');
const TEXT = prop('text', 'text');
const NUM = prop('num', 'number');
const SEL = prop('sel', 'select', SELECT_CFG);
const MULTI = prop('multi', 'multi_select', SELECT_CFG);
const STATUS = prop('status', 'status', STATUS_CFG);
const DATE = prop('date', 'date');
const CHECK = prop('check', 'checkbox');
const URL_ = prop('url', 'url');
const FILES = prop('files', 'files');
const CREATED = prop('created', 'created_time');
const EDITED = prop('edited', 'last_edited_time');
const UID = prop('uid', 'unique_id');
const ALL = [TITLE, TEXT, NUM, SEL, MULTI, STATUS, DATE, CHECK, URL_, FILES, CREATED, EDITED, UID];
const MAP = new Map(ALL.map((p) => [p.id, p]));

const NOW = new Date(2026, 10, 30, 9, 0); // Monday 30 November 2026, local

let seq = 0;
const row = (title: string, values: Record<string, unknown> = {}, extra: Partial<RowData> = {}): RowData => {
  seq += 1;
  return {
    id: extra.id ?? `r${String(seq).padStart(3, '0')}`,
    title,
    iconEmoji: null,
    position: extra.position ?? `p${String(seq).padStart(3, '0')}`,
    createdAt: extra.createdAt ?? '2026-01-01T00:00:00.000Z',
    updatedAt: extra.updatedAt ?? '2026-01-01T00:00:00.000Z',
    values,
  };
};
const titles = (rows: RowData[]) => rows.map((r) => r.title);

const rule = (propertyId: string, condition: Condition, value?: unknown, id = `rule-${propertyId}-${condition}`): FilterRule => {
  const r: FilterRule = { kind: 'rule', id, propertyId, condition };
  if (value !== undefined) r.value = value;
  return r;
};
const group = (op: 'and' | 'or', items: FilterNode[], id = `g-${op}-${items.length}`): FilterGroup => ({ kind: 'group', id, op, items });
const exact = (date: string) => ({ kind: 'exact', date });
const rel = (r: string) => ({ kind: 'relative', rel: r });
const text = (s: string) => [{ type: 'text', text: s }];
const day = (d: string) => ({ start: d, end: null });

const pass = (rows: RowData[], filter: FilterGroup | null, now: Date = NOW) => titles(rows.filter((r) => matchesFilter(r, filter, MAP, now)));
const ids = (rows: RowData[]) => rows.map((r) => r.title);

// ---------- values ----------

test('rowValue: title, times and values', () => {
  const r = row('Hello', { num: 5 }, { createdAt: '2026-02-03T04:05:06.000Z', updatedAt: '2026-03-04T05:06:07.000Z' });
  assert.equal(rowValue(r, TITLE), 'Hello');
  assert.equal(rowValue(r, CREATED), '2026-02-03T04:05:06.000Z');
  assert.equal(rowValue(r, EDITED), '2026-03-04T05:06:07.000Z');
  assert.equal(rowValue(r, NUM), 5);
  assert.equal(rowValue(r, TEXT), undefined);
});

test('isEmptyValue: what counts as empty', () => {
  assert.equal(isEmptyValue('title', ''), true);
  assert.equal(isEmptyValue('title', 'x'), false);
  assert.equal(isEmptyValue('text', undefined), true);
  assert.equal(isEmptyValue('text', []), true);
  assert.equal(isEmptyValue('text', text('')), true);
  assert.equal(isEmptyValue('text', text('a')), false);
  assert.equal(isEmptyValue('number', undefined), true);
  assert.equal(isEmptyValue('number', 0), false);
  assert.equal(isEmptyValue('multi_select', []), true);
  assert.equal(isEmptyValue('multi_select', ['o1']), false);
  assert.equal(isEmptyValue('files', []), true);
  assert.equal(isEmptyValue('files', [{ fileId: 'a', name: 'b' }]), false);
  assert.equal(isEmptyValue('checkbox', undefined), true);
  assert.equal(isEmptyValue('checkbox', false), true);
  assert.equal(isEmptyValue('checkbox', true), false);
  assert.equal(isEmptyValue('date', undefined), true);
  assert.equal(isEmptyValue('date', day('2026-11-30')), false);
  assert.equal(isEmptyValue('select', null), true);
  assert.equal(isEmptyValue('select', 'o1'), false);
  assert.equal(isEmptyValue('url', ''), true);
});

test('conditionsFor: the list for each type', () => {
  const textual: Condition[] = ['contains', 'not_contains', 'equals', 'not_equals', 'starts_with', 'ends_with', 'is_empty', 'is_not_empty'];
  for (const type of ['title', 'text', 'url', 'email', 'phone'] as PropertyType[]) assert.deepEqual(conditionsFor(type), textual, type);
  assert.deepEqual(conditionsFor('number'), ['equals', 'not_equals', 'gt', 'gte', 'lt', 'lte', 'is_empty', 'is_not_empty']);
  assert.deepEqual(conditionsFor('unique_id'), ['equals', 'not_equals', 'gt', 'gte', 'lt', 'lte']);
  assert.deepEqual(conditionsFor('select'), ['equals', 'not_equals', 'is_empty', 'is_not_empty']);
  assert.deepEqual(conditionsFor('status'), ['equals', 'not_equals', 'is_empty', 'is_not_empty']);
  assert.deepEqual(conditionsFor('multi_select'), ['contains', 'not_contains', 'is_empty', 'is_not_empty']);
  assert.deepEqual(conditionsFor('checkbox'), ['equals', 'not_equals']);
  assert.deepEqual(conditionsFor('files'), ['is_empty', 'is_not_empty']);
  const dateConds = conditionsFor('date');
  assert.ok(dateConds.includes('is_empty') && dateConds.includes('this_week') && dateConds.includes('on_or_after'));
  assert.equal(dateConds.length, 14);
  for (const type of ['created_time', 'last_edited_time'] as PropertyType[]) {
    const c = conditionsFor(type);
    assert.equal(c.includes('is_empty'), false, type);
    assert.equal(c.includes('is_not_empty'), false, type);
    assert.equal(c.length, 12, type);
  }
  for (const type of PROPERTY_TYPES) assert.ok(conditionsFor(type).length > 0, type);
});

test('calculationsFor: every type, numbers, dates and checkbox', () => {
  const base: Calculation[] = ['count_all', 'count_values', 'count_unique', 'count_empty', 'count_not_empty', 'percent_empty', 'percent_not_empty'];
  assert.deepEqual(calculationsFor('text'), base);
  assert.deepEqual(calculationsFor('select'), base);
  assert.deepEqual(calculationsFor('files'), base);
  assert.deepEqual(calculationsFor('number'), [...base, 'sum', 'average', 'median', 'min', 'max', 'range']);
  assert.deepEqual(calculationsFor('unique_id'), [...base, 'sum', 'average', 'median', 'min', 'max', 'range']);
  for (const type of ['date', 'created_time', 'last_edited_time'] as PropertyType[]) {
    assert.deepEqual(calculationsFor(type), [...base, 'earliest_date', 'latest_date', 'date_range'], type);
  }
  assert.deepEqual(calculationsFor('checkbox'), ['count_all', 'checked', 'unchecked', 'percent_checked', 'percent_unchecked']);
});

// ---------- viewConfig ----------

test('viewConfig: defaults for nothing stored', () => {
  const cfg = viewConfig(undefined, 'table', [TITLE, NUM, SEL]);
  assert.deepEqual(cfg.columns, [
    { propertyId: 'title', visible: true }, { propertyId: 'num', visible: true }, { propertyId: 'sel', visible: true },
  ]);
  assert.equal(cfg.filter, null);
  assert.deepEqual(cfg.sorts, []);
  assert.equal(cfg.openIn, 'side');
  assert.equal(cfg.loadLimit, 50);
  assert.deepEqual(cfg.calculations, {});
  assert.equal(cfg.wrapAll, false);
  assert.equal(cfg.showPageIcon, true);
  assert.equal(viewConfig(null, 'board', [TITLE]).openIn, 'side');
  assert.equal(viewConfig({}, 'list', [TITLE]).openIn, 'side');
  assert.equal(viewConfig({}, 'gallery', [TITLE]).openIn, 'center');
  assert.equal(viewConfig({}, 'calendar', [TITLE]).openIn, 'center');
  assert.equal(viewConfig({ openIn: 'full' }, 'gallery', [TITLE]).openIn, 'full');
  assert.equal(viewConfig({ openIn: 'weird' }, 'table', [TITLE]).openIn, 'side');
});

test('viewConfig: non-table layouts hide appended properties, but table and list keep the title visible', () => {
  const board = viewConfig({}, 'board', [TITLE, NUM]);
  assert.deepEqual(board.columns.map((c) => c.visible), [false, false]);
  const gallery = viewConfig({}, 'gallery', [TITLE, NUM]);
  assert.deepEqual(gallery.columns.map((c) => c.visible), [false, false]);
  const list = viewConfig({ columns: [{ propertyId: 'title', visible: false }, { propertyId: 'num', visible: false }] }, 'list', [TITLE, NUM]);
  assert.deepEqual(list.columns.map((c) => c.visible), [true, false]);
  const table = viewConfig({ columns: [{ propertyId: 'title', visible: false }] }, 'table', [TITLE, NUM]);
  assert.deepEqual(table.columns.map((c) => c.visible), [true, true]);
  const boardTitle = viewConfig({ columns: [{ propertyId: 'title', visible: false }] }, 'board', [TITLE]);
  assert.equal(boardTitle.columns[0].visible, false);
});

test('viewConfig: columns keep order, drop unknown, deleted and duplicate ids, and append the rest', () => {
  const cfg = viewConfig(
    {
      columns: [
        { propertyId: 'sel', visible: true, width: 200, wrap: true },
        { propertyId: 'ghost', visible: true },
        { propertyId: 'num', visible: false },
        { propertyId: 'sel', visible: false },
        'junk',
        { visible: true },
      ],
    },
    'table',
    [TITLE, NUM, SEL, TEXT],
  );
  assert.deepEqual(cfg.columns, [
    { propertyId: 'sel', visible: true, width: 200, wrap: true },
    { propertyId: 'num', visible: false },
    { propertyId: 'title', visible: true },
    { propertyId: 'text', visible: true },
  ]);
  // A property deleted since the view was saved is simply not in the live list.
  const afterDelete = viewConfig({ columns: [{ propertyId: 'text', visible: true }, { propertyId: 'num', visible: true }] }, 'table', [TITLE, NUM]);
  assert.deepEqual(afterDelete.columns.map((c) => c.propertyId), ['num', 'title']);
});

test('viewConfig: column width must be a whole number from 40 to 1200', () => {
  const widths = [40, 1200, 39, 1201, 100.5, '200', null];
  const cfg = viewConfig({ columns: widths.map((w, i) => ({ propertyId: `c${i}`, visible: true, width: w })) }, 'table', widths.map((_, i) => prop(`c${i}`, 'text')));
  assert.deepEqual(cfg.columns.map((c) => c.width), [40, 1200, undefined, undefined, undefined, undefined, undefined]);
  const wrap = viewConfig({ columns: [{ propertyId: 'title', visible: true, wrap: 'yes' }] }, 'table', [TITLE]);
  assert.equal('wrap' in wrap.columns[0], false);
});

test('viewConfig: loadLimit, wrapAll, showPageIcon', () => {
  for (const n of [10, 25, 50, 100]) assert.equal(viewConfig({ loadLimit: n }, 'table', []).loadLimit, n);
  for (const n of [0, 5, 30, 101, '50', null]) assert.equal(viewConfig({ loadLimit: n }, 'table', []).loadLimit, 50);
  assert.equal(viewConfig({ wrapAll: true }, 'table', []).wrapAll, true);
  assert.equal(viewConfig({ wrapAll: 'x' }, 'table', []).wrapAll, false);
  assert.equal(viewConfig({ showPageIcon: false }, 'table', []).showPageIcon, false);
  assert.equal(viewConfig({ showPageIcon: 0 }, 'table', []).showPageIcon, true);
});

test('viewConfig: sorts drop missing properties, duplicates and bad directions', () => {
  const cfg = viewConfig(
    {
      sorts: [
        { propertyId: 'num', direction: 'descending' },
        { propertyId: 'ghost', direction: 'ascending' },
        { propertyId: 'num', direction: 'ascending' },
        { propertyId: 'text', direction: 'sideways' },
        { propertyId: 'text', direction: 'ascending' },
        42,
      ],
    },
    'table',
    [TITLE, NUM, TEXT],
  );
  assert.deepEqual(cfg.sorts, [{ propertyId: 'num', direction: 'descending' }, { propertyId: 'text', direction: 'ascending' }]);
});

test('viewConfig: calculations drop missing properties and ones the type does not offer', () => {
  const cfg = viewConfig(
    { calculations: { num: 'sum', ghost: 'count_all', check: 'sum', text: 'average', sel: 'count_unique', date: 'date_range', title: 'nonsense' } },
    'table',
    [TITLE, NUM, CHECK, TEXT, SEL, DATE],
  );
  assert.deepEqual(cfg.calculations, { num: 'sum', sel: 'count_unique', date: 'date_range' });
});

test('viewConfig: filter keeps good rules and gives ids to those without', () => {
  const cfg = viewConfig(
    { filter: { kind: 'group', op: 'or', items: [{ kind: 'rule', propertyId: 'title', condition: 'contains', value: 'x' }, rule('num', 'gt', 3, 'keep-id')] } },
    'table',
    [TITLE, NUM],
  );
  assert.ok(cfg.filter);
  assert.equal(cfg.filter.op, 'or');
  assert.ok(isId(cfg.filter.id));
  assert.equal(cfg.filter.items.length, 2);
  const first = cfg.filter.items[0] as FilterRule;
  assert.ok(isId(first.id));
  assert.equal(first.value, 'x');
  assert.equal((cfg.filter.items[1] as FilterRule).id, 'keep-id');
  assert.equal((cfg.filter.items[1] as FilterRule).value, 3);
});

test('viewConfig: filter drops rules for missing properties and conditions the type does not offer', () => {
  const cfg = viewConfig(
    {
      filter: group('and', [
        rule('ghost', 'contains', 'x'),
        rule('num', 'contains', 'x'),
        rule('check', 'contains', true),
        rule('uid', 'is_empty'),
        rule('created', 'is_empty'),
        rule('title', 'starts_with', 'A'),
        { kind: 'mystery' } as unknown as FilterNode,
      ]),
    },
    'table',
    [TITLE, NUM, CHECK, UID, CREATED],
  );
  assert.ok(cfg.filter);
  assert.deepEqual(cfg.filter.items.map((i) => (i as FilterRule).propertyId), ['title']);
});

test('viewConfig: a bare rule becomes a root and-group; an empty root is no filter', () => {
  const bare = viewConfig({ filter: rule('title', 'equals', 'x') }, 'table', [TITLE]);
  assert.ok(bare.filter);
  assert.equal(bare.filter.kind, 'group');
  assert.equal(bare.filter.op, 'and');
  assert.equal(bare.filter.items.length, 1);
  assert.equal(viewConfig({ filter: group('and', []) }, 'table', [TITLE]).filter, null);
  assert.equal(viewConfig({ filter: group('and', [rule('ghost', 'equals', 'x')]) }, 'table', [TITLE]).filter, null);
  assert.equal(viewConfig({ filter: 'junk' }, 'table', [TITLE]).filter, null);
  assert.equal(viewConfig({ filter: null }, 'table', [TITLE]).filter, null);
});

test('viewConfig: nested groups are capped at the depth limit and empty ones disappear', () => {
  const deep = group('and', [
    rule('title', 'equals', 'a', 'r1'),
    group('or', [
      rule('title', 'equals', 'b', 'r2'),
      group('and', [
        rule('title', 'equals', 'c', 'r3'),
        group('or', [rule('title', 'equals', 'd', 'r4')], 'depth4'),
      ], 'depth3'),
    ], 'depth2'),
    group('or', [], 'empty'),
    group('or', [rule('ghost', 'equals', 'z')], 'allgone'),
  ], 'depth1');
  const cfg = viewConfig({ filter: deep }, 'table', [TITLE]);
  assert.ok(cfg.filter);
  assert.equal(cfg.filter.id, 'depth1');
  assert.deepEqual(cfg.filter.items.map((i) => i.id), ['r1', 'depth2']);
  const d2 = cfg.filter.items[1] as FilterGroup;
  assert.deepEqual(d2.items.map((i) => i.id), ['r2', 'depth3']);
  const d3 = d2.items[1] as FilterGroup;
  assert.deepEqual(d3.items.map((i) => i.id), ['r3']); // the fourth level is gone
  // A level-4 group holding the only rule leaves its parent empty, and that goes too.
  const onlyDeep = group('and', [group('or', [group('and', [group('or', [rule('title', 'equals', 'x')])])])]);
  assert.equal(viewConfig({ filter: onlyDeep }, 'table', [TITLE]).filter, null);
});

test('viewConfig: it can be run twice with the same result', () => {
  const raw = { filter: group('and', [rule('title', 'contains', 'a', 'x1')], 'root'), sorts: [{ propertyId: 'num', direction: 'ascending' }], loadLimit: 25 };
  const once = viewConfig(raw, 'table', [TITLE, NUM]);
  assert.deepEqual(viewConfig(once, 'table', [TITLE, NUM]), once);
});

// ---------- matchesFilter ----------

test('matchesFilter: no filter or an empty group matches every row', () => {
  const rows = [row('a'), row('b')];
  assert.deepEqual(pass(rows, null), ['a', 'b']);
  assert.deepEqual(pass(rows, group('and', [])), ['a', 'b']);
  assert.deepEqual(pass(rows, group('or', [])), ['a', 'b']);
  assert.deepEqual(pass(rows, group('or', [group('and', [])])), ['a', 'b']);
});

test('matchesFilter: text conditions ignore case and accents', () => {
  const rows = [row('Café Colombo'), row('Cafeteria'), row('Tea House'), row('')];
  assert.deepEqual(pass(rows, group('and', [rule('title', 'contains', 'cafe')])), ['Café Colombo', 'Cafeteria']);
  assert.deepEqual(pass(rows, group('and', [rule('title', 'contains', 'CAFÉ')])), ['Café Colombo', 'Cafeteria']);
  assert.deepEqual(pass(rows, group('and', [rule('title', 'equals', 'tea house')])), ['Tea House']);
  assert.deepEqual(pass(rows, group('and', [rule('title', 'equals', 'cafe colombo')])), ['Café Colombo']);
  assert.deepEqual(pass(rows, group('and', [rule('title', 'starts_with', 'caf')])), ['Café Colombo', 'Cafeteria']);
  assert.deepEqual(pass(rows, group('and', [rule('title', 'ends_with', 'HOUSE')])), ['Tea House']);
  assert.deepEqual(pass(rows, group('and', [rule('title', 'not_contains', 'cafe')])), ['Tea House', '']);
  assert.deepEqual(pass(rows, group('and', [rule('title', 'not_equals', 'Tea House')])), ['Café Colombo', 'Cafeteria', '']);
  assert.deepEqual(pass(rows, group('and', [rule('title', 'is_empty')])), ['']);
  assert.deepEqual(pass(rows, group('and', [rule('title', 'is_not_empty')])), ['Café Colombo', 'Cafeteria', 'Tea House']);
});

test('matchesFilter: negative conditions match empty values, positive ones never do', () => {
  const rows = [row('a', { url: 'https://x.lk' }), row('b')];
  assert.deepEqual(pass(rows, group('and', [rule('url', 'not_contains', 'x.lk')])), ['b']);
  assert.deepEqual(pass(rows, group('and', [rule('url', 'not_equals', 'https://x.lk')])), ['b']);
  assert.deepEqual(pass(rows, group('and', [rule('url', 'contains', 'x.lk')])), ['a']);
  assert.deepEqual(pass(rows, group('and', [rule('url', 'starts_with', 'https')])), ['a']);
  assert.deepEqual(pass(rows, group('and', [rule('url', 'is_empty')])), ['b']);
  assert.deepEqual(pass(rows, group('and', [rule('url', 'is_not_empty')])), ['a']);
});

test('matchesFilter: Sinhala text is found', () => {
  const rows = [row('සිංහල පාඩම'), row('ගණිත පොත'), row('English')];
  assert.deepEqual(pass(rows, group('and', [rule('title', 'contains', 'පාඩම')])), ['සිංහල පාඩම']);
  assert.deepEqual(pass(rows, group('and', [rule('title', 'starts_with', 'ගණිත')])), ['ගණිත පොත']);
  assert.deepEqual(pass(rows, group('and', [rule('title', 'equals', 'ගණිත පොත')])), ['ගණිත පොත']);
  assert.deepEqual(pass(rows, group('and', [rule('title', 'not_contains', 'පොත')])), ['සිංහල පාඩම', 'English']);
});

test('matchesFilter: text values are rich text and match on their plain text', () => {
  const rows = [row('a', { text: [{ type: 'text', text: 'Hello ' }, { type: 'text', text: 'World', styles: { bold: true } }] }), row('b', { text: text('other') })];
  assert.deepEqual(pass(rows, group('and', [rule('text', 'contains', 'lo wor')])), ['a']);
  assert.deepEqual(pass(rows, group('and', [rule('text', 'equals', 'hello world')])), ['a']);
});

test('matchesFilter: a rule that still needs its value is ignored (the half-made filter shows everything)', () => {
  const rows = [row('a', { num: 1 }), row('b', { num: 5 }), row('c')];
  assert.deepEqual(pass(rows, group('and', [rule('title', 'contains')])), ['a', 'b', 'c']);
  assert.deepEqual(pass(rows, group('and', [rule('title', 'contains', '')])), ['a', 'b', 'c']);
  assert.deepEqual(pass(rows, group('and', [rule('num', 'gt')])), ['a', 'b', 'c']);
  assert.deepEqual(pass(rows, group('and', [rule('num', 'gt', null)])), ['a', 'b', 'c']);
  assert.deepEqual(pass(rows, group('and', [rule('sel', 'equals', [])])), ['a', 'b', 'c']);
  assert.deepEqual(pass(rows, group('and', [rule('multi', 'contains')])), ['a', 'b', 'c']);
  assert.deepEqual(pass(rows, group('and', [rule('date', 'after')])), ['a', 'b', 'c']);
  assert.deepEqual(pass(rows, group('and', [rule('check', 'equals')])), ['a', 'b', 'c']);
  // Next to a finished rule, the unfinished one adds nothing and takes nothing away.
  assert.deepEqual(pass(rows, group('and', [rule('num', 'gt', 3), rule('title', 'contains')])), ['b']);
  assert.deepEqual(pass(rows, group('or', [rule('num', 'gt', 3), rule('title', 'contains')])), ['a', 'b', 'c']);
});

test('matchesFilter: number comparisons', () => {
  const rows = [row('low', { num: 1 }), row('mid', { num: 5 }), row('high', { num: 10 }), row('zero', { num: 0 }), row('none')];
  assert.deepEqual(pass(rows, group('and', [rule('num', 'equals', 5)])), ['mid']);
  assert.deepEqual(pass(rows, group('and', [rule('num', 'equals', 0)])), ['zero']);
  assert.deepEqual(pass(rows, group('and', [rule('num', 'not_equals', 5)])), ['low', 'high', 'zero', 'none']);
  assert.deepEqual(pass(rows, group('and', [rule('num', 'gt', 5)])), ['high']);
  assert.deepEqual(pass(rows, group('and', [rule('num', 'gte', 5)])), ['mid', 'high']);
  assert.deepEqual(pass(rows, group('and', [rule('num', 'lt', 5)])), ['low', 'zero']);
  assert.deepEqual(pass(rows, group('and', [rule('num', 'lte', 5)])), ['low', 'mid', 'zero']);
  assert.deepEqual(pass(rows, group('and', [rule('num', 'is_empty')])), ['none']);
  assert.deepEqual(pass(rows, group('and', [rule('num', 'is_not_empty')])), ['low', 'mid', 'high', 'zero']);
  assert.deepEqual(pass(rows, group('and', [rule('num', 'gte', 1), rule('num', 'lt', 10)])), ['low', 'mid']);
});

test('matchesFilter: select and status take a list of ids', () => {
  const rows = [row('r', { sel: 'o1', status: 's1' }), row('b', { sel: 'o2', status: 's3' }), row('g', { sel: 'o3' }), row('n')];
  assert.deepEqual(pass(rows, group('and', [rule('sel', 'equals', ['o1', 'o2'])])), ['r', 'b']);
  assert.deepEqual(pass(rows, group('and', [rule('sel', 'not_equals', ['o1', 'o2'])])), ['g', 'n']);
  assert.deepEqual(pass(rows, group('and', [rule('sel', 'is_empty')])), ['n']);
  assert.deepEqual(pass(rows, group('and', [rule('sel', 'is_not_empty')])), ['r', 'b', 'g']);
  assert.deepEqual(pass(rows, group('and', [rule('status', 'equals', ['s3'])])), ['b']);
  assert.deepEqual(pass(rows, group('and', [rule('status', 'not_equals', ['s3'])])), ['r', 'g', 'n']);
});

test('matchesFilter: multi_select contains means any, not_contains means none', () => {
  const rows = [row('a', { multi: ['o1', 'o2'] }), row('b', { multi: ['o3'] }), row('c', { multi: ['o2'] }), row('d')];
  assert.deepEqual(pass(rows, group('and', [rule('multi', 'contains', ['o2'])])), ['a', 'c']);
  assert.deepEqual(pass(rows, group('and', [rule('multi', 'contains', ['o1', 'o3'])])), ['a', 'b']);
  assert.deepEqual(pass(rows, group('and', [rule('multi', 'not_contains', ['o2'])])), ['b', 'd']);
  assert.deepEqual(pass(rows, group('and', [rule('multi', 'not_contains', ['o1', 'o3'])])), ['c', 'd']);
  assert.deepEqual(pass(rows, group('and', [rule('multi', 'is_empty')])), ['d']);
  assert.deepEqual(pass(rows, group('and', [rule('multi', 'is_not_empty')])), ['a', 'b', 'c']);
});

test('matchesFilter: checkbox, where unchecked is false', () => {
  const rows = [row('yes', { check: true }), row('no')];
  assert.deepEqual(pass(rows, group('and', [rule('check', 'equals', true)])), ['yes']);
  assert.deepEqual(pass(rows, group('and', [rule('check', 'equals', false)])), ['no']);
  assert.deepEqual(pass(rows, group('and', [rule('check', 'not_equals', true)])), ['no']);
  assert.deepEqual(pass(rows, group('and', [rule('check', 'not_equals', false)])), ['yes']);
});

test('matchesFilter: files only offer empty and not empty', () => {
  const rows = [row('with', { files: [{ fileId: 'f', name: 'n' }] }), row('without')];
  assert.deepEqual(pass(rows, group('and', [rule('files', 'is_empty')])), ['without']);
  assert.deepEqual(pass(rows, group('and', [rule('files', 'is_not_empty')])), ['with']);
});

test('matchesFilter: AND needs every rule, OR needs one', () => {
  const rows = [row('a', { num: 1, check: true }), row('b', { num: 9, check: true }), row('c', { num: 9 })];
  assert.deepEqual(pass(rows, group('and', [rule('num', 'gt', 5), rule('check', 'equals', true)])), ['b']);
  assert.deepEqual(pass(rows, group('or', [rule('num', 'gt', 5), rule('check', 'equals', true)])), ['a', 'b', 'c']);
  assert.deepEqual(pass(rows, group('or', [rule('num', 'lt', 5), rule('title', 'equals', 'c')])), ['a', 'c']);
});

test('matchesFilter: a nested OR inside an AND, and an empty nested group is ignored', () => {
  const rows = [
    row('red big', { sel: 'o1', num: 10 }),
    row('blue big', { sel: 'o2', num: 10 }),
    row('green big', { sel: 'o3', num: 10 }),
    row('red small', { sel: 'o1', num: 1 }),
    row('blue small', { sel: 'o2', num: 1 }),
  ];
  const filter = group('and', [
    rule('num', 'gt', 5),
    group('or', [rule('sel', 'equals', ['o1']), rule('sel', 'equals', ['o2'])]),
  ]);
  assert.deepEqual(pass(rows, filter), ['red big', 'blue big']);
  const withEmpty = group('and', [rule('num', 'gt', 5), group('or', [])]);
  assert.deepEqual(pass(rows, withEmpty), ['red big', 'blue big', 'green big']);
  const orOfAnds = group('or', [
    group('and', [rule('sel', 'equals', ['o1']), rule('num', 'lt', 5)]),
    group('and', [rule('sel', 'equals', ['o3']), rule('num', 'gt', 5)]),
  ]);
  assert.deepEqual(pass(rows, orOfAnds), ['green big', 'red small']);
  const deepest = group('and', [group('or', [group('and', [rule('num', 'gt', 5), rule('sel', 'equals', ['o2'])])])]);
  assert.deepEqual(pass(rows, deepest), ['blue big']);
});

test('matchesFilter: a rule on a property that no longer exists matches', () => {
  const rows = [row('a')];
  assert.deepEqual(pass(rows, group('and', [rule('ghost', 'equals', 'x')])), ['a']);
});

test('matchesFilter: date equals, before, after and the or-equal forms (local days)', () => {
  const rows = [
    row('d1', { date: day('2026-11-29') }),
    row('d2', { date: day('2026-11-30') }),
    row('d3', { date: { start: '2026-11-30T23:59', end: null } }),
    row('d4', { date: day('2026-12-01') }),
    row('range', { date: { start: '2026-11-25', end: '2026-12-05' } }),
    row('none'),
  ];
  assert.deepEqual(pass(rows, group('and', [rule('date', 'equals', exact('2026-11-30'))])), ['d2', 'd3']);
  assert.deepEqual(pass(rows, group('and', [rule('date', 'before', exact('2026-11-30'))])), ['d1', 'range']);
  assert.deepEqual(pass(rows, group('and', [rule('date', 'after', exact('2026-11-30'))])), ['d4']);
  assert.deepEqual(pass(rows, group('and', [rule('date', 'on_or_before', exact('2026-11-30'))])), ['d1', 'd2', 'd3', 'range']);
  assert.deepEqual(pass(rows, group('and', [rule('date', 'on_or_after', exact('2026-11-30'))])), ['d2', 'd3', 'd4']);
  assert.deepEqual(pass(rows, group('and', [rule('date', 'is_empty')])), ['none']);
  assert.deepEqual(pass(rows, group('and', [rule('date', 'is_not_empty')])), ['d1', 'd2', 'd3', 'd4', 'range']);
  assert.deepEqual(pass(rows, group('and', [rule('date', 'equals', exact('2026-11-25'))])), ['range']); // only the start counts
});

test('matchesFilter: relative values resolve against now', () => {
  const rows = [
    row('yesterday', { date: day('2026-11-29') }),
    row('today', { date: day('2026-11-30') }),
    row('tomorrow', { date: day('2026-12-01') }),
    row('week ago', { date: day('2026-11-23') }),
    row('week ahead', { date: day('2026-12-07') }),
    row('month ago', { date: day('2026-10-30') }),
    row('month ahead', { date: day('2026-12-30') }),
  ];
  const eq = (r: string) => pass(rows, group('and', [rule('date', 'equals', rel(r))]));
  assert.deepEqual(eq('today'), ['today']);
  assert.deepEqual(eq('tomorrow'), ['tomorrow']);
  assert.deepEqual(eq('yesterday'), ['yesterday']);
  assert.deepEqual(eq('one_week_ago'), ['week ago']);
  assert.deepEqual(eq('one_week_from_now'), ['week ahead']);
  assert.deepEqual(eq('one_month_ago'), ['month ago']);
  assert.deepEqual(eq('one_month_from_now'), ['month ahead']);
  assert.deepEqual(pass(rows, group('and', [rule('date', 'before', rel('today'))])), ['yesterday', 'week ago', 'month ago']);
  assert.deepEqual(pass(rows, group('and', [rule('date', 'after', rel('today'))])), ['tomorrow', 'week ahead', 'month ahead']);
});

test('matchesFilter: one_month_ago clamps to the end of a shorter month', () => {
  const rows = [row('feb27', { date: day('2026-02-27') }), row('feb28', { date: day('2026-02-28') }), row('mar01', { date: day('2026-03-01') })];
  const march31 = new Date(2026, 2, 31, 12, 0);
  assert.deepEqual(pass(rows, group('and', [rule('date', 'equals', rel('one_month_ago'))]), march31), ['feb28']);
  assert.deepEqual(pass(rows, group('and', [rule('date', 'after', rel('one_month_ago'))]), march31), ['mar01']);
  const leap = [row('feb28', { date: day('2024-02-28') }), row('feb29', { date: day('2024-02-29') })];
  const leapNow = new Date(2024, 2, 31, 12, 0);
  assert.deepEqual(pass(leap, group('and', [rule('date', 'equals', rel('one_month_ago'))]), leapNow), ['feb29']);
  const jan31 = new Date(2026, 0, 31, 8, 0);
  const ahead = [row('feb28', { date: day('2026-02-28') }), row('mar03', { date: day('2026-03-03') })];
  assert.deepEqual(pass(ahead, group('and', [rule('date', 'equals', rel('one_month_from_now'))]), jan31), ['feb28']);
  const dec31 = new Date(2026, 11, 31, 8, 0);
  const nov30 = [row('nov30', { date: day('2026-11-30') })];
  assert.deepEqual(pass(nov30, group('and', [rule('date', 'equals', rel('one_month_ago'))]), dec31), ['nov30']);
});

test('matchesFilter: past_week includes today and seven days back, nothing else', () => {
  const rows = [
    row('22nd', { date: day('2026-11-22') }),
    row('23rd', { date: day('2026-11-23') }),
    row('today', { date: day('2026-11-30') }),
    row('tomorrow', { date: day('2026-12-01') }),
    row('none'),
  ];
  assert.deepEqual(pass(rows, group('and', [rule('date', 'past_week')])), ['23rd', 'today']);
});

test('matchesFilter: past_month and past_year edges', () => {
  const rows = [
    row('oct29', { date: day('2026-10-29') }),
    row('oct30', { date: day('2026-10-30') }),
    row('today', { date: day('2026-11-30') }),
    row('next', { date: day('2026-12-01') }),
    row('y-1d', { date: day('2025-11-29') }),
    row('y', { date: day('2025-11-30') }),
  ];
  assert.deepEqual(pass(rows, group('and', [rule('date', 'past_month')])), ['oct30', 'today']);
  assert.deepEqual(pass(rows, group('and', [rule('date', 'past_year')])), ['oct29', 'oct30', 'today', 'y']);
  const leapDay = new Date(2028, 1, 29, 12, 0);
  const l = [row('a', { date: day('2027-02-27') }), row('b', { date: day('2027-02-28') })];
  assert.deepEqual(pass(l, group('and', [rule('date', 'past_year')]), leapDay), ['b']);
});

test('matchesFilter: next_week, next_month, next_year edges', () => {
  const rows = [
    row('yesterday', { date: day('2026-11-29') }),
    row('today', { date: day('2026-11-30') }),
    row('d7', { date: day('2026-12-07') }),
    row('d8', { date: day('2026-12-08') }),
    row('m1', { date: day('2026-12-30') }),
    row('m1+1', { date: day('2026-12-31') }),
    row('y1', { date: day('2027-11-30') }),
    row('y1+1', { date: day('2027-12-01') }),
  ];
  assert.deepEqual(pass(rows, group('and', [rule('date', 'next_week')])), ['today', 'd7']);
  assert.deepEqual(pass(rows, group('and', [rule('date', 'next_month')])), ['today', 'd7', 'd8', 'm1']);
  assert.deepEqual(pass(rows, group('and', [rule('date', 'next_year')])), ['today', 'd7', 'd8', 'm1', 'm1+1', 'y1']);
});

test('matchesFilter: this_week runs Monday to Sunday', () => {
  const rows = [
    row('sun-before', { date: day('2026-11-29') }),
    row('mon', { date: day('2026-11-30') }),
    row('wed', { date: day('2026-12-02') }),
    row('sun', { date: day('2026-12-06') }),
    row('mon-after', { date: day('2026-12-07') }),
  ];
  const filter = group('and', [rule('date', 'this_week')]);
  assert.deepEqual(pass(rows, filter, NOW), ['mon', 'wed', 'sun']); // now is a Monday
  assert.deepEqual(pass(rows, filter, new Date(2026, 11, 6, 23, 0)), ['mon', 'wed', 'sun']); // now is the Sunday
  assert.deepEqual(pass(rows, filter, new Date(2026, 11, 7, 0, 0)), ['mon-after']); // the next Monday
  assert.deepEqual(pass(rows, filter, new Date(2026, 11, 2, 12, 0)), ['mon', 'wed', 'sun']); // midweek
});

test('matchesFilter: created and edited times compare on the local day', () => {
  const late = new Date(2026, 10, 30, 23, 30).toISOString();
  const early = new Date(2026, 10, 30, 0, 10).toISOString();
  const other = new Date(2026, 10, 29, 12, 0).toISOString();
  const rows = [row('late', {}, { createdAt: late, updatedAt: other }), row('early', {}, { createdAt: early, updatedAt: late }), row('other', {}, { createdAt: other, updatedAt: other })];
  assert.deepEqual(pass(rows, group('and', [rule('created', 'equals', exact('2026-11-30'))])), ['late', 'early']);
  assert.deepEqual(pass(rows, group('and', [rule('created', 'equals', rel('today'))])), ['late', 'early']);
  assert.deepEqual(pass(rows, group('and', [rule('created', 'before', rel('today'))])), ['other']);
  assert.deepEqual(pass(rows, group('and', [rule('edited', 'equals', rel('today'))])), ['early']);
  assert.deepEqual(pass(rows, group('and', [rule('created', 'past_week')])), ['late', 'early', 'other']);
});

test('matchesFilter: date rules with no usable value are ignored; bad relative names too', () => {
  const rows = [row('a', { date: day('2026-11-30') }), row('b')];
  assert.deepEqual(pass(rows, group('and', [rule('date', 'equals', { kind: 'exact', date: 'soon' })])), ['a', 'b']);
  assert.deepEqual(pass(rows, group('and', [rule('date', 'equals', rel('next_blue_moon'))])), ['a', 'b']);
  assert.deepEqual(pass(rows, group('and', [rule('date', 'equals', 'today')])), ['a', 'b']);
});

// ---------- sortRows ----------

const sortBy = (rows: RowData[], ...sorts: Array<[string, 'ascending' | 'descending']>) =>
  ids(sortRows(rows, sorts.map(([propertyId, direction]) => ({ propertyId, direction })) as SortRule[], MAP));

test('sortRows: returns a new array and leaves the input alone', () => {
  const rows = [row('b'), row('a')];
  const out = sortRows(rows, [{ propertyId: 'title', direction: 'ascending' }], MAP);
  assert.notEqual(out, rows);
  assert.deepEqual(titles(rows), ['b', 'a']);
  assert.deepEqual(titles(out), ['a', 'b']);
});

test('sortRows: with no sorts the order is position, then id', () => {
  const rows = [
    row('third', {}, { position: 'c', id: 'x1' }),
    row('first', {}, { position: 'a', id: 'x2' }),
    row('tie-b', {}, { position: 'b', id: 'x4' }),
    row('tie-a', {}, { position: 'b', id: 'x3' }),
    row('Upper', {}, { position: 'B', id: 'x5' }), // plain string comparison: capitals before lowercase
  ];
  assert.deepEqual(ids(sortRows(rows, [], MAP)), ['Upper', 'first', 'tie-a', 'tie-b', 'third']);
  assert.deepEqual(ids(sortRows(rows, [{ propertyId: 'ghost', direction: 'ascending' }], MAP)), ['Upper', 'first', 'tie-a', 'tie-b', 'third']);
});

test('sortRows: text is natural and ignores case', () => {
  const rows = [row('item 10'), row('Item 2'), row('banana'), row('Apple'), row('item 1'), row('cherry')];
  assert.deepEqual(sortBy(rows, ['title', 'ascending']), ['Apple', 'banana', 'cherry', 'item 1', 'Item 2', 'item 10']);
  assert.deepEqual(sortBy(rows, ['title', 'descending']), ['item 10', 'Item 2', 'item 1', 'cherry', 'banana', 'Apple']);
});

test('sortRows: ties after all sorts fall back to position', () => {
  const rows = [row('same', {}, { position: 'b' }), row('same', {}, { position: 'a' }), row('other', {}, { position: 'c' })];
  const out = sortRows(rows, [{ propertyId: 'title', direction: 'ascending' }], MAP);
  assert.deepEqual(out.map((r) => r.position), ['c', 'a', 'b']);
});

test('sortRows: empty values go last, both directions', () => {
  const rows = [row('none1'), row('two', { num: 2 }), row('none2'), row('one', { num: 1 }), row('three', { num: 3 })];
  assert.deepEqual(sortBy(rows, ['num', 'ascending']), ['one', 'two', 'three', 'none1', 'none2']);
  assert.deepEqual(sortBy(rows, ['num', 'descending']), ['three', 'two', 'one', 'none1', 'none2']);
  const textRows = [row('', {}, { position: 'a' }), row('b', {}, { position: 'b' }), row('a', {}, { position: 'c' })];
  assert.deepEqual(sortBy(textRows, ['title', 'ascending']), ['a', 'b', '']);
  assert.deepEqual(sortBy(textRows, ['title', 'descending']), ['b', 'a', '']);
  const sels = [row('n'), row('red', { sel: 'o1' }), row('blue', { sel: 'o2' })];
  assert.deepEqual(sortBy(sels, ['sel', 'descending']), ['blue', 'red', 'n']);
  const dates = [row('n'), row('late', { date: day('2026-12-01') }), row('early', { date: day('2026-01-01') })];
  assert.deepEqual(sortBy(dates, ['date', 'ascending']), ['early', 'late', 'n']);
  assert.deepEqual(sortBy(dates, ['date', 'descending']), ['late', 'early', 'n']);
});

test('sortRows: numbers compare as numbers', () => {
  const rows = [row('ten', { num: 10 }), row('nine', { num: 9 }), row('neg', { num: -4 }), row('zero', { num: 0 }), row('dec', { num: 9.5 })];
  assert.deepEqual(sortBy(rows, ['num', 'ascending']), ['neg', 'zero', 'nine', 'dec', 'ten']);
  const uids = [row('b', { uid: 12 }), row('a', { uid: 3 })];
  assert.deepEqual(sortBy(uids, ['uid', 'ascending']), ['a', 'b']);
});

test('sortRows: select by option order, or by name when alphabetical', () => {
  const rows = [row('green', { sel: 'o3' }), row('red', { sel: 'o1' }), row('blue', { sel: 'o2' })];
  assert.deepEqual(sortBy(rows, ['sel', 'ascending']), ['red', 'blue', 'green']);
  assert.deepEqual(sortBy(rows, ['sel', 'descending']), ['green', 'blue', 'red']);
  const alpha = prop('sel', 'select', { ...SELECT_CFG, sort: 'alphabetical' });
  const out = sortRows(rows, [{ propertyId: 'sel', direction: 'ascending' }], new Map([['sel', alpha]]));
  assert.deepEqual(ids(out), ['blue', 'green', 'red']);
});

test('sortRows: multi_select compares the lists element by element', () => {
  const rows = [
    row('o2', { multi: ['o2'] }),
    row('o1o3', { multi: ['o1', 'o3'] }),
    row('o1', { multi: ['o1'] }),
    row('o1o2', { multi: ['o1', 'o2'] }),
    row('none'),
    row('o3o1', { multi: ['o3', 'o1'] }),
  ];
  assert.deepEqual(sortBy(rows, ['multi', 'ascending']), ['o1', 'o1o2', 'o1o3', 'o2', 'o3o1', 'none']);
  assert.deepEqual(sortBy(rows, ['multi', 'descending']), ['o3o1', 'o2', 'o1o3', 'o1o2', 'o1', 'none']);
  const alpha = prop('multi', 'multi_select', { ...SELECT_CFG, sort: 'alphabetical' });
  const out = sortRows(rows, [{ propertyId: 'multi', direction: 'ascending' }], new Map([['multi', alpha]]));
  // By name: Blue (o2) < Green (o3) < Red (o1)
  assert.deepEqual(ids(out), ['o2', 'o3o1', 'o1', 'o1o2', 'o1o3', 'none']);
});

test('sortRows: status by group first, then by option order', () => {
  const rows = [
    row('finished', { status: 's3' }),
    row('working', { status: 's2' }),
    row('soon', { status: 's4' }),
    row('later', { status: 's1' }),
    row('none'),
  ];
  // todo group (Later, Soon), then in progress, then complete.
  assert.deepEqual(sortBy(rows, ['status', 'ascending']), ['later', 'soon', 'working', 'finished', 'none']);
  assert.deepEqual(sortBy(rows, ['status', 'descending']), ['finished', 'working', 'soon', 'later', 'none']);
  // Option order alone would put Soon (index 3) after Finished (index 2); the group puts it first.
  const reordered = prop('status', 'status', {
    options: [
      { id: 's3', name: 'Finished', group: 'complete' },
      { id: 's1', name: 'Later', group: 'todo' },
      { id: 's2', name: 'Working', group: 'in_progress' },
    ],
  });
  const out = sortRows(rows.filter((r) => r.title !== 'soon' && r.title !== 'none'), [{ propertyId: 'status', direction: 'ascending' }], new Map([['status', reordered]]));
  assert.deepEqual(ids(out), ['later', 'working', 'finished']);
});

test('sortRows: checkbox puts unchecked before checked and has no empties', () => {
  const rows = [row('on1', { check: true }), row('off1'), row('on2', { check: true }), row('off2')];
  assert.deepEqual(sortBy(rows, ['check', 'ascending']), ['off1', 'off2', 'on1', 'on2']);
  assert.deepEqual(sortBy(rows, ['check', 'descending']), ['on1', 'on2', 'off1', 'off2']);
});

test('sortRows: dates by start, then end; created and edited by their ISO text; files by count', () => {
  const rows = [
    row('b-open', { date: day('2026-11-02') }),
    row('b-long', { date: { start: '2026-11-02', end: '2026-11-09' } }),
    row('a', { date: day('2026-11-01') }),
    row('b-short', { date: { start: '2026-11-02', end: '2026-11-03' } }),
    row('timed', { date: { start: '2026-11-02T08:00', end: null } }),
  ];
  assert.deepEqual(sortBy(rows, ['date', 'ascending']), ['a', 'b-open', 'b-short', 'b-long', 'timed']);
  const times = [row('new', {}, { createdAt: '2026-05-01T00:00:00.000Z' }), row('old', {}, { createdAt: '2025-05-01T00:00:00.000Z' })];
  assert.deepEqual(sortBy(times, ['created', 'ascending']), ['old', 'new']);
  assert.deepEqual(sortBy(times, ['created', 'descending']), ['new', 'old']);
  const edits = [row('x', {}, { updatedAt: '2026-05-01T00:00:00.000Z' }), row('y', {}, { updatedAt: '2025-05-01T00:00:00.000Z' })];
  assert.deepEqual(sortBy(edits, ['edited', 'ascending']), ['y', 'x']);
  const f = (n: number) => Array.from({ length: n }, (_, i) => ({ fileId: `f${i}`, name: `n${i}` }));
  const files = [row('two', { files: f(2) }), row('none'), row('one', { files: f(1) })];
  assert.deepEqual(sortBy(files, ['files', 'ascending']), ['one', 'two', 'none']);
  assert.deepEqual(sortBy(files, ['files', 'descending']), ['two', 'one', 'none']);
});

test('sortRows: a second sort breaks the ties of the first', () => {
  const rows = [
    row('a2', { sel: 'o1', num: 2 }), row('a1', { sel: 'o1', num: 1 }), row('b9', { sel: 'o2', num: 9 }), row('b0', { sel: 'o2', num: 0 }),
  ];
  assert.deepEqual(sortBy(rows, ['sel', 'ascending'], ['num', 'ascending']), ['a1', 'a2', 'b0', 'b9']);
  assert.deepEqual(sortBy(rows, ['sel', 'descending'], ['num', 'descending']), ['b9', 'b0', 'a2', 'a1']);
  assert.deepEqual(sortBy(rows, ['sel', 'ascending'], ['num', 'descending']), ['a2', 'a1', 'b9', 'b0']);
});

// ---------- searchRows ----------

test('searchRows: title and values, ignoring case and accents', () => {
  const rows = [
    row('Café Colombo', { text: text('good coffee') }),
    row('Notes', { text: text('visit the CAFE tomorrow') }),
    row('Plain', { sel: 'o2', multi: ['o1', 'o3'], url: 'https://example.lk' }),
    row('Numbers', { num: 1234.5 }),
    row('Blank'),
  ];
  const find = (q: string) => titles(searchRows(rows, q, ALL));
  assert.deepEqual(find('cafe'), ['Café Colombo', 'Notes']);
  assert.deepEqual(find('CAFÉ'), ['Café Colombo', 'Notes']);
  assert.deepEqual(find('coffee'), ['Café Colombo']);
  assert.deepEqual(find('blue'), ['Plain']);
  assert.deepEqual(find('green'), ['Plain']);
  assert.deepEqual(find('example.lk'), ['Plain']);
  assert.deepEqual(find('1234'), ['Numbers']);
  assert.deepEqual(find('nothing like this'), []);
  assert.deepEqual(find('  cafe  '), ['Café Colombo', 'Notes']);
});

test('searchRows: blank text keeps every row, and the input is not changed', () => {
  const rows = [row('a'), row('b')];
  assert.equal(searchRows(rows, '', ALL).length, 2);
  assert.equal(searchRows(rows, '   ', ALL).length, 2);
  assert.deepEqual(titles(rows), ['a', 'b']);
});

test('searchRows: Sinhala text is found in titles and values', () => {
  const rows = [row('සිංහල පාඩම'), row('Notes', { text: text('ගණිත පොත් ලැයිස්තුව') }), row('English only')];
  assert.deepEqual(titles(searchRows(rows, 'පාඩම', ALL)), ['සිංහල පාඩම']);
  assert.deepEqual(titles(searchRows(rows, 'ගණිත', ALL)), ['Notes']);
  assert.deepEqual(titles(searchRows(rows, 'English', ALL)), ['English only']);
});

test('searchRows: only the properties handed in are searched, and times are left out', () => {
  const rows = [row('x', { text: text('secret') }, { createdAt: '2026-11-30T10:00:00.000Z' })];
  assert.deepEqual(titles(searchRows(rows, 'secret', [TITLE])), []);
  assert.deepEqual(titles(searchRows(rows, 'secret', [TITLE, TEXT])), ['x']);
  assert.deepEqual(titles(searchRows(rows, '2026-11-30', [TITLE, CREATED])), []);
});

// ---------- calculate ----------

const num = (rows: RowData[], calc: Calculation, p: Property = NUM) => calculate(calc, p, rows);

test('calculate: counts', () => {
  const rows = [row('a', { num: 1, text: text('x') }), row('b', { num: 1 }), row('c', { num: 5 }), row('d')];
  assert.deepEqual(num(rows, 'count_all'), { kind: 'number', value: 4 });
  assert.deepEqual(num(rows, 'count_values'), { kind: 'number', value: 3 });
  assert.deepEqual(num(rows, 'count_unique'), { kind: 'number', value: 2 });
  assert.deepEqual(num(rows, 'count_empty'), { kind: 'number', value: 1 });
  assert.deepEqual(num(rows, 'count_not_empty'), { kind: 'number', value: 3 });
  assert.deepEqual(num([], 'count_all'), { kind: 'number', value: 0 });
  assert.deepEqual(num([], 'count_values'), { kind: 'number', value: 0 });
  assert.deepEqual(calculate('count_values', TITLE, [row('a'), row('')]), { kind: 'number', value: 1 });
});

test('calculate: multi_select and files count their items', () => {
  const rows = [row('a', { multi: ['o1', 'o2'] }), row('b', { multi: ['o2'] }), row('c', { multi: [] }), row('d')];
  assert.deepEqual(calculate('count_values', MULTI, rows), { kind: 'number', value: 3 });
  assert.deepEqual(calculate('count_unique', MULTI, rows), { kind: 'number', value: 2 });
  assert.deepEqual(calculate('count_empty', MULTI, rows), { kind: 'number', value: 2 });
  const f = (id: string) => ({ fileId: id, name: id });
  const withFiles = [row('a', { files: [f('x'), f('y')] }), row('b', { files: [f('x')] }), row('c')];
  assert.deepEqual(calculate('count_values', FILES, withFiles), { kind: 'number', value: 3 });
  assert.deepEqual(calculate('count_unique', FILES, withFiles), { kind: 'number', value: 2 });
  assert.deepEqual(calculate('count_not_empty', FILES, withFiles), { kind: 'number', value: 2 });
});

test('calculate: count_unique by type', () => {
  const texts = [row('Tea'), row('tea'), row('Coffee'), row('')];
  assert.deepEqual(calculate('count_unique', TITLE, texts), { kind: 'number', value: 2 });
  const sels = [row('a', { sel: 'o1' }), row('b', { sel: 'o1' }), row('c', { sel: 'o2' })];
  assert.deepEqual(calculate('count_unique', SEL, sels), { kind: 'number', value: 2 });
  const dates = [row('a', { date: day('2026-11-01') }), row('b', { date: { start: '2026-11-01', end: '2026-11-05' } }), row('c', { date: day('2026-11-02') })];
  assert.deepEqual(calculate('count_unique', DATE, dates), { kind: 'number', value: 2 });
});

test('calculate: percent empty and not empty, rounded to one decimal', () => {
  const rows = [row('a', { num: 1 }), row('b', { num: 2 }), row('c')];
  assert.deepEqual(num(rows, 'percent_empty'), { kind: 'percent', value: 33.3 });
  assert.deepEqual(num(rows, 'percent_not_empty'), { kind: 'percent', value: 66.7 });
  const half = [row('a', { num: 1 }), row('b')];
  assert.deepEqual(num(half, 'percent_empty'), { kind: 'percent', value: 50 });
  assert.deepEqual(num([row('a', { num: 1 })], 'percent_empty'), { kind: 'percent', value: 0 });
  assert.deepEqual(num([row('a')], 'percent_empty'), { kind: 'percent', value: 100 });
  assert.deepEqual(num([], 'percent_empty'), { kind: 'none' });
  assert.deepEqual(num([], 'percent_not_empty'), { kind: 'none' });
});

test('calculate: sum, average, median, min, max, range', () => {
  const rows = [row('a', { num: 10 }), row('b', { num: 40 }), row('c', { num: 20 }), row('d', { num: 30 }), row('e')];
  assert.deepEqual(num(rows, 'sum'), { kind: 'number', value: 100 });
  assert.deepEqual(num(rows, 'average'), { kind: 'number', value: 25 });
  assert.deepEqual(num(rows, 'median'), { kind: 'number', value: 25 });
  assert.deepEqual(num(rows, 'min'), { kind: 'number', value: 10 });
  assert.deepEqual(num(rows, 'max'), { kind: 'number', value: 40 });
  assert.deepEqual(num(rows, 'range'), { kind: 'number', value: 30 });
  const odd = [row('a', { num: 5 }), row('b', { num: 1 }), row('c', { num: 9 })];
  assert.deepEqual(num(odd, 'median'), { kind: 'number', value: 5 });
  const negatives = [row('a', { num: -5 }), row('b', { num: 5 }), row('c', { num: 0 })];
  assert.deepEqual(num(negatives, 'sum'), { kind: 'number', value: 0 });
  assert.deepEqual(num(negatives, 'min'), { kind: 'number', value: -5 });
  assert.deepEqual(num(negatives, 'range'), { kind: 'number', value: 10 });
  assert.deepEqual(calculate('sum', UID, [row('a', { uid: 1 }), row('b', { uid: 2 })]), { kind: 'number', value: 3 });
});

test('calculate: numeric calculations with no values give none', () => {
  for (const calc of ['sum', 'average', 'median', 'min', 'max', 'range'] as Calculation[]) {
    assert.deepEqual(num([], calc), { kind: 'none' }, calc);
    assert.deepEqual(num([row('a'), row('b')], calc), { kind: 'none' }, calc);
  }
});

test('calculate: earliest, latest and the range of dates', () => {
  const rows = [
    row('a', { date: { start: '2026-11-01', end: '2026-11-05' } }),
    row('b', { date: day('2026-10-28') }),
    row('c', { date: { start: '2026-11-03', end: '2026-11-10' } }),
    row('d'),
  ];
  assert.deepEqual(calculate('earliest_date', DATE, rows), { kind: 'date', value: '2026-10-28' });
  assert.deepEqual(calculate('latest_date', DATE, rows), { kind: 'date', value: '2026-11-10' });
  assert.deepEqual(calculate('date_range', DATE, rows), { kind: 'days', value: 13 });
  assert.deepEqual(calculate('date_range', DATE, [row('a', { date: day('2026-11-01') })]), { kind: 'days', value: 0 });
  assert.deepEqual(calculate('date_range', DATE, [row('a', { date: day('2026-02-27') }), row('b', { date: day('2026-03-02') })]), { kind: 'days', value: 3 });
  for (const calc of ['earliest_date', 'latest_date', 'date_range'] as Calculation[]) {
    assert.deepEqual(calculate(calc, DATE, [row('x')]), { kind: 'none' }, calc);
    assert.deepEqual(calculate(calc, DATE, []), { kind: 'none' }, calc);
  }
  const timed = [row('a', { date: { start: '2026-11-01T09:00', end: null } }), row('b', { date: { start: '2026-11-04T18:00', end: null } })];
  assert.deepEqual(calculate('latest_date', DATE, timed), { kind: 'date', value: '2026-11-04T18:00' });
  assert.deepEqual(calculate('date_range', DATE, timed), { kind: 'days', value: 3 });
});

test('calculate: earliest and latest of created times give the ISO text', () => {
  const rows = [row('a', {}, { createdAt: '2026-05-01T10:00:00.000Z' }), row('b', {}, { createdAt: '2026-03-01T10:00:00.000Z' })];
  assert.deepEqual(calculate('earliest_date', CREATED, rows), { kind: 'date', value: '2026-03-01T10:00:00.000Z' });
  assert.deepEqual(calculate('latest_date', CREATED, rows), { kind: 'date', value: '2026-05-01T10:00:00.000Z' });
  const span = calculate('date_range', CREATED, rows);
  assert.equal(span.kind, 'days');
  assert.ok(span.kind === 'days' && span.value >= 60 && span.value <= 62);
});

test('calculate: checkbox counts and percents', () => {
  const rows = [row('a', { check: true }), row('b', { check: true }), row('c'), row('d')];
  assert.deepEqual(calculate('checked', CHECK, rows), { kind: 'number', value: 2 });
  assert.deepEqual(calculate('unchecked', CHECK, rows), { kind: 'number', value: 2 });
  assert.deepEqual(calculate('percent_checked', CHECK, rows), { kind: 'percent', value: 50 });
  assert.deepEqual(calculate('percent_unchecked', CHECK, rows), { kind: 'percent', value: 50 });
  assert.deepEqual(calculate('count_all', CHECK, rows), { kind: 'number', value: 4 });
  assert.deepEqual(calculate('percent_checked', CHECK, [row('a', { check: true }), row('b'), row('c')]), { kind: 'percent', value: 33.3 });
  assert.deepEqual(calculate('percent_checked', CHECK, []), { kind: 'none' });
  assert.deepEqual(calculate('checked', CHECK, []), { kind: 'number', value: 0 });
});

test('calculate: a calculation the type does not offer gives none', () => {
  const rows = [row('a', { check: true, num: 1 })];
  assert.deepEqual(calculate('count_values', CHECK, rows), { kind: 'none' });
  assert.deepEqual(calculate('sum', CHECK, rows), { kind: 'none' });
  assert.deepEqual(calculate('sum', TEXT, rows), { kind: 'none' });
  assert.deepEqual(calculate('checked', NUM, rows), { kind: 'none' });
  assert.deepEqual(calculate('earliest_date', NUM, rows), { kind: 'none' });
});

// ---------- defaultsFromFilter ----------

test('defaultsFromFilter: only an AND root gives values', () => {
  assert.deepEqual(defaultsFromFilter(null, MAP), { values: {} });
  assert.deepEqual(defaultsFromFilter(group('or', [rule('title', 'equals', 'x')]), MAP), { values: {} });
  assert.deepEqual(defaultsFromFilter(group('and', []), MAP), { values: {} });
});

test('defaultsFromFilter: each type', () => {
  const out = defaultsFromFilter(
    group('and', [
      rule('title', 'equals', 'Weekly review'),
      rule('text', 'equals', 'plain words'),
      rule('url', 'equals', 'https://x.lk'),
      rule('num', 'equals', 7),
      rule('sel', 'equals', ['o2', 'o3']),
      rule('status', 'equals', ['s2']),
      rule('multi', 'contains', ['o1', 'o3']),
      rule('check', 'equals', true),
      rule('date', 'equals', exact('2026-12-24')),
    ]),
    MAP,
  );
  assert.equal(out.title, 'Weekly review');
  assert.deepEqual(out.values, {
    text: 'plain words',
    url: 'https://x.lk',
    num: 7,
    sel: 'o2',
    status: 's2',
    multi: ['o1', 'o3'],
    check: true,
    date: { start: '2026-12-24', end: null },
  });
});

test('defaultsFromFilter: not_equals false on a checkbox gives true', () => {
  assert.deepEqual(defaultsFromFilter(group('and', [rule('check', 'not_equals', false)]), MAP).values, { check: true });
  assert.deepEqual(defaultsFromFilter(group('and', [rule('check', 'equals', false)]), MAP).values, {});
  assert.deepEqual(defaultsFromFilter(group('and', [rule('check', 'not_equals', true)]), MAP).values, {});
});

test('defaultsFromFilter: skips what it cannot give a value for', () => {
  const out = defaultsFromFilter(
    group('and', [
      rule('title', 'contains', 'x'),
      rule('num', 'gt', 3),
      rule('uid', 'equals', 4),
      rule('sel', 'not_equals', ['o1']),
      rule('multi', 'not_contains', ['o1']),
      rule('date', 'equals', rel('today')),
      rule('date', 'before', exact('2026-12-24')),
      rule('created', 'equals', exact('2026-12-24')),
      rule('url', 'is_empty'),
      rule('text', 'equals'),
      rule('files', 'is_empty'),
      rule('ghost', 'equals', 'z'),
      group('or', [rule('text', 'equals', 'inside a group')]),
    ]),
    MAP,
  );
  assert.deepEqual(out, { values: {} });
});

test('defaultsFromFilter: the first rule on a property wins', () => {
  const out = defaultsFromFilter(group('and', [rule('num', 'equals', 1), rule('num', 'equals', 2), rule('title', 'equals', 'first'), rule('title', 'equals', 'second')]), MAP);
  assert.deepEqual(out.values, { num: 1 });
  assert.equal(out.title, 'first');
  const blocked = defaultsFromFilter(group('and', [rule('num', 'gt', 1), rule('num', 'equals', 2)]), MAP);
  assert.deepEqual(blocked.values, {});
});

test('defaultsFromFilter: a new row made from it shows in the view', () => {
  const filter = group('and', [rule('title', 'equals', 'Fresh'), rule('sel', 'equals', ['o3']), rule('check', 'equals', true), rule('num', 'equals', 4)]);
  const d = defaultsFromFilter(filter, MAP);
  const made = row(d.title ?? '', d.values);
  assert.equal(matchesFilter(made, filter, MAP, NOW), true);
});

// ---------- runQuery ----------

function crowd(): RowData[] {
  return [
    row('Café Colombo', { sel: 'o1', num: 30, check: true }, { position: 'a' }),
    row('Tea Room', { sel: 'o2', num: 10 }, { position: 'b' }),
    row('Cafeteria', { sel: 'o1', num: 20 }, { position: 'c' }),
    row('Bakery', { sel: 'o3', num: 5, check: true }, { position: 'd' }),
    row('Noodle Bar', { sel: 'o1' }, { position: 'e' }),
    row('Cafe Kandy', { sel: 'o2', num: 40 }, { position: 'f' }),
  ];
}
const config = (raw: Record<string, unknown> = {}) => viewConfig(raw, 'table', ALL);

test('runQuery: filter, search and sort together, with totals', () => {
  const rows = crowd();
  const cfg = config({
    filter: group('and', [rule('sel', 'equals', ['o1', 'o2'])]),
    sorts: [{ propertyId: 'num', direction: 'descending' }],
  });
  const out = runQuery(rows, ALL, cfg, { search: 'cafe', now: NOW });
  assert.deepEqual(titles(out.rows), ['Cafe Kandy', 'Café Colombo', 'Cafeteria']);
  assert.equal(out.total, 3);
  assert.equal(out.all, 6);
  const noSearch = runQuery(rows, ALL, cfg, { now: NOW });
  assert.deepEqual(titles(noSearch.rows), ['Cafe Kandy', 'Café Colombo', 'Cafeteria', 'Tea Room', 'Noodle Bar']);
  assert.equal(noSearch.total, 5);
  assert.equal(noSearch.all, 6);
});

test('runQuery: no filter and no sort keeps position order and every row', () => {
  const out = runQuery(crowd(), ALL, config(), { now: NOW });
  assert.deepEqual(titles(out.rows), ['Café Colombo', 'Tea Room', 'Cafeteria', 'Bakery', 'Noodle Bar', 'Cafe Kandy']);
  assert.equal(out.total, 6);
  assert.deepEqual(out.calculations, {});
});

test('runQuery: the limit cuts the rows, not the total or the calculations', () => {
  const rows = Array.from({ length: 120 }, (_, i) => row(`row ${i}`, { num: 1 }, { position: `p${String(i).padStart(3, '0')}` }));
  const cfg = config({ calculations: { num: 'sum' } });
  const dflt = runQuery(rows, ALL, cfg, { now: NOW });
  assert.equal(dflt.rows.length, 50);
  assert.equal(dflt.total, 120);
  assert.deepEqual(dflt.calculations.num, { kind: 'number', value: 120 });
  assert.equal(runQuery(rows, ALL, config({ loadLimit: 10 }), { now: NOW }).rows.length, 10);
  assert.equal(runQuery(rows, ALL, config({ loadLimit: 100 }), { now: NOW }).rows.length, 100);
  assert.equal(runQuery(rows, ALL, cfg, { now: NOW, limit: 7 }).rows.length, 7);
  assert.equal(runQuery(rows, ALL, cfg, { now: NOW, limit: 0 }).rows.length, 120);
  assert.equal(runQuery(rows, ALL, cfg, { now: NOW, limit: 500 }).rows.length, 120);
  assert.deepEqual(titles(runQuery(rows, ALL, cfg, { now: NOW, limit: 3 }).rows), ['row 0', 'row 1', 'row 2']);
});

test('runQuery: calculations cover all matching rows', () => {
  const cfg = config({
    filter: group('and', [rule('sel', 'equals', ['o1'])]),
    calculations: { num: 'sum', check: 'checked', sel: 'count_values', title: 'count_all', date: 'earliest_date' },
  });
  const out = runQuery(crowd(), ALL, cfg, { now: NOW, limit: 1 });
  assert.equal(out.rows.length, 1);
  assert.equal(out.total, 3);
  assert.deepEqual(out.calculations.num, { kind: 'number', value: 50 });
  assert.deepEqual(out.calculations.check, { kind: 'number', value: 1 });
  assert.deepEqual(out.calculations.sel, { kind: 'number', value: 3 });
  assert.deepEqual(out.calculations.title, { kind: 'number', value: 3 });
  assert.deepEqual(out.calculations.date, { kind: 'none' });
});

test('runQuery: a calculation on a property that is gone is left out', () => {
  const cfg = { ...config(), calculations: { ghost: 'count_all' as Calculation, num: 'max' as Calculation } };
  const out = runQuery(crowd(), ALL, cfg, { now: NOW });
  assert.deepEqual(Object.keys(out.calculations), ['num']);
  assert.deepEqual(out.calculations.num, { kind: 'number', value: 40 });
});

test('runQuery: search runs after the filter, so it only narrows the filtered rows', () => {
  const cfg = config({ filter: group('and', [rule('check', 'equals', true)]) });
  const out = runQuery(crowd(), ALL, cfg, { search: 'bakery', now: NOW });
  assert.deepEqual(titles(out.rows), ['Bakery']);
  assert.equal(out.total, 1);
  assert.equal(out.all, 6);
  const none = runQuery(crowd(), ALL, cfg, { search: 'noodle', now: NOW });
  assert.deepEqual(none.rows, []);
  assert.equal(none.total, 0);
  assert.equal(none.all, 6);
});

test('runQuery: an empty source gives an empty answer', () => {
  const out = runQuery([], ALL, config({ calculations: { num: 'sum', title: 'count_all' } }), { now: NOW });
  assert.deepEqual(out.rows, []);
  assert.equal(out.total, 0);
  assert.equal(out.all, 0);
  assert.deepEqual(out.calculations.num, { kind: 'none' });
  assert.deepEqual(out.calculations.title, { kind: 'number', value: 0 });
});

test('runQuery: does not change the rows it was given', () => {
  const rows = crowd();
  const before = titles(rows);
  runQuery(rows, ALL, config({ sorts: [{ propertyId: 'title', direction: 'descending' }] }), { now: NOW });
  assert.deepEqual(titles(rows), before);
});

test('runQuery: relative date filters follow the now it is given', () => {
  const rows = [row('old', { date: day('2026-01-01') }), row('recent', { date: day('2026-11-27') })];
  const cfg = config({ filter: group('and', [rule('date', 'past_week')]) });
  assert.deepEqual(titles(runQuery(rows, ALL, cfg, { now: NOW }).rows), ['recent']);
  assert.deepEqual(titles(runQuery(rows, ALL, cfg, { now: new Date(2026, 0, 3, 8, 0) }).rows), ['old']);
});
