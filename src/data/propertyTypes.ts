// Property types (databases, phase 2): default settings, checking settings and values, plain text
// for search, and changing the type of a whole column. Pure functions: no database, no clock.
// Same conventions as types.ts: no enum, `import type`, `.ts` endings, refusals through fail().
import type {
  DateValue,
  FileRef,
  OptionColour,
  PropertyType,
  SelectOption,
  StatusGroup,
  StatusOption,
} from './dbtypes.ts';
import { COMPUTED_TYPES, DATE_FORMATS, NUMBER_FORMATS, OPTION_COLOURS } from './dbtypes.ts';
import type { InlineNode } from './types.ts';
import { readNumber } from './dbrules.ts';
import { fail } from './errors.ts';
import { uuidv7 } from './ids.ts';
import { plainText as inlinePlainText } from './richtext.ts';

// ---------- limits ----------

export const MAX_OPTION_NAME = 100;
export const MAX_TITLE = 2000;
export const MAX_TEXT = 20000;
export const MAX_SHORT_TEXT = 2000;
const STATUS_GROUPS: readonly StatusGroup[] = ['todo', 'in_progress', 'complete'];
const TRUTHY_WORDS = ['yes', 'true', '1', 'x', '✓', 'checked', 'done'];
const CURRENCY_MARKS = /[$€£¥₹₨₩]/g;

// ---------- small helpers ----------

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isColour(value: unknown): value is OptionColour {
  return typeof value === 'string' && (OPTION_COLOURS as readonly string[]).includes(value);
}

function isLeap(y: number): boolean {
  return (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
}

function daysIn(y: number, m: number): number {
  return [31, isLeap(y) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][m - 1];
}

const DATE_SHAPE = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}))?$/;

/** True for a real 'YYYY-MM-DD' or 'YYYY-MM-DDTHH:mm' (floating local time, no zone). */
export function isDateString(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const m = DATE_SHAPE.exec(value);
  if (!m) return false;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (y < 1 || mo < 1 || mo > 12 || d < 1 || d > daysIn(y, mo)) return false;
  if (m[4] !== undefined) {
    if (Number(m[4]) > 23 || Number(m[5]) > 59) return false;
  }
  return true;
}

function hasTime(value: string): boolean {
  return value.length > 10;
}

// ---------- defaults ----------

function defaultStatusOptions(): StatusOption[] {
  return [
    { id: uuidv7(), name: 'Not started', colour: 'default', group: 'todo' },
    { id: uuidv7(), name: 'In progress', colour: 'blue', group: 'in_progress' },
    { id: uuidv7(), name: 'Done', colour: 'green', group: 'complete' },
  ];
}

/** The settings a new property of this type starts with (status options get fresh ids every call). */
export function defaultConfig(type: PropertyType): Record<string, unknown> {
  switch (type) {
    case 'number':
      return { format: 'number', decimals: null, showAs: 'number', colour: 'green', divideBy: 100, showNumber: true };
    case 'select':
    case 'multi_select':
      return { options: [], sort: 'manual' };
    case 'status':
      return { options: defaultStatusOptions() };
    case 'date':
    case 'created_time':
    case 'last_edited_time':
      return { dateFormat: 'full', timeFormat: '12_hour' };
    case 'unique_id':
      return { prefix: '', next: 1 };
    default:
      return {};
  }
}

/** The colour for the next option made: cycles through the colours except 'default'. */
export function nextColour(options: { colour: string }[]): OptionColour {
  const cycle = OPTION_COLOURS.filter((c) => c !== 'default');
  return cycle[options.length % cycle.length];
}

// ---------- settings ----------

function normaliseOptions(raw: unknown, isStatus: boolean): Array<SelectOption & { group?: StatusGroup }> {
  if (!Array.isArray(raw)) return fail('invalid', 'The options must be a list.');
  const names = new Set<string>();
  const ids = new Set<string>();
  const out: Array<SelectOption & { group?: StatusGroup }> = [];
  for (const item of raw) {
    if (!isObject(item)) return fail('invalid', 'Each option needs a name.');
    if (typeof item.name !== 'string') return fail('invalid', 'Each option needs a name.');
    const name = item.name.trim();
    if (name === '') return fail('invalid', 'An option name cannot be empty.');
    if (name.length > MAX_OPTION_NAME) return fail('invalid', `An option name can have at most ${MAX_OPTION_NAME} characters.`);
    if (name.includes(',')) return fail('invalid', 'An option name cannot contain a comma.');
    const key = name.toLowerCase();
    if (names.has(key)) return fail('invalid', `There are two options named "${name}".`);
    names.add(key);
    const id = typeof item.id === 'string' && item.id !== '' ? item.id : uuidv7();
    if (ids.has(id)) return fail('invalid', 'Two options share the same id.');
    ids.add(id);
    const option: SelectOption & { group?: StatusGroup } = { id, name, colour: isColour(item.colour) ? item.colour : 'default' };
    if (isStatus) {
      option.group = (STATUS_GROUPS as readonly unknown[]).includes(item.group) ? (item.group as StatusGroup) : 'todo';
    }
    out.push(option);
  }
  return out;
}

/** Fills defaults, keeps only the keys this type knows, and refuses bad values with fail('invalid', ...). */
export function normaliseConfig(type: PropertyType, raw: unknown): Record<string, unknown> {
  const cfg: Record<string, unknown> = isObject(raw) ? raw : {};
  const d = defaultConfig(type);
  switch (type) {
    case 'number': {
      let decimals: number | null = null;
      if (cfg.decimals !== undefined && cfg.decimals !== null) {
        if (typeof cfg.decimals !== 'number' || !Number.isInteger(cfg.decimals) || cfg.decimals < 0 || cfg.decimals > 8) {
          return fail('invalid', 'Decimals must be a whole number from 0 to 8.');
        }
        decimals = cfg.decimals;
      }
      let divideBy = d.divideBy as number;
      if (cfg.divideBy !== undefined) {
        if (typeof cfg.divideBy !== 'number' || !Number.isFinite(cfg.divideBy) || cfg.divideBy <= 0) {
          return fail('invalid', 'The "divide by" number must be greater than zero.');
        }
        divideBy = cfg.divideBy;
      }
      return {
        format: (NUMBER_FORMATS as readonly unknown[]).includes(cfg.format) ? cfg.format : d.format,
        decimals,
        showAs: cfg.showAs === 'bar' || cfg.showAs === 'ring' || cfg.showAs === 'number' ? cfg.showAs : d.showAs,
        colour: isColour(cfg.colour) ? cfg.colour : d.colour,
        divideBy,
        showNumber: typeof cfg.showNumber === 'boolean' ? cfg.showNumber : d.showNumber,
      };
    }
    case 'select':
    case 'multi_select': {
      const options = cfg.options === undefined ? [] : normaliseOptions(cfg.options, false);
      return { options, sort: cfg.sort === 'alphabetical' ? 'alphabetical' : 'manual' };
    }
    case 'status': {
      if (cfg.options === undefined) return d;
      const options = normaliseOptions(cfg.options, true);
      if (options.length === 0) return fail('invalid', 'A status needs at least one option.');
      return { options };
    }
    case 'date':
    case 'created_time':
    case 'last_edited_time':
      return {
        dateFormat: (DATE_FORMATS as readonly unknown[]).includes(cfg.dateFormat) ? cfg.dateFormat : d.dateFormat,
        timeFormat: cfg.timeFormat === '24_hour' || cfg.timeFormat === '12_hour' ? cfg.timeFormat : d.timeFormat,
      };
    case 'unique_id': {
      let prefix = '';
      if (cfg.prefix !== undefined) {
        if (typeof cfg.prefix !== 'string') return fail('invalid', 'The prefix must be text.');
        prefix = cfg.prefix.trim();
        if (!/^[A-Za-z0-9-]*$/.test(prefix)) return fail('invalid', 'A prefix can only have letters, digits and hyphens.');
        if (prefix.length > 10) return fail('invalid', 'A prefix can have at most 10 characters.');
      }
      let next = 1;
      if (cfg.next !== undefined) {
        if (typeof cfg.next !== 'number' || !Number.isInteger(cfg.next) || cfg.next < 1) {
          return fail('invalid', 'The next number must be a whole number from 1.');
        }
        next = cfg.next;
      }
      return { prefix, next };
    }
    default:
      return {};
  }
}

// ---------- values ----------

function configOptions(config: Record<string, unknown>): Array<{ id: string; name: string; colour: string; group?: string }> {
  const raw = config.options;
  if (!Array.isArray(raw)) return [];
  const out: Array<{ id: string; name: string; colour: string; group?: string }> = [];
  for (const o of raw) {
    if (isObject(o) && typeof o.id === 'string' && typeof o.name === 'string') {
      out.push({
        id: o.id,
        name: o.name,
        colour: typeof o.colour === 'string' ? o.colour : 'default',
        group: typeof o.group === 'string' ? o.group : undefined,
      });
    }
  }
  return out;
}

const CURRENCY_CODES = /^([+-]?)(rs|lkr|inr|usd|eur|gbp|aud|cad|sgd|aed|jpy)\.?/i;

/** A number typed as text (readNumber). `loose` also reads amounts such as "Rs. 1,500" and "25%". */
function parseNumberText(raw: string, loose: boolean): number | null {
  let s = raw.trim();
  if (loose) {
    s = s.replace(/\s+/g, '').replace(CURRENCY_MARKS, '').replace(CURRENCY_CODES, '$1').replace(/\/[-=]$/, '');
    if (s.endsWith('%')) s = s.slice(0, -1);
  }
  return readNumber(s);
}

function inlineIsEmpty(nodes: InlineNode[]): boolean {
  return nodes.every((n) => n.type === 'text' && n.text === '');
}

function normaliseDateValue(raw: unknown): DateValue | null {
  if (!isObject(raw)) return fail('invalid', 'A date needs a start.');
  const start = raw.start;
  if (!isDateString(start)) return fail('invalid', 'The start date is not a real date (use YYYY-MM-DD, optionally with THH:mm).');
  const end = raw.end;
  if (end === undefined || end === null || end === '') return { start, end: null };
  if (!isDateString(end)) return fail('invalid', 'The end date is not a real date (use YYYY-MM-DD, optionally with THH:mm).');
  if (hasTime(start) !== hasTime(end)) return fail('invalid', 'The start and end must both have a time, or both have none.');
  if (end < start) return fail('invalid', 'The end date cannot be before the start date.');
  return { start, end };
}

/**
 * Checks a value typed or sent for a property and returns the form it is stored in, or null when
 * the value is empty (the caller then deletes the value row). Refuses a wrong shape.
 */
export function normaliseValue(type: PropertyType, config: Record<string, unknown>, raw: unknown): unknown | null {
  switch (type) {
    case 'title': {
      if (raw === null || raw === undefined) return '';
      if (typeof raw !== 'string') return fail('invalid', 'A title must be text.');
      const t = raw.replace(/\r\n|\r|\n/g, ' ');
      if (t.length > MAX_TITLE) return fail('invalid', `A title can have at most ${MAX_TITLE} characters.`);
      return t;
    }
    case 'text': {
      if (raw === null || raw === undefined) return null;
      let nodes: InlineNode[];
      if (typeof raw === 'string') {
        nodes = raw === '' ? [] : [{ type: 'text', text: raw }];
      } else if (Array.isArray(raw)) {
        for (const n of raw) {
          if (!isObject(n) || typeof n.type !== 'string') return fail('invalid', 'Each piece of text must be an object with a type.');
          if (n.type === 'text' && typeof n.text !== 'string') return fail('invalid', 'A text piece needs its text.');
        }
        nodes = raw as InlineNode[];
      } else {
        return fail('invalid', 'Text must be a string or a list of pieces.');
      }
      if (inlinePlainText(nodes).length > MAX_TEXT) return fail('invalid', `Text can have at most ${MAX_TEXT} characters.`);
      return inlineIsEmpty(nodes) ? null : nodes;
    }
    case 'number': {
      if (raw === null || raw === undefined || raw === '') return null;
      if (typeof raw === 'number') {
        if (!Number.isFinite(raw)) return fail('invalid', 'A number must be finite.');
        return raw + 0;
      }
      if (typeof raw === 'string') {
        if (raw.trim() === '') return null;
        const n = parseNumberText(raw, false);
        if (n === null) return fail('invalid', `"${raw}" is not a number.`);
        return n;
      }
      return fail('invalid', 'A number must be a number.');
    }
    case 'select':
    case 'status': {
      if (raw === null || raw === undefined || raw === '') return null;
      if (typeof raw !== 'string') return fail('invalid', 'An option must be given by its id.');
      if (!configOptions(config).some((o) => o.id === raw)) return fail('invalid', 'That option does not exist.');
      return raw;
    }
    case 'multi_select': {
      if (raw === null || raw === undefined) return null;
      if (!Array.isArray(raw)) return fail('invalid', 'Options must be a list of ids.');
      const known = new Set(configOptions(config).map((o) => o.id));
      const out: string[] = [];
      for (const id of raw) {
        if (typeof id !== 'string' || !known.has(id)) return fail('invalid', 'One of those options does not exist.');
        if (!out.includes(id)) out.push(id);
      }
      return out.length === 0 ? null : out;
    }
    case 'date': {
      if (raw === null || raw === undefined) return null;
      return normaliseDateValue(raw);
    }
    case 'checkbox': {
      if (raw === null || raw === undefined || raw === false) return null;
      if (raw === true) return true;
      return fail('invalid', 'A checkbox is either checked or not.');
    }
    case 'url':
    case 'email':
    case 'phone': {
      if (raw === null || raw === undefined) return null;
      if (typeof raw !== 'string') return fail('invalid', 'This must be text.');
      const t = raw.trim();
      if (t === '') return null;
      if (t.length > MAX_SHORT_TEXT) return fail('invalid', `This can have at most ${MAX_SHORT_TEXT} characters.`);
      return t;
    }
    case 'files': {
      if (raw === null || raw === undefined) return null;
      if (!Array.isArray(raw)) return fail('invalid', 'Files must be a list.');
      const out: FileRef[] = [];
      for (const f of raw) {
        if (!isObject(f) || typeof f.fileId !== 'string' || typeof f.name !== 'string') {
          return fail('invalid', 'Each file needs a fileId and a name.');
        }
        out.push({ fileId: f.fileId, name: f.name });
      }
      return out.length === 0 ? null : out;
    }
    case 'created_time':
    case 'last_edited_time':
    case 'unique_id':
      return fail('invalid', 'This value is worked out by the app.');
    default:
      return fail('invalid', 'Unknown property type.');
  }
}

/** The text a value shows as, for search and for changing the type. Empty or missing gives ''. */
export function plainText(type: PropertyType, config: Record<string, unknown>, value: unknown): string {
  if (value === undefined || value === null) return '';
  switch (type) {
    case 'title':
    case 'url':
    case 'email':
    case 'phone':
      return typeof value === 'string' ? value : '';
    case 'text':
      if (Array.isArray(value)) return inlinePlainText(value as InlineNode[]);
      return typeof value === 'string' ? value : '';
    case 'number':
    case 'unique_id':
      return typeof value === 'number' ? String(value) : '';
    case 'select':
    case 'status':
      return configOptions(config).find((o) => o.id === value)?.name ?? '';
    case 'multi_select': {
      if (!Array.isArray(value)) return '';
      const options = configOptions(config);
      const names: string[] = [];
      for (const id of value) {
        const found = options.find((o) => o.id === id);
        if (found) names.push(found.name);
      }
      return names.join(', ');
    }
    case 'date': {
      if (!isObject(value) || typeof value.start !== 'string') return '';
      return typeof value.end === 'string' && value.end !== '' ? `${value.start} → ${value.end}` : value.start;
    }
    case 'checkbox':
      return value === true ? 'Yes' : '';
    case 'files':
      return Array.isArray(value)
        ? value.filter((f): f is FileRef => isObject(f) && typeof f.name === 'string').map((f) => f.name).join(', ')
        : '';
    case 'created_time':
    case 'last_edited_time':
      return typeof value === 'string' ? value : '';
    default:
      return '';
  }
}

// ---------- changing the type of a column ----------

type Source = { type: PropertyType; config: Record<string, unknown> };

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function localDayOfIso(iso: string): string | null {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return `${String(d.getFullYear()).padStart(4, '0')}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

/** An option name made from free text: commas become spaces, spaces collapse, at most 100 characters. */
function optionName(text: string): string {
  return text.replace(/,/g, ' ').replace(/\s+/g, ' ').trim().slice(0, MAX_OPTION_NAME).trim();
}

/** Distinct names (ignoring case, first seen first) become options; returns the id each name maps to. */
function optionsFromNames(names: string[], withGroup: boolean): { options: Array<SelectOption & { group?: StatusGroup }>; idByKey: Map<string, string> } {
  const options: Array<SelectOption & { group?: StatusGroup }> = [];
  const idByKey = new Map<string, string>();
  for (const raw of names) {
    const name = optionName(raw);
    if (name === '') continue;
    const key = name.toLowerCase();
    if (idByKey.has(key)) continue;
    const id = uuidv7();
    idByKey.set(key, id);
    const option: SelectOption & { group?: StatusGroup } = { id, name, colour: nextColour(options) };
    if (withGroup) option.group = 'todo';
    options.push(option);
  }
  return { options, idByKey };
}

function keepOptions(from: Source, withGroup: boolean): Array<SelectOption & { group?: StatusGroup }> {
  return configOptions(from.config).map((o) => {
    const option: SelectOption & { group?: StatusGroup } = { id: o.id, name: o.name, colour: isColour(o.colour) ? o.colour : 'default' };
    if (withGroup) option.group = 'todo';
    return option;
  });
}

function firstId(value: unknown): string | null {
  if (typeof value === 'string' && value !== '') return value;
  if (Array.isArray(value)) {
    const first = value.find((v) => typeof v === 'string' && v !== '');
    return typeof first === 'string' ? first : null;
  }
  return null;
}

/**
 * Changes the type of a whole column. Keys of `values` are page ids; the result has the same keys,
 * null meaning empty. Computed types come back with null everywhere (the caller fills them).
 * Our own rules (no source gives them) are in the module notes of the spec; to title is refused.
 */
export function convertValues(
  from: Source,
  toType: PropertyType,
  values: Map<string, unknown>,
): { config: Record<string, unknown>; values: Map<string, unknown | null> } {
  const out = new Map<string, unknown | null>();

  if (from.type === toType) {
    for (const [k, v] of values) out.set(k, v === undefined ? null : v);
    return { config: normaliseConfig(toType, from.config), values: out };
  }
  if (toType === 'title') return fail('invalid', 'A property cannot be changed into the title.');
  if ((COMPUTED_TYPES as readonly PropertyType[]).includes(toType)) {
    for (const k of values.keys()) out.set(k, null);
    return { config: defaultConfig(toType), values: out };
  }

  const text = (v: unknown): string => plainText(from.type, from.config, v);

  switch (toType) {
    case 'text': {
      for (const [k, v] of values) {
        const t = text(v).slice(0, MAX_TEXT);
        out.set(k, t === '' ? null : [{ type: 'text', text: t }]);
      }
      return { config: defaultConfig(toType), values: out };
    }
    case 'url':
    case 'email':
    case 'phone': {
      for (const [k, v] of values) {
        const t = text(v).trim().slice(0, MAX_SHORT_TEXT);
        out.set(k, t === '' ? null : t);
      }
      return { config: defaultConfig(toType), values: out };
    }
    case 'number': {
      const textLike = ['title', 'text', 'url', 'email', 'phone', 'select', 'status'].includes(from.type);
      for (const [k, v] of values) {
        let n: number | null = null;
        if (textLike) n = parseNumberText(text(v), true);
        else if (from.type === 'checkbox') n = v === true ? 1 : null;
        else if (from.type === 'unique_id') n = typeof v === 'number' && Number.isFinite(v) ? v : null;
        out.set(k, n);
      }
      return { config: defaultConfig(toType), values: out };
    }
    case 'select': {
      if (from.type === 'multi_select' || from.type === 'status') {
        const sort = from.type === 'multi_select' ? from.config.sort : undefined;
        const config = normaliseConfig('select', { options: keepOptions(from, false), sort });
        for (const [k, v] of values) out.set(k, firstId(v));
        return { config, values: out };
      }
      const names = [...values.values()].map((v) => text(v));
      const { options, idByKey } = optionsFromNames(names, false);
      for (const [k, v] of values) {
        const name = optionName(text(v));
        out.set(k, name === '' ? null : (idByKey.get(name.toLowerCase()) ?? null));
      }
      return { config: normaliseConfig('select', { options }), values: out };
    }
    case 'multi_select': {
      if (from.type === 'select' || from.type === 'status') {
        const sort = from.type === 'select' ? from.config.sort : undefined;
        const config = normaliseConfig('multi_select', { options: keepOptions(from, false), sort });
        for (const [k, v] of values) {
          const id = firstId(v);
          out.set(k, id === null ? null : [id]);
        }
        return { config, values: out };
      }
      const pieces = new Map<string, string[]>();
      const all: string[] = [];
      for (const [k, v] of values) {
        const parts = text(v).split(',').map(optionName).filter((p) => p !== '');
        pieces.set(k, parts);
        all.push(...parts);
      }
      const { options, idByKey } = optionsFromNames(all, false);
      for (const [k, parts] of pieces) {
        const ids: string[] = [];
        for (const p of parts) {
          const id = idByKey.get(p.toLowerCase());
          if (id !== undefined && !ids.includes(id)) ids.push(id);
        }
        out.set(k, ids.length === 0 ? null : ids);
      }
      return { config: normaliseConfig('multi_select', { options }), values: out };
    }
    case 'status': {
      if (from.type === 'select' || from.type === 'multi_select') {
        const options = keepOptions(from, true) as StatusOption[];
        const taken = new Set(options.map((o) => o.name.toLowerCase()));
        for (const def of defaultStatusOptions()) {
          if (!taken.has(def.name.toLowerCase())) options.push(def);
        }
        for (const [k, v] of values) out.set(k, firstId(v));
        return { config: normaliseConfig('status', { options }), values: out };
      }
      const names = [...values.values()].map((v) => text(v));
      const { options, idByKey } = optionsFromNames(names, true);
      for (const [k, v] of values) {
        const name = optionName(text(v));
        out.set(k, name === '' ? null : (idByKey.get(name.toLowerCase()) ?? null));
      }
      // A status must keep one option: with nothing to build from, the three defaults stand in.
      return { config: options.length === 0 ? defaultConfig('status') : normaliseConfig('status', { options }), values: out };
    }
    case 'checkbox': {
      for (const [k, v] of values) out.set(k, TRUTHY_WORDS.includes(text(v).trim().toLowerCase()) ? true : null);
      return { config: defaultConfig(toType), values: out };
    }
    case 'date': {
      const fromInstant = from.type === 'created_time' || from.type === 'last_edited_time';
      for (const [k, v] of values) {
        let day: string | null = null;
        const t = text(v);
        if (fromInstant) {
          day = t === '' ? null : localDayOfIso(t);
        } else {
          const m = /^(\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2})?)(?!\d)(?: → (\S+)$)?/.exec(t.trim());
          if (m && isDateString(m[1])) day = m[1];
          // a span written out as text (plainText) comes back as a span
          if (day !== null && isDateString(m![2]) && hasTime(m![2]!) === hasTime(day) && m![2]! >= day) {
            out.set(k, { start: day, end: m![2] });
            continue;
          }
        }
        out.set(k, day === null ? null : { start: day, end: null });
      }
      return { config: defaultConfig(toType), values: out };
    }
    case 'files': {
      for (const k of values.keys()) out.set(k, null);
      return { config: defaultConfig(toType), values: out };
    }
    default:
      return fail('invalid', 'Unknown property type.');
  }
}

/**
 * How many values a change of type would lose or cut short: they come out empty, or read
 * differently from what was there. Asked before the change, so the person can say no.
 */
export function countLost(from: Source, toType: PropertyType, values: Map<string, unknown>): { filled: number; lost: number } {
  const filled = [...values].filter(([, v]) => plainText(from.type, from.config, v) !== '');
  if ((COMPUTED_TYPES as readonly PropertyType[]).includes(from.type) || filled.length === 0) return { filled: filled.length, lost: 0 };
  const to = convertValues(from, toType, values);
  const plain = (s: string): string => s.replace(/[\s,]+/g, '').toLowerCase();
  let lost = 0;
  for (const [k, v] of filled) {
    const now = to.values.get(k);
    if (now === null || now === undefined) lost += 1;
    else if (toType !== 'number' && toType !== 'checkbox' && plain(plainText(from.type, from.config, v)) !== plain(plainText(toType, to.config, now))) lost += 1;
  }
  return { filled: filled.length, lost };
}
