import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  convertValues,
  countLost,
  defaultConfig,
  isDateString,
  nextColour,
  normaliseConfig,
  normaliseValue,
  plainText,
} from './propertyTypes.ts';
import { isDataError } from './errors.ts';
import { isId } from './ids.ts';
import { COMPUTED_TYPES, OPTION_COLOURS, PROPERTY_TYPES } from './dbtypes.ts';
import type { PropertyType } from './dbtypes.ts';
import type { InlineNode } from './types.ts';

type Cfg = Record<string, unknown>;
type Opt = { id: string; name: string; colour: string; group?: string };

const refuses = (fn: () => unknown, pattern?: RegExp) =>
  assert.throws(fn, (err: unknown) => isDataError(err, 'invalid') && (pattern === undefined || pattern.test((err as Error).message)));

const t = (text: string): InlineNode => ({ type: 'text', text });

const selectConfig: Cfg = {
  options: [
    { id: 'o1', name: 'Red', colour: 'red' },
    { id: 'o2', name: 'Blue', colour: 'blue' },
    { id: 'o3', name: 'Green', colour: 'green' },
  ],
  sort: 'manual',
};
const statusConfig: Cfg = {
  options: [
    { id: 's1', name: 'Later', colour: 'default', group: 'todo' },
    { id: 's2', name: 'Working', colour: 'blue', group: 'in_progress' },
    { id: 's3', name: 'Finished', colour: 'green', group: 'complete' },
  ],
};

test('defaultConfig: every type has the settings the contract lists', () => {
  assert.deepEqual(defaultConfig('number'), { format: 'number', decimals: null, showAs: 'number', colour: 'green', divideBy: 100, showNumber: true });
  assert.deepEqual(defaultConfig('select'), { options: [], sort: 'manual' });
  assert.deepEqual(defaultConfig('multi_select'), { options: [], sort: 'manual' });
  assert.deepEqual(defaultConfig('date'), { dateFormat: 'full', timeFormat: '12_hour' });
  assert.deepEqual(defaultConfig('created_time'), { dateFormat: 'full', timeFormat: '12_hour' });
  assert.deepEqual(defaultConfig('last_edited_time'), { dateFormat: 'full', timeFormat: '12_hour' });
  assert.deepEqual(defaultConfig('unique_id'), { prefix: '', next: 1 });
  for (const type of ['title', 'text', 'checkbox', 'url', 'email', 'phone', 'files'] as PropertyType[]) {
    assert.deepEqual(defaultConfig(type), {}, type);
  }
});

test('defaultConfig: status has three options in three groups, with fresh ids each time', () => {
  const a = defaultConfig('status').options as Opt[];
  const b = defaultConfig('status').options as Opt[];
  assert.deepEqual(a.map((o) => [o.name, o.group, o.colour]), [
    ['Not started', 'todo', 'default'],
    ['In progress', 'in_progress', 'blue'],
    ['Done', 'complete', 'green'],
  ]);
  assert.ok(a.every((o) => isId(o.id)));
  assert.notEqual(a[0].id, b[0].id);
  assert.equal(new Set(a.map((o) => o.id)).size, 3);
});

test('defaultConfig: every default passes its own normaliseConfig unchanged in shape', () => {
  for (const type of PROPERTY_TYPES) {
    const d = defaultConfig(type);
    assert.deepEqual(Object.keys(normaliseConfig(type, d)).sort(), Object.keys(d).sort(), type);
  }
});

test('nextColour: cycles through the colours except default', () => {
  const colours = OPTION_COLOURS.filter((c) => c !== 'default');
  assert.equal(nextColour([]), 'gray');
  assert.equal(nextColour([{ colour: 'gray' }]), 'brown');
  assert.equal(nextColour([{ colour: 'x' }, { colour: 'x' }]), 'orange');
  const many = Array.from({ length: colours.length }, () => ({ colour: 'x' }));
  assert.equal(nextColour(many), 'gray');
  assert.equal(nextColour([...many, { colour: 'x' }]), 'brown');
  for (let i = 0; i < 30; i += 1) assert.notEqual(nextColour(Array.from({ length: i }, () => ({ colour: 'x' }))), 'default');
});

test('normaliseConfig: options are trimmed, coloured, given ids, and unknown keys dropped', () => {
  const out = normaliseConfig('select', {
    options: [{ name: '  Alpha  ', colour: 'nonsense' }, { id: 'keep-me', name: 'Beta', colour: 'pink' }],
    sort: 'whatever',
    stray: 1,
  });
  const options = out.options as Opt[];
  assert.deepEqual(Object.keys(out).sort(), ['options', 'sort']);
  assert.equal(out.sort, 'manual');
  assert.equal(options[0].name, 'Alpha');
  assert.equal(options[0].colour, 'default');
  assert.ok(isId(options[0].id));
  assert.deepEqual(options[1], { id: 'keep-me', name: 'Beta', colour: 'pink' });
  assert.equal(normaliseConfig('multi_select', { options: [], sort: 'alphabetical' }).sort, 'alphabetical');
  assert.deepEqual(normaliseConfig('select', undefined), { options: [], sort: 'manual' });
  assert.deepEqual(normaliseConfig('select', 'garbage'), { options: [], sort: 'manual' });
});

test('normaliseConfig: refuses duplicate option names (ignoring case), commas, empty and long names', () => {
  refuses(() => normaliseConfig('select', { options: [{ name: 'Red' }, { name: ' red ' }] }), /two options/);
  refuses(() => normaliseConfig('multi_select', { options: [{ name: 'A' }, { name: 'a' }] }));
  refuses(() => normaliseConfig('select', { options: [{ name: 'a, b' }] }), /comma/);
  refuses(() => normaliseConfig('select', { options: [{ name: '   ' }] }), /empty/);
  refuses(() => normaliseConfig('select', { options: [{ name: 'x'.repeat(101) }] }), /100/);
  assert.doesNotThrow(() => normaliseConfig('select', { options: [{ name: 'x'.repeat(100) }] }));
  refuses(() => normaliseConfig('select', { options: [{ name: 5 }] }));
  refuses(() => normaliseConfig('select', { options: 'nope' }));
  refuses(() => normaliseConfig('select', { options: [{ id: 'a', name: 'One' }, { id: 'a', name: 'Two' }] }));
  // Accents count as different letters, so these two are allowed.
  assert.doesNotThrow(() => normaliseConfig('select', { options: [{ name: 'Cafe' }, { name: 'Café' }] }));
});

test('normaliseConfig: status needs a valid group, and at least one option', () => {
  const out = normaliseConfig('status', { options: [{ name: 'A' }, { name: 'B', group: 'complete' }, { name: 'C', group: 'bogus' }] });
  assert.deepEqual((out.options as Opt[]).map((o) => o.group), ['todo', 'complete', 'todo']);
  refuses(() => normaliseConfig('status', { options: [] }), /at least one/);
  const filled = normaliseConfig('status', {});
  assert.equal((filled.options as Opt[]).length, 3);
  refuses(() => normaliseConfig('status', { options: [{ name: 'A' }, { name: 'a' }] }));
});

test('normaliseConfig: number settings are checked and defaulted', () => {
  assert.deepEqual(normaliseConfig('number', {}), defaultConfig('number'));
  const out = normaliseConfig('number', { format: 'euro', decimals: 2, showAs: 'bar', colour: 'red', divideBy: 50, showNumber: false, junk: 1 });
  assert.deepEqual(out, { format: 'euro', decimals: 2, showAs: 'bar', colour: 'red', divideBy: 50, showNumber: false });
  assert.equal(normaliseConfig('number', { format: 'not_a_format' }).format, 'number');
  assert.equal(normaliseConfig('number', { showAs: 'sparkle' }).showAs, 'number');
  assert.equal(normaliseConfig('number', { colour: 'purple-ish' }).colour, 'green');
  assert.equal(normaliseConfig('number', { decimals: null }).decimals, null);
  assert.equal(normaliseConfig('number', { decimals: 0 }).decimals, 0);
  assert.equal(normaliseConfig('number', { decimals: 8 }).decimals, 8);
  refuses(() => normaliseConfig('number', { decimals: 9 }));
  refuses(() => normaliseConfig('number', { decimals: -1 }));
  refuses(() => normaliseConfig('number', { decimals: 1.5 }));
  refuses(() => normaliseConfig('number', { decimals: '2' }));
  refuses(() => normaliseConfig('number', { divideBy: 0 }));
  refuses(() => normaliseConfig('number', { divideBy: -5 }));
  refuses(() => normaliseConfig('number', { divideBy: Infinity }));
  assert.equal(normaliseConfig('number', { format: 'sri_lankan_rupee' }).format, 'sri_lankan_rupee');
});

test('normaliseConfig: date settings fall back to defaults when unknown', () => {
  assert.deepEqual(normaliseConfig('date', { dateFormat: 'short', timeFormat: '24_hour' }), { dateFormat: 'short', timeFormat: '24_hour' });
  assert.deepEqual(normaliseConfig('date', { dateFormat: 'weird', timeFormat: 'weird' }), { dateFormat: 'full', timeFormat: '12_hour' });
  assert.deepEqual(normaliseConfig('created_time', { dateFormat: 'relative' }), { dateFormat: 'relative', timeFormat: '12_hour' });
  assert.deepEqual(normaliseConfig('last_edited_time', null), { dateFormat: 'full', timeFormat: '12_hour' });
});

test('normaliseConfig: unique_id prefix and next', () => {
  assert.deepEqual(normaliseConfig('unique_id', { prefix: '  TASK-  ', next: 7 }), { prefix: 'TASK-', next: 7 });
  assert.deepEqual(normaliseConfig('unique_id', { prefix: '' }), { prefix: '', next: 1 });
  assert.equal(normaliseConfig('unique_id', { prefix: 'abcdefghij' }).prefix, 'abcdefghij');
  refuses(() => normaliseConfig('unique_id', { prefix: 'abcdefghijk' }), /10/);
  refuses(() => normaliseConfig('unique_id', { prefix: 'A B' }));
  refuses(() => normaliseConfig('unique_id', { prefix: 'A_B' }));
  refuses(() => normaliseConfig('unique_id', { prefix: 3 }));
  refuses(() => normaliseConfig('unique_id', { next: 0 }));
  refuses(() => normaliseConfig('unique_id', { next: 1.5 }));
  refuses(() => normaliseConfig('unique_id', { next: '3' }));
});

test('normaliseConfig: types without settings give {}', () => {
  for (const type of ['title', 'text', 'checkbox', 'url', 'email', 'phone', 'files'] as PropertyType[]) {
    assert.deepEqual(normaliseConfig(type, { anything: 1 }), {}, type);
  }
});

test('isDateString: real dates and times only', () => {
  assert.equal(isDateString('2026-11-30'), true);
  assert.equal(isDateString('2026-11-30T23:59'), true);
  assert.equal(isDateString('2024-02-29'), true);
  assert.equal(isDateString('2026-02-29'), false);
  assert.equal(isDateString('2026-13-01'), false);
  assert.equal(isDateString('2026-04-31'), false);
  assert.equal(isDateString('2026-11-30T24:00'), false);
  assert.equal(isDateString('2026-11-30T12:60'), false);
  assert.equal(isDateString('2026-11-30T12:00:00'), false);
  assert.equal(isDateString('26-11-30'), false);
  assert.equal(isDateString(20261130), false);
});

test('normaliseValue title: newlines become spaces, kept as typed, empty allowed', () => {
  assert.equal(normaliseValue('title', {}, 'Hello'), 'Hello');
  assert.equal(normaliseValue('title', {}, 'a\nb\r\nc'), 'a b c');
  assert.equal(normaliseValue('title', {}, '  padded  '), '  padded  ');
  assert.equal(normaliseValue('title', {}, ''), '');
  assert.equal(normaliseValue('title', {}, 'x'.repeat(2000)), 'x'.repeat(2000));
  refuses(() => normaliseValue('title', {}, 'x'.repeat(2001)));
  refuses(() => normaliseValue('title', {}, 5));
});

test('normaliseValue text: strings are wrapped, pieces are checked, empty is null', () => {
  assert.deepEqual(normaliseValue('text', {}, 'hello'), [{ type: 'text', text: 'hello' }]);
  assert.equal(normaliseValue('text', {}, ''), null);
  assert.equal(normaliseValue('text', {}, null), null);
  assert.equal(normaliseValue('text', {}, []), null);
  assert.equal(normaliseValue('text', {}, [t('')]), null);
  const keep: InlineNode[] = [t('a'), { type: 'text', text: 'b', styles: { bold: true } }];
  assert.deepEqual(normaliseValue('text', {}, keep), keep);
  assert.deepEqual(normaliseValue('text', {}, [{ type: 'mention', pageId: 'p' }]), [{ type: 'mention', pageId: 'p' }]);
  refuses(() => normaliseValue('text', {}, [{ type: 'text' }]));
  refuses(() => normaliseValue('text', {}, ['x']));
  refuses(() => normaliseValue('text', {}, [{ nope: 1 }]));
  refuses(() => normaliseValue('text', {}, 5));
  assert.doesNotThrow(() => normaliseValue('text', {}, 'y'.repeat(20000)));
  refuses(() => normaliseValue('text', {}, 'y'.repeat(20001)));
  refuses(() => normaliseValue('text', {}, [t('y'.repeat(10000)), t('y'.repeat(10001))]));
});

test('normaliseValue number: numbers, numeric strings with commas, empties', () => {
  assert.equal(normaliseValue('number', {}, 42), 42);
  assert.equal(normaliseValue('number', {}, 0), 0);
  assert.equal(normaliseValue('number', {}, -3.5), -3.5);
  assert.equal(normaliseValue('number', {}, '1,234.5'), 1234.5);
  assert.equal(normaliseValue('number', {}, ' +7 '), 7);
  assert.equal(normaliseValue('number', {}, '-2,000,000'), -2000000);
  assert.equal(normaliseValue('number', {}, '.5'), 0.5);
  assert.equal(normaliseValue('number', {}, '10.'), 10);
  assert.equal(normaliseValue('number', {}, ''), null);
  assert.equal(normaliseValue('number', {}, '   '), null);
  assert.equal(normaliseValue('number', {}, null), null);
  assert.ok(Object.is(normaliseValue('number', {}, -0), 0));
  refuses(() => normaliseValue('number', {}, 'abc'));
  refuses(() => normaliseValue('number', {}, '12abc'));
  refuses(() => normaliseValue('number', {}, '$5'));
  refuses(() => normaliseValue('number', {}, '1.2.3'));
  refuses(() => normaliseValue('number', {}, NaN));
  refuses(() => normaliseValue('number', {}, Infinity));
  refuses(() => normaliseValue('number', {}, true));
});

test('normaliseValue select and status: the option must exist', () => {
  assert.equal(normaliseValue('select', selectConfig, 'o2'), 'o2');
  assert.equal(normaliseValue('select', selectConfig, null), null);
  assert.equal(normaliseValue('select', selectConfig, ''), null);
  refuses(() => normaliseValue('select', selectConfig, 'nope'), /does not exist/);
  refuses(() => normaliseValue('select', selectConfig, 7));
  assert.equal(normaliseValue('status', statusConfig, 's3'), 's3');
  refuses(() => normaliseValue('status', statusConfig, 'o1'));
  refuses(() => normaliseValue('select', {}, 'o1'));
});

test('normaliseValue multi_select: existing ids, duplicates dropped, empty is null', () => {
  assert.deepEqual(normaliseValue('multi_select', selectConfig, ['o3', 'o1']), ['o3', 'o1']);
  assert.deepEqual(normaliseValue('multi_select', selectConfig, ['o1', 'o2', 'o1']), ['o1', 'o2']);
  assert.equal(normaliseValue('multi_select', selectConfig, []), null);
  assert.equal(normaliseValue('multi_select', selectConfig, null), null);
  refuses(() => normaliseValue('multi_select', selectConfig, ['o1', 'zzz']));
  refuses(() => normaliseValue('multi_select', selectConfig, 'o1'));
  refuses(() => normaliseValue('multi_select', selectConfig, [1]));
});

test('normaliseValue date: forms, real dates, ranges', () => {
  assert.deepEqual(normaliseValue('date', {}, { start: '2026-11-30' }), { start: '2026-11-30', end: null });
  assert.deepEqual(normaliseValue('date', {}, { start: '2026-11-30', end: null }), { start: '2026-11-30', end: null });
  assert.deepEqual(normaliseValue('date', {}, { start: '2026-11-30', end: '' }), { start: '2026-11-30', end: null });
  assert.deepEqual(normaliseValue('date', {}, { start: '2026-11-30T09:15' }), { start: '2026-11-30T09:15', end: null });
  assert.deepEqual(normaliseValue('date', {}, { start: '2026-11-30', end: '2026-12-02' }), { start: '2026-11-30', end: '2026-12-02' });
  assert.deepEqual(normaliseValue('date', {}, { start: '2026-11-30', end: '2026-11-30' }), { start: '2026-11-30', end: '2026-11-30' });
  assert.deepEqual(normaliseValue('date', {}, { start: '2026-11-30T09:00', end: '2026-11-30T17:30' }), { start: '2026-11-30T09:00', end: '2026-11-30T17:30' });
  assert.equal(normaliseValue('date', {}, null), null);
  refuses(() => normaliseValue('date', {}, { start: '2026-11-30', end: '2026-11-29' }), /before/);
  refuses(() => normaliseValue('date', {}, { start: '2026-11-30T10:00', end: '2026-11-30T09:59' }));
  refuses(() => normaliseValue('date', {}, { start: '2026-02-30' }));
  refuses(() => normaliseValue('date', {}, { start: '2026-11-30T25:00' }));
  refuses(() => normaliseValue('date', {}, { start: '30/11/2026' }));
  refuses(() => normaliseValue('date', {}, { end: '2026-11-30' }));
  refuses(() => normaliseValue('date', {}, '2026-11-30'));
  refuses(() => normaliseValue('date', {}, { start: '2026-11-30', end: '2026-12-01T10:00' }));
  refuses(() => normaliseValue('date', {}, { start: '2026-11-30', end: 'later' }));
});

test('normaliseValue checkbox: only true is stored', () => {
  assert.equal(normaliseValue('checkbox', {}, true), true);
  assert.equal(normaliseValue('checkbox', {}, false), null);
  assert.equal(normaliseValue('checkbox', {}, null), null);
  assert.equal(normaliseValue('checkbox', {}, undefined), null);
  refuses(() => normaliseValue('checkbox', {}, 'yes'));
  refuses(() => normaliseValue('checkbox', {}, 1));
});

test('normaliseValue url, email, phone: trimmed, empty is null', () => {
  for (const type of ['url', 'email', 'phone'] as PropertyType[]) {
    assert.equal(normaliseValue(type, {}, '  abc  '), 'abc', type);
    assert.equal(normaliseValue(type, {}, '   '), null, type);
    assert.equal(normaliseValue(type, {}, ''), null, type);
    assert.equal(normaliseValue(type, {}, null), null, type);
    refuses(() => normaliseValue(type, {}, 12), undefined);
    refuses(() => normaliseValue(type, {}, 'x'.repeat(2001)));
  }
  assert.equal(normaliseValue('email', {}, 'not an email at all'), 'not an email at all');
  assert.equal(normaliseValue('url', {}, 'x'.repeat(2000)), 'x'.repeat(2000));
});

test('normaliseValue files: list of {fileId, name}', () => {
  assert.deepEqual(normaliseValue('files', {}, [{ fileId: 'f1', name: 'a.pdf', extra: 1 }]), [{ fileId: 'f1', name: 'a.pdf' }]);
  assert.equal(normaliseValue('files', {}, []), null);
  assert.equal(normaliseValue('files', {}, null), null);
  refuses(() => normaliseValue('files', {}, [{ fileId: 'f1' }]));
  refuses(() => normaliseValue('files', {}, [{ name: 'a' }]));
  refuses(() => normaliseValue('files', {}, 'f1'));
  refuses(() => normaliseValue('files', {}, [5]));
});

test('normaliseValue: computed types cannot be set', () => {
  for (const type of COMPUTED_TYPES) {
    refuses(() => normaliseValue(type, {}, 'anything'), /worked out by the app/);
    refuses(() => normaliseValue(type, {}, null));
  }
});

test('plainText: one rule per type', () => {
  assert.equal(plainText('title', {}, 'Hi'), 'Hi');
  assert.equal(plainText('url', {}, 'https://x.lk'), 'https://x.lk');
  assert.equal(plainText('email', {}, 'a@b.c'), 'a@b.c');
  assert.equal(plainText('phone', {}, '0771234567'), '0771234567');
  assert.equal(plainText('text', {}, [t('Hello '), { type: 'text', text: 'world', styles: { bold: true } }]), 'Hello world');
  assert.equal(plainText('text', {}, [t('see '), { type: 'date', date: '2026-11-29' }]), 'see 2026-11-29');
  assert.equal(plainText('number', {}, 12.5), '12.5');
  assert.equal(plainText('number', {}, 0), '0');
  assert.equal(plainText('select', selectConfig, 'o2'), 'Blue');
  assert.equal(plainText('select', selectConfig, 'missing'), '');
  assert.equal(plainText('status', statusConfig, 's2'), 'Working');
  assert.equal(plainText('multi_select', selectConfig, ['o1', 'gone', 'o3']), 'Red, Green');
  assert.equal(plainText('date', {}, { start: '2026-11-30', end: null }), '2026-11-30');
  assert.equal(plainText('date', {}, { start: '2026-11-30', end: '2026-12-02' }), '2026-11-30 → 2026-12-02');
  assert.equal(plainText('checkbox', {}, true), 'Yes');
  assert.equal(plainText('files', {}, [{ fileId: 'a', name: 'x.pdf' }, { fileId: 'b', name: 'y.png' }]), 'x.pdf, y.png');
  assert.equal(plainText('created_time', {}, '2026-11-30T10:00:00.000Z'), '2026-11-30T10:00:00.000Z');
  assert.equal(plainText('last_edited_time', {}, '2026-11-30T10:00:00.000Z'), '2026-11-30T10:00:00.000Z');
  assert.equal(plainText('unique_id', {}, 42), '42');
});

test('plainText: empty or missing values give an empty string', () => {
  for (const type of PROPERTY_TYPES) {
    assert.equal(plainText(type, {}, undefined), '', type);
    assert.equal(plainText(type, {}, null), '', type);
  }
  assert.equal(plainText('multi_select', selectConfig, []), '');
  assert.equal(plainText('files', {}, []), '');
  assert.equal(plainText('text', {}, []), '');
});

// ---------- conversions ----------

const pages = (entries: Array<[string, unknown]>) => new Map<string, unknown>(entries);
const from = (type: PropertyType, config: Cfg = {}) => ({ type, config });

test('convertValues: same type leaves the values alone', () => {
  const values = pages([['p1', 'a'], ['p2', 'b']]);
  const out = convertValues(from('url'), 'url', values);
  assert.deepEqual([...out.values], [['p1', 'a'], ['p2', 'b']]);
  assert.deepEqual(out.config, {});
  const sel = convertValues(from('select', selectConfig), 'select', pages([['p1', 'o1']]));
  assert.equal(sel.values.get('p1'), 'o1');
  assert.deepEqual((sel.config.options as Opt[]).map((o) => o.id), ['o1', 'o2', 'o3']);
});

test('convertValues: to title is refused', () => {
  refuses(() => convertValues(from('text'), 'title', pages([['p1', [t('x')]]])));
});

test('convertValues: to computed types gives their default config and no values', () => {
  for (const type of COMPUTED_TYPES) {
    const out = convertValues(from('text'), type, pages([['p1', [t('x')]], ['p2', null]]));
    assert.deepEqual(out.config, defaultConfig(type));
    assert.deepEqual([...out.values], [['p1', null], ['p2', null]]);
  }
});

test('convertValues: to text, url, email and phone use the plain text', () => {
  const textOut = convertValues(from('number'), 'text', pages([['p1', 12.5], ['p2', undefined]]));
  assert.deepEqual(textOut.values.get('p1'), [{ type: 'text', text: '12.5' }]);
  assert.equal(textOut.values.get('p2'), null);
  const urlOut = convertValues(from('text'), 'url', pages([['p1', [t('  https://a.lk ')]], ['p2', [t('')]]]));
  assert.equal(urlOut.values.get('p1'), 'https://a.lk');
  assert.equal(urlOut.values.get('p2'), null);
  const fromSel = convertValues(from('select', selectConfig), 'email', pages([['p1', 'o3']]));
  assert.equal(fromSel.values.get('p1'), 'Green');
  const fromMulti = convertValues(from('multi_select', selectConfig), 'text', pages([['p1', ['o1', 'o2']]]));
  assert.deepEqual(fromMulti.values.get('p1'), [{ type: 'text', text: 'Red, Blue' }]);
  const fromDate = convertValues(from('date'), 'phone', pages([['p1', { start: '2026-11-30', end: '2026-12-01' }]]));
  assert.equal(fromDate.values.get('p1'), '2026-11-30 → 2026-12-01');
  const fromCheck = convertValues(from('checkbox'), 'text', pages([['p1', true]]));
  assert.deepEqual(fromCheck.values.get('p1'), [{ type: 'text', text: 'Yes' }]);
});

test('convertValues: text to number parses commas, spaces, currency marks and a trailing %', () => {
  const samples: Array<[string, number | null]> = [
    ['1,234.50', 1234.5],
    ['$ 2,000', 2000],
    ['€15', 15],
    ['£3.5', 3.5],
    ['¥100', 100],
    ['₹ 1,00,000', 100000],
    ['₨500', 500],
    ['₩9,000', 9000],
    ['45%', 45],
    ['-12', -12],
    ['+8', 8],
    ['1 000', 1000],
    ['abc', null],
    ['12 apples', null],
    ['', null],
    ['--5', null],
  ];
  const values = pages(samples.map(([s], i) => [`p${i}`, [t(s)]] as [string, unknown]));
  const out = convertValues(from('text'), 'number', values);
  samples.forEach(([s, expected], i) => assert.equal(out.values.get(`p${i}`), expected, JSON.stringify(s)));
  assert.deepEqual(out.config, defaultConfig('number'));
});

test('convertValues: to number from checkbox, date, and other sources', () => {
  assert.equal(convertValues(from('checkbox'), 'number', pages([['p', true]])).values.get('p'), 1);
  assert.equal(convertValues(from('checkbox'), 'number', pages([['p', undefined]])).values.get('p'), null);
  assert.equal(convertValues(from('date'), 'number', pages([['p', { start: '2026-11-30', end: null }]])).values.get('p'), null);
  assert.equal(convertValues(from('title'), 'number', pages([['p', '77']])).values.get('p'), 77);
  assert.equal(convertValues(from('url'), 'number', pages([['p', '3,5']])).values.get('p'), null);
  assert.equal(convertValues(from('files'), 'number', pages([['p', [{ fileId: 'a', name: '1' }]]])).values.get('p'), null);
});

test('convertValues: text to select makes options in first-seen order', () => {
  const out = convertValues(from('text'), 'select', pages([
    ['p1', [t('Beta')]], ['p2', [t(' Alpha ')]], ['p3', [t('beta')]], ['p4', [t('')]], ['p5', null], ['p6', [t('Alpha')]],
  ]));
  const options = out.config.options as Opt[];
  assert.deepEqual(options.map((o) => o.name), ['Beta', 'Alpha']);
  assert.deepEqual(options.map((o) => o.colour), ['gray', 'brown']);
  assert.equal(out.values.get('p1'), options[0].id);
  assert.equal(out.values.get('p2'), options[1].id);
  assert.equal(out.values.get('p3'), options[0].id);
  assert.equal(out.values.get('p4'), null);
  assert.equal(out.values.get('p5'), null);
  assert.equal(out.values.get('p6'), options[1].id);
  assert.equal(out.config.sort, 'manual');
});

test('convertValues: commas in free text never reach an option name', () => {
  const out = convertValues(from('text'), 'select', pages([['p1', [t('a, b')]]]));
  const options = out.config.options as Opt[];
  assert.equal(options[0].name, 'a b');
  assert.doesNotThrow(() => normaliseConfig('select', out.config));
  const long = convertValues(from('text'), 'select', pages([['p1', [t('z'.repeat(150))]]]));
  assert.equal((long.config.options as Opt[])[0].name.length, 100);
});

test('convertValues: multi_select to select keeps options and takes the first id', () => {
  const cfg = { ...selectConfig, sort: 'alphabetical' };
  const out = convertValues(from('multi_select', cfg), 'select', pages([['p1', ['o2', 'o1']], ['p2', []], ['p3', undefined]]));
  assert.deepEqual((out.config.options as Opt[]).map((o) => o.id), ['o1', 'o2', 'o3']);
  assert.equal(out.config.sort, 'alphabetical');
  assert.equal(out.values.get('p1'), 'o2');
  assert.equal(out.values.get('p2'), null);
  assert.equal(out.values.get('p3'), null);
});

test('convertValues: status to select copies options without the group', () => {
  const out = convertValues(from('status', statusConfig), 'select', pages([['p1', 's2']]));
  const options = out.config.options as Opt[];
  assert.deepEqual(options.map((o) => o.name), ['Later', 'Working', 'Finished']);
  assert.ok(options.every((o) => !('group' in o)));
  assert.equal(out.values.get('p1'), 's2');
});

test('convertValues: select to multi_select wraps the id; status too', () => {
  const out = convertValues(from('select', selectConfig), 'multi_select', pages([['p1', 'o3'], ['p2', undefined]]));
  assert.deepEqual(out.values.get('p1'), ['o3']);
  assert.equal(out.values.get('p2'), null);
  assert.deepEqual((out.config.options as Opt[]).map((o) => o.id), ['o1', 'o2', 'o3']);
  const fromStatus = convertValues(from('status', statusConfig), 'multi_select', pages([['p1', 's1']]));
  assert.deepEqual(fromStatus.values.get('p1'), ['s1']);
  assert.ok((fromStatus.config.options as Opt[]).every((o) => !('group' in o)));
});

test('convertValues: text to multi_select splits on commas', () => {
  const out = convertValues(from('text'), 'multi_select', pages([
    ['p1', [t('red, Blue ,,green')]], ['p2', [t('BLUE')]], ['p3', [t('red,red')]], ['p4', [t('')]],
  ]));
  const options = out.config.options as Opt[];
  assert.deepEqual(options.map((o) => o.name), ['red', 'Blue', 'green']);
  const ids = options.map((o) => o.id);
  assert.deepEqual(out.values.get('p1'), ids);
  assert.deepEqual(out.values.get('p2'), [ids[1]]);
  assert.deepEqual(out.values.get('p3'), [ids[0]]);
  assert.equal(out.values.get('p4'), null);
});

test('convertValues: text -> select -> multi_select -> text round trip keeps the words', () => {
  const start = pages([['p1', [t('Apple')]], ['p2', [t('Pear')]], ['p3', [t('Apple')]], ['p4', null]]);
  const asSelect = convertValues(from('text'), 'select', start);
  assert.equal((asSelect.config.options as Opt[]).length, 2);
  assert.equal(asSelect.values.get('p1'), asSelect.values.get('p3'));
  const asMulti = convertValues(from('select', asSelect.config), 'multi_select', asSelect.values as Map<string, unknown>);
  assert.deepEqual((asMulti.config.options as Opt[]).map((o) => o.id), (asSelect.config.options as Opt[]).map((o) => o.id));
  assert.deepEqual(asMulti.values.get('p1'), [asSelect.values.get('p1')]);
  assert.equal(asMulti.values.get('p4'), null);
  const back = convertValues(from('multi_select', asMulti.config), 'text', asMulti.values as Map<string, unknown>);
  assert.deepEqual(back.values.get('p1'), [{ type: 'text', text: 'Apple' }]);
  assert.deepEqual(back.values.get('p2'), [{ type: 'text', text: 'Pear' }]);
  assert.deepEqual(back.values.get('p3'), [{ type: 'text', text: 'Apple' }]);
  assert.equal(back.values.get('p4'), null);
});

test('convertValues: select to status keeps ids, group todo, and adds the missing defaults', () => {
  const cfg = { options: [{ id: 'a', name: 'Done', colour: 'red' }, { id: 'b', name: 'Mine', colour: 'pink' }], sort: 'manual' };
  const out = convertValues(from('select', cfg), 'status', pages([['p1', 'b'], ['p2', undefined]]));
  const options = out.config.options as Opt[];
  assert.deepEqual(options.slice(0, 2).map((o) => [o.id, o.name, o.group]), [['a', 'Done', 'todo'], ['b', 'Mine', 'todo']]);
  assert.deepEqual(options.slice(2).map((o) => [o.name, o.group]), [['Not started', 'todo'], ['In progress', 'in_progress']]);
  assert.equal(options.length, 4);
  assert.equal(out.values.get('p1'), 'b');
  assert.equal(out.values.get('p2'), null);
});

test('convertValues: multi_select to status takes the first id', () => {
  const out = convertValues(from('multi_select', selectConfig), 'status', pages([['p1', ['o2', 'o3']]]));
  assert.equal(out.values.get('p1'), 'o2');
  assert.equal((out.config.options as Opt[]).length, 6);
  assert.deepEqual((out.config.options as Opt[]).slice(0, 3).map((o) => o.group), ['todo', 'todo', 'todo']);
});

test('convertValues: text to status makes todo options; nothing to build from gives the defaults', () => {
  const out = convertValues(from('text'), 'status', pages([['p1', [t('Open')]], ['p2', [t('Shut')]], ['p3', [t('open')]]]));
  const options = out.config.options as Opt[];
  assert.deepEqual(options.map((o) => [o.name, o.group]), [['Open', 'todo'], ['Shut', 'todo']]);
  assert.equal(out.values.get('p3'), options[0].id);
  const none = convertValues(from('text'), 'status', pages([['p1', null]]));
  assert.equal((none.config.options as Opt[]).length, 3);
  assert.equal(none.values.get('p1'), null);
});

test('convertValues: to checkbox is true only for the yes-words', () => {
  const words = ['yes', 'YES', ' True ', '1', 'x', 'X', '✓', 'Checked', 'done', 'no', 'false', '0', 'maybe', ''];
  const out = convertValues(from('text'), 'checkbox', pages(words.map((w, i) => [`p${i}`, [t(w)]] as [string, unknown])));
  const expected = [true, true, true, true, true, true, true, true, true, null, null, null, null, null];
  expected.forEach((e, i) => assert.equal(out.values.get(`p${i}`), e, JSON.stringify(words[i])));
  assert.equal(convertValues(from('number'), 'checkbox', pages([['p', 1]])).values.get('p'), true);
  assert.equal(convertValues(from('number'), 'checkbox', pages([['p', 0]])).values.get('p'), null);
});

test('convertValues: to date reads a leading date, or the local day of an instant', () => {
  const out = convertValues(from('text'), 'date', pages([
    ['p1', [t('2026-11-30')]], ['p2', [t('2026-11-30T09:15 start')]], ['p3', [t('due 2026-11-30')]],
    ['p4', [t('2026-02-30')]], ['p5', [t('2026-11-301')]], ['p6', null],
  ]));
  assert.deepEqual(out.values.get('p1'), { start: '2026-11-30', end: null });
  assert.deepEqual(out.values.get('p2'), { start: '2026-11-30T09:15', end: null });
  assert.equal(out.values.get('p3'), null);
  assert.equal(out.values.get('p4'), null);
  assert.equal(out.values.get('p5'), null);
  assert.equal(out.values.get('p6'), null);
  assert.deepEqual(out.config, defaultConfig('date'));
  const instant = new Date(2026, 10, 30, 23, 30);
  const fromCreated = convertValues(from('created_time'), 'date', pages([['p', instant.toISOString()]]));
  assert.deepEqual(fromCreated.values.get('p'), { start: '2026-11-30', end: null });
  const early = new Date(2026, 0, 1, 0, 5);
  const fromEdited = convertValues(from('last_edited_time'), 'date', pages([['p', early.toISOString()]]));
  assert.deepEqual(fromEdited.values.get('p'), { start: '2026-01-01', end: null });
});

test('convertValues: to files keeps files only from files', () => {
  const out = convertValues(from('text'), 'files', pages([['p1', [t('x')]]]));
  assert.equal(out.values.get('p1'), null);
  assert.deepEqual(out.config, {});
  const same = convertValues(from('files'), 'files', pages([['p1', [{ fileId: 'a', name: 'n' }]]]));
  assert.deepEqual(same.values.get('p1'), [{ fileId: 'a', name: 'n' }]);
});

test('convertValues: every result config is valid for its target type', () => {
  const sources: Array<[PropertyType, Cfg, unknown]> = [
    ['title', {}, 'Hello'],
    ['text', {}, [t('a, b')]],
    ['number', defaultConfig('number'), 5],
    ['select', selectConfig, 'o1'],
    ['multi_select', selectConfig, ['o1', 'o2']],
    ['status', statusConfig, 's1'],
    ['date', defaultConfig('date'), { start: '2026-11-30', end: null }],
    ['checkbox', {}, true],
    ['url', {}, 'https://a.lk'],
    ['files', {}, [{ fileId: 'a', name: 'n' }]],
    ['created_time', defaultConfig('created_time'), '2026-11-30T10:00:00.000Z'],
    ['unique_id', defaultConfig('unique_id'), 3],
  ];
  for (const [type, config, value] of sources) {
    for (const target of PROPERTY_TYPES) {
      if (target === 'title') continue;
      const out = convertValues({ type, config }, target, pages([['p', value]]));
      const renormalised = normaliseConfig(target, out.config);
      assert.deepEqual(Object.keys(renormalised).sort(), Object.keys(out.config).sort(), `${type} -> ${target}`);
      assert.equal(out.values.size, 1);
      // Every stored value must be accepted by normaliseValue (computed targets hold only null).
      const got = out.values.get('p');
      if (got !== null && !(COMPUTED_TYPES as readonly string[]).includes(target)) {
        assert.doesNotThrow(() => normaliseValue(target, out.config, got), `${type} -> ${target}`);
      } else {
        assert.equal(got === null || type === target, true, `${type} -> ${target}`);
      }
    }
  }
});

test('numbers typed as text: thousands marks are fine, a decimal comma is refused rather than misread', () => {
  const n = (s: string) => convertValues(from('text'), 'number', pages([['p', s]])).values.get('p');
  assert.equal(n('1,250'), 1250);
  assert.equal(n('1,50,000.50'), 150000.5);
  assert.equal(n('Rs. 1,500/='), 1500);
  assert.equal(n('LKR 2,000'), 2000);
  assert.equal(n('-1e21'), -1e21);
  for (const bad of ['1,5', '2,50', ',5', '1,2,3', 'rs', '-', '1e999']) assert.equal(n(bad), null, bad);
});

test('countLost says how many values a change of type would lose', () => {
  assert.deepEqual(countLost(from('text'), 'number', pages([['a', '12'], ['b', 'twelve'], ['c', '1,200']])), { filled: 3, lost: 1 });
  assert.deepEqual(countLost(from('number'), 'text', pages([['a', 12]])), { filled: 1, lost: 0 });
  assert.deepEqual(countLost(from('text'), 'created_time', pages([['a', 'x']])), { filled: 1, lost: 1 });
});

test('a date span turned into text and back keeps its end', () => {
  const span = { start: '2026-12-01', end: '2026-12-05' };
  const text = convertValues(from('date'), 'text', pages([['p', span]]));
  assert.deepEqual(convertValues(from('text'), 'date', text.values).values.get('p'), span);
});
