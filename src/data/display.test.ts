import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RELATIVE_WORDS, barFraction, formatDateValue, formatNumber, formatTimestamp, todayIso } from './display.ts';
import { NUMBER_FORMATS } from './dbtypes.ts';

// Intl puts a no-break space between a currency code and the digits; compare with a plain one.
const plain = (s: string) => s.replace(/ /g, ' ');
const num = (value: number, format: string, decimals: number | null = null) => plain(formatNumber(value, { format, decimals }));

test('formatNumber: plain number has no grouping and trims to 8 decimals', () => {
  assert.equal(num(1234567.891, 'number'), '1234567.891');
  assert.equal(num(42, 'number'), '42');
  assert.equal(num(0, 'number'), '0');
  assert.equal(num(-17.5, 'number'), '-17.5');
  assert.equal(num(0.1 + 0.2, 'number'), '0.3');
  assert.equal(num(1 / 3, 'number'), '0.33333333');
  assert.equal(formatNumber(5, {}), '5');
});

test('formatNumber: number_with_commas groups thousands', () => {
  assert.equal(num(1234567.891, 'number_with_commas'), '1,234,567.891');
  assert.equal(num(999, 'number_with_commas'), '999');
  assert.equal(num(1000, 'number_with_commas'), '1,000');
  assert.equal(num(-1234.5, 'number_with_commas'), '-1,234.5');
});

test('formatNumber: percent shows 0.5 as 50%', () => {
  assert.equal(num(0.5, 'percent'), '50%');
  assert.equal(num(1, 'percent'), '100%');
  assert.equal(num(0, 'percent'), '0%');
  assert.equal(num(0.1234, 'percent'), '12.34%');
  assert.equal(num(0.1234, 'percent', 0), '12%');
  assert.equal(num(0.5, 'percent', 2), '50.00%');
  assert.equal(num(12, 'percent'), '1,200%');
});

test('formatNumber: fixed decimals set minimum and maximum', () => {
  assert.equal(num(3.14159, 'number', 2), '3.14');
  assert.equal(num(3, 'number', 2), '3.00');
  assert.equal(num(3.5, 'number', 0), '4');
  assert.equal(num(2.5, 'number', 0), '3');
  assert.equal(num(1234.5, 'number_with_commas', 2), '1,234.50');
  assert.equal(num(1234.567, 'number_with_commas', 0), '1,235');
  assert.equal(num(1, 'number', 8), '1.00000000');
});

test('formatNumber: negative zero never shows a minus sign', () => {
  assert.equal(num(-0, 'number'), '0');
  assert.equal(num(-0.0000000001, 'number'), '0');
  assert.equal(num(-0.001, 'number', 1), '0.0');
});

test('formatNumber: euro, dollar, pound, yen', () => {
  assert.equal(num(1234.5, 'euro'), '€1,234.50');
  assert.equal(num(1234.5, 'dollar'), '$1,234.50');
  assert.equal(num(1234.5, 'pound'), '£1,234.50');
  assert.equal(num(1234, 'yen'), '¥1,234');
  assert.equal(num(-5, 'euro'), '-€5.00');
  assert.equal(num(1234.5, 'euro', 0), '€1,235');
  assert.equal(num(7, 'euro', 3), '€7.000');
  assert.equal(num(0, 'dollar'), '$0.00');
});

test('formatNumber: Sri Lankan rupee', () => {
  assert.equal(num(1234.5, 'sri_lankan_rupee'), 'LKR 1,234.50');
  assert.equal(num(2500000, 'sri_lankan_rupee', 0), 'LKR 2,500,000');
  assert.equal(num(-80.5, 'sri_lankan_rupee'), '-LKR 80.50');
});

test('formatNumber: bitcoin uses the symbol and up to 8 decimals', () => {
  assert.equal(num(0.5, 'bitcoin'), '₿0.5');
  assert.equal(num(1234.12345678, 'bitcoin'), '₿1,234.12345678');
  assert.equal(num(1, 'bitcoin'), '₿1');
  assert.equal(num(1, 'bitcoin', 2), '₿1.00');
  assert.equal(num(0.123456789, 'bitcoin'), '₿0.12345679');
  assert.equal(num(-2, 'bitcoin'), '-₿2');
});

test('formatNumber: every format in the contract formats a number without throwing', () => {
  for (const format of NUMBER_FORMATS) {
    const out = formatNumber(1234.5, { format });
    assert.equal(typeof out, 'string', format);
    assert.notEqual(out, '', format);
    assert.match(out, /\d/, format);
  }
});

test('formatNumber: currencies use their own digits unless decimals is set', () => {
  assert.equal(num(1500, 'won'), '₩1,500');
  assert.equal(num(1500, 'won', 2), '₩1,500.00');
  assert.match(num(10, 'franc'), /10\.00/);
  assert.match(num(10, 'rupee'), /10\.00/);
  assert.match(num(1500, 'chilean_peso'), /1,500/);
});

test('formatNumber: never throws, not-finite gives an empty string', () => {
  assert.equal(formatNumber(NaN, { format: 'euro' }), '');
  assert.equal(formatNumber(Infinity, { format: 'number' }), '');
  assert.equal(formatNumber(-Infinity, { format: 'percent' }), '');
  assert.equal(formatNumber(1, { format: 'unknown_format' }), '1');
  assert.equal(formatNumber(1.234, { format: 'number', decimals: 99 }), '1.234');
  assert.equal(formatNumber(1.234, { format: 'number', decimals: 'x' }), '1.234');
  assert.equal(formatNumber('5' as unknown as number, {}), '');
});

test('barFraction: value over divideBy, held between 0 and 1', () => {
  assert.equal(barFraction(50, { divideBy: 100 }), 0.5);
  assert.equal(barFraction(0, { divideBy: 100 }), 0);
  assert.equal(barFraction(100, { divideBy: 100 }), 1);
  assert.equal(barFraction(250, { divideBy: 100 }), 1);
  assert.equal(barFraction(-20, { divideBy: 100 }), 0);
  assert.equal(barFraction(3, { divideBy: 4 }), 0.75);
  assert.equal(barFraction(25, {}), 0.25);
  assert.equal(barFraction(25, { divideBy: 0 }), 0.25);
  assert.equal(barFraction(25, { divideBy: -1 }), 0.25);
  assert.equal(barFraction(NaN, { divideBy: 100 }), 0);
});

// ---------- dates ----------

const NOW = new Date(2026, 10, 30, 9, 0); // 30 November 2026, 09:00 local
const cfg = (dateFormat: string, timeFormat = '12_hour') => ({ dateFormat, timeFormat });
const day = (s: string, dateFormat: string, timeFormat?: string) => formatDateValue({ start: s, end: null }, cfg(dateFormat, timeFormat), NOW);

test('todayIso: the local day, padded', () => {
  assert.equal(todayIso(new Date(2026, 10, 30, 23, 59)), '2026-11-30');
  assert.equal(todayIso(new Date(2026, 0, 5, 0, 1)), '2026-01-05');
  assert.equal(todayIso(new Date(2024, 1, 29, 12, 0)), '2024-02-29');
});

test('formatDateValue: every date format', () => {
  assert.equal(day('2026-11-30', 'full'), 'November 30, 2026');
  assert.equal(day('2026-11-30', 'short'), 'Nov 30, 2026');
  assert.equal(day('2026-11-30', 'month_day_year'), '11/30/2026');
  assert.equal(day('2026-11-30', 'day_month_year'), '30/11/2026');
  assert.equal(day('2026-11-30', 'year_month_day'), '2026/11/30');
  assert.equal(day('2026-03-04', 'full'), 'March 4, 2026');
  assert.equal(day('2026-03-04', 'short'), 'Mar 4, 2026');
  assert.equal(day('2026-03-04', 'month_day_year'), '03/04/2026');
  assert.equal(day('2026-03-04', 'day_month_year'), '04/03/2026');
  assert.equal(day('2026-03-04', 'year_month_day'), '2026/03/04');
  assert.equal(day('2026-12-01', 'full'), 'December 1, 2026');
  assert.equal(day('2026-01-31', 'short'), 'Jan 31, 2026');
});

test('formatDateValue: an unknown format shows like full', () => {
  assert.equal(day('2026-11-30', 'bogus'), 'November 30, 2026');
  assert.equal(formatDateValue({ start: '2026-11-30', end: null }, {}, NOW), 'November 30, 2026');
});

test('formatDateValue: 12 hour and 24 hour times', () => {
  assert.equal(day('2026-11-30T15:05', 'full', '12_hour'), 'November 30, 2026 3:05 PM');
  assert.equal(day('2026-11-30T15:05', 'full', '24_hour'), 'November 30, 2026 15:05');
  assert.equal(day('2026-11-30T00:00', 'short', '12_hour'), 'Nov 30, 2026 12:00 AM');
  assert.equal(day('2026-11-30T00:00', 'short', '24_hour'), 'Nov 30, 2026 00:00');
  assert.equal(day('2026-11-30T12:00', 'short', '12_hour'), 'Nov 30, 2026 12:00 PM');
  assert.equal(day('2026-11-30T09:07', 'month_day_year', '12_hour'), '11/30/2026 9:07 AM');
  assert.equal(day('2026-11-30T09:07', 'month_day_year', '24_hour'), '11/30/2026 09:07');
  assert.equal(day('2026-11-30T23:59', 'year_month_day', '12_hour'), '2026/11/30 11:59 PM');
  assert.equal(day('2026-11-30T01:30', 'day_month_year', '12_hour'), '30/11/2026 1:30 AM');
  assert.equal(day('2026-11-30', 'full', '24_hour'), 'November 30, 2026');
});

test('formatDateValue: a range shows both ends joined by an arrow', () => {
  assert.equal(formatDateValue({ start: '2026-11-30', end: '2026-12-02' }, cfg('short'), NOW), 'Nov 30, 2026 → Dec 2, 2026');
  assert.equal(
    formatDateValue({ start: '2026-11-30T09:00', end: '2026-11-30T17:30' }, cfg('full', '12_hour'), NOW),
    'November 30, 2026 9:00 AM → November 30, 2026 5:30 PM',
  );
  assert.equal(
    formatDateValue({ start: '2026-11-30T09:00', end: '2026-12-01T17:30' }, cfg('month_day_year', '24_hour'), NOW),
    '11/30/2026 09:00 → 12/01/2026 17:30',
  );
  assert.equal(formatDateValue({ start: '2026-11-30', end: '' }, cfg('full'), NOW), 'November 30, 2026');
});

test('formatDateValue: floating times are shown as written, whatever the machine zone', () => {
  // Strings go through no Date parser, so a value near midnight cannot slip to the next day.
  assert.equal(day('2026-12-31T23:59', 'full', '24_hour'), 'December 31, 2026 23:59');
  assert.equal(day('2026-01-01T00:00', 'full', '24_hour'), 'January 1, 2026 00:00');
  assert.equal(day('2026-03-29T02:30', 'short', '24_hour'), 'Mar 29, 2026 02:30');
});

test('formatDateValue: relative words for today, tomorrow and yesterday', () => {
  assert.equal(day('2026-11-30', 'relative'), 'Today');
  assert.equal(day('2026-12-01', 'relative'), 'Tomorrow');
  assert.equal(day('2026-11-29', 'relative'), 'Yesterday');
  assert.equal(day('2026-12-02', 'relative'), 'December 2, 2026');
  assert.equal(day('2026-11-28', 'relative'), 'November 28, 2026');
  assert.equal(day('2026-11-30T15:05', 'relative', '24_hour'), 'Today 15:05');
  assert.equal(formatDateValue({ start: '2026-11-29', end: '2026-12-01' }, cfg('relative'), NOW), 'Yesterday → Tomorrow');
  assert.deepEqual(RELATIVE_WORDS, { today: 'Today', tomorrow: 'Tomorrow', yesterday: 'Yesterday' });
});

test('formatDateValue: relative works across a month and a year end', () => {
  const lastDay = new Date(2026, 11, 31, 22, 0);
  assert.equal(formatDateValue({ start: '2027-01-01', end: null }, cfg('relative'), lastDay), 'Tomorrow');
  assert.equal(formatDateValue({ start: '2026-12-30', end: null }, cfg('relative'), lastDay), 'Yesterday');
  const firstDay = new Date(2026, 2, 1, 0, 30);
  assert.equal(formatDateValue({ start: '2026-02-28', end: null }, cfg('relative'), firstDay), 'Yesterday');
});

test('formatDateValue: a string that is not a date comes back as it is', () => {
  assert.equal(formatDateValue({ start: 'soon', end: null }, cfg('full'), NOW), 'soon');
});

test('formatTimestamp: an instant shown in local time with date and time', () => {
  const instant = new Date(2026, 10, 30, 15, 5, 42).toISOString();
  assert.equal(formatTimestamp(instant, cfg('full', '12_hour'), NOW), 'November 30, 2026 3:05 PM');
  assert.equal(formatTimestamp(instant, cfg('short', '24_hour'), NOW), 'Nov 30, 2026 15:05');
  assert.equal(formatTimestamp(instant, cfg('year_month_day', '24_hour'), NOW), '2026/11/30 15:05');
  assert.equal(formatTimestamp(instant, cfg('day_month_year', '12_hour'), NOW), '30/11/2026 3:05 PM');
  assert.equal(formatTimestamp(instant, cfg('month_day_year', '12_hour'), NOW), '11/30/2026 3:05 PM');
  assert.equal(formatTimestamp(instant, cfg('relative', '24_hour'), NOW), 'Today 15:05');
  const yesterday = new Date(2026, 10, 29, 0, 0).toISOString();
  assert.equal(formatTimestamp(yesterday, cfg('relative', '12_hour'), NOW), 'Yesterday 12:00 AM');
  const tomorrow = new Date(2026, 11, 1, 23, 59).toISOString();
  assert.equal(formatTimestamp(tomorrow, cfg('relative', '24_hour'), NOW), 'Tomorrow 23:59');
  assert.equal(formatTimestamp('not a date', cfg('full'), NOW), 'not a date');
});
