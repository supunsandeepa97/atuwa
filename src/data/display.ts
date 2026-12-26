// Pure formatting of numbers and dates for databases. The window imports this file too, so it has
// no database and no clock: every date function that needs "today" takes `now`.
// Locale is fixed to 'en-US' so the output is the same on every machine.
import type { DateValue } from './dbtypes.ts';
import { DATE_FORMATS } from './dbtypes.ts';

/** The three words the window may replace with translated ones. */
export const RELATIVE_WORDS = { today: 'Today', tomorrow: 'Tomorrow', yesterday: 'Yesterday' };

const CURRENCY_CODES: Record<string, string> = {
  dollar: 'USD', australian_dollar: 'AUD', canadian_dollar: 'CAD', singapore_dollar: 'SGD', euro: 'EUR', pound: 'GBP',
  yen: 'JPY', ruble: 'RUB', rupee: 'INR', won: 'KRW', yuan: 'CNY', real: 'BRL', lira: 'TRY', rupiah: 'IDR', franc: 'CHF',
  hong_kong_dollar: 'HKD', new_zealand_dollar: 'NZD', krona: 'SEK', norwegian_krone: 'NOK', mexican_peso: 'MXN', rand: 'ZAR',
  new_taiwan_dollar: 'TWD', danish_krone: 'DKK', zloty: 'PLN', baht: 'THB', forint: 'HUF', koruna: 'CZK', shekel: 'ILS',
  chilean_peso: 'CLP', philippine_peso: 'PHP', dirham: 'AED', colombian_peso: 'COP', riyal: 'SAR', ringgit: 'MYR', leu: 'RON',
  argentine_peso: 'ARS', uruguayan_peso: 'UYU', peruvian_sol: 'PEN', vietnamese_dong: 'VND', pakistani_rupee: 'PKR',
  nigerian_naira: 'NGN', sri_lankan_rupee: 'LKR',
};

/** What formatNumber and barFraction read from a number property's settings (all optional, all checked). */
export interface NumberDisplayConfig {
  format?: unknown;
  decimals?: unknown;
  divideBy?: unknown;
}

/** What the date functions read from a date, created-time or edited-time property's settings. */
export interface DateDisplayConfig {
  dateFormat?: unknown;
  timeFormat?: unknown;
}

function fixedDigits(decimals: unknown): number | null {
  return typeof decimals === 'number' && Number.isInteger(decimals) && decimals >= 0 && decimals <= 20 ? decimals : null;
}

/** A number as the property shows it. Never throws; a number that is not finite gives ''. */
export function formatNumber(value: number, config: NumberDisplayConfig): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '';
  const format = typeof config.format === 'string' ? config.format : 'number';
  const digits = fixedDigits(config.decimals);
  try {
    const fraction = digits === null ? { minimumFractionDigits: 0, maximumFractionDigits: 8 } : { minimumFractionDigits: digits, maximumFractionDigits: digits };
    if (format === 'number') {
      return new Intl.NumberFormat('en-US', { ...fraction, useGrouping: false, signDisplay: 'negative' }).format(value);
    }
    if (format === 'number_with_commas') {
      return new Intl.NumberFormat('en-US', { ...fraction, useGrouping: true, signDisplay: 'negative' }).format(value);
    }
    if (format === 'percent') {
      return new Intl.NumberFormat('en-US', { ...fraction, style: 'percent', signDisplay: 'negative' }).format(value);
    }
    if (format === 'bitcoin') {
      const body = new Intl.NumberFormat('en-US', { ...fraction, useGrouping: true, signDisplay: 'never' }).format(value);
      const negative = value < 0 && Number(body.replace(/,/g, '')) !== 0;
      return `${negative ? '-' : ''}₿${body}`;
    }
    const currency = CURRENCY_CODES[format];
    if (currency === undefined) {
      return new Intl.NumberFormat('en-US', { ...fraction, useGrouping: false, signDisplay: 'negative' }).format(value);
    }
    const own = digits === null ? {} : { minimumFractionDigits: digits, maximumFractionDigits: digits };
    return new Intl.NumberFormat('en-US', { style: 'currency', currency, signDisplay: 'negative', ...own }).format(value);
  } catch {
    return '';
  }
}

/** value / divideBy held between 0 and 1, for the bar and ring. Anything unusable gives 0. */
export function barFraction(value: number, config: NumberDisplayConfig): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 0;
  const divideBy = typeof config.divideBy === 'number' && Number.isFinite(config.divideBy) && config.divideBy > 0 ? config.divideBy : 100;
  return Math.min(1, Math.max(0, value / divideBy));
}

// ---------- dates ----------

function pad(n: number, width = 2): string {
  return String(n).padStart(width, '0');
}

/** The local calendar day of `now` as 'YYYY-MM-DD'. */
export function todayIso(now: Date): string {
  return `${pad(now.getFullYear(), 4)}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

function shiftedDay(now: Date, days: number): string {
  return todayIso(new Date(now.getFullYear(), now.getMonth(), now.getDate() + days));
}

interface Parts {
  y: number;
  m: number;
  d: number;
  time: { h: number; min: number } | null;
}

/** Reads 'YYYY-MM-DD' or 'YYYY-MM-DDTHH:mm' by hand: a string with no zone must never go through new Date(string). */
function parseParts(text: string): Parts | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}))?/.exec(text);
  if (!m) return null;
  return { y: Number(m[1]), m: Number(m[2]), d: Number(m[3]), time: m[4] === undefined ? null : { h: Number(m[4]), min: Number(m[5]) } };
}

function dateFormatOf(config: DateDisplayConfig): string {
  return typeof config.dateFormat === 'string' && (DATE_FORMATS as readonly string[]).includes(config.dateFormat) ? config.dateFormat : 'full';
}

function monthName(y: number, m: number, style: 'long' | 'short'): string {
  // Built from a UTC date and read in UTC, so no time zone can move the month.
  return new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', month: style }).format(new Date(Date.UTC(2001, m - 1, 1)));
}

function formatDatePart(p: Parts, config: DateDisplayConfig, now: Date): string {
  const key = `${pad(p.y, 4)}-${pad(p.m)}-${pad(p.d)}`;
  switch (dateFormatOf(config)) {
    case 'short':
      return `${monthName(p.y, p.m, 'short')} ${p.d}, ${p.y}`;
    case 'month_day_year':
      return `${pad(p.m)}/${pad(p.d)}/${pad(p.y, 4)}`;
    case 'day_month_year':
      return `${pad(p.d)}/${pad(p.m)}/${pad(p.y, 4)}`;
    case 'year_month_day':
      return `${pad(p.y, 4)}/${pad(p.m)}/${pad(p.d)}`;
    case 'relative':
      if (key === todayIso(now)) return RELATIVE_WORDS.today;
      if (key === shiftedDay(now, 1)) return RELATIVE_WORDS.tomorrow;
      if (key === shiftedDay(now, -1)) return RELATIVE_WORDS.yesterday;
      return `${monthName(p.y, p.m, 'long')} ${p.d}, ${p.y}`;
    default:
      return `${monthName(p.y, p.m, 'long')} ${p.d}, ${p.y}`;
  }
}

function formatTimePart(time: { h: number; min: number }, config: DateDisplayConfig): string {
  if (config.timeFormat === '24_hour') return `${pad(time.h)}:${pad(time.min)}`;
  const h12 = time.h % 12 === 0 ? 12 : time.h % 12;
  return `${h12}:${pad(time.min)} ${time.h < 12 ? 'AM' : 'PM'}`;
}

function formatEnd(text: string, config: DateDisplayConfig, now: Date): string {
  const p = parseParts(text);
  if (p === null) return text;
  const date = formatDatePart(p, config, now);
  return p.time === null ? date : `${date} ${formatTimePart(p.time, config)}`;
}

/** A date or range as shown: each end formatted, joined by ' → '. Floating times are shown as written. */
export function formatDateValue(value: DateValue, config: DateDisplayConfig, now: Date): string {
  const start = formatEnd(value.start, config, now);
  return value.end === null || value.end === undefined || value.end === '' ? start : `${start} → ${formatEnd(value.end, config, now)}`;
}

/** An ISO UTC instant (created or edited time) shown in this machine's local time, with date and time. */
export function formatTimestamp(iso: string, config: DateDisplayConfig, now: Date): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const p: Parts = { y: d.getFullYear(), m: d.getMonth() + 1, d: d.getDate(), time: { h: d.getHours(), min: d.getMinutes() } };
  return `${formatDatePart(p, config, now)} ${formatTimePart(p.time as { h: number; min: number }, config)}`;
}
