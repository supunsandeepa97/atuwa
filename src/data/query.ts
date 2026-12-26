// Filter, sort, search and footer calculations over rows already loaded in memory (databases,
// phase 2). Pure: no database, no clock. Anything that needs "today" takes `now: Date`.
import type {
  CalcResult,
  Calculation,
  Condition,
  FilterGroup,
  FilterNode,
  FilterRule,
  LoadLimit,
  Property,
  PropertyType,
  QueryResult,
  RowData,
  SortRule,
  ViewColumn,
  ViewConfig,
  ViewLayout,
} from './dbtypes.ts';
import { MAX_FILTER_DEPTH, RELATIVE_DATES } from './dbtypes.ts';
import { uuidv7 } from './ids.ts';
import { plainText } from './propertyTypes.ts';
import { calculationsFor, conditionsFor } from './dbrules.ts';

// ---------- values ----------

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const TEXT_LIKE: readonly PropertyType[] = ['title', 'text', 'url', 'email', 'phone'];
const DATE_LIKE: readonly PropertyType[] = ['date', 'created_time', 'last_edited_time'];

function isTextLike(type: PropertyType): boolean {
  return TEXT_LIKE.includes(type);
}

/** The value of one property in one row. undefined means empty. */
export function rowValue(row: RowData, prop: Property): unknown {
  if (prop.type === 'title') return row.title;
  if (prop.type === 'created_time') return row.createdAt;
  if (prop.type === 'last_edited_time') return row.updatedAt;
  return row.values[prop.id];
}

function inlineIsEmpty(nodes: unknown[]): boolean {
  return nodes.every((n) => isObject(n) && n.type === 'text' && n.text === '');
}

export function isEmptyValue(type: PropertyType, value: unknown): boolean {
  if (value === undefined || value === null) return true;
  switch (type) {
    case 'checkbox':
      return value !== true;
    case 'text':
      if (Array.isArray(value)) return inlineIsEmpty(value);
      return value === '';
    case 'multi_select':
    case 'files':
      return Array.isArray(value) ? value.length === 0 : true;
    case 'date':
      return !isObject(value) || typeof value.start !== 'string' || value.start === '';
    case 'number':
    case 'unique_id':
      return typeof value !== 'number' || Number.isNaN(value);
    default:
      return value === '';
  }
}

function norm(text: string): string {
  return text.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
}

function pad(n: number, width = 2): string {
  return String(n).padStart(width, '0');
}

function dayString(d: Date): string {
  return `${pad(d.getFullYear(), 4)}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function localDayOfIso(iso: string): string | null {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : dayString(d);
}

// ---------- what each type offers ----------

export { conditionsFor, calculationsFor } from './dbrules.ts';

// ---------- view configuration ----------

const LOAD_LIMITS: readonly number[] = [10, 25, 50, 100];

function propsMap(properties: Property[]): Map<string, Property> {
  return new Map(properties.map((p) => [p.id, p]));
}

function normaliseRule(raw: Record<string, unknown>, props: Map<string, Property>): FilterRule | null {
  if (typeof raw.propertyId !== 'string') return null;
  const prop = props.get(raw.propertyId);
  if (!prop) return null;
  if (typeof raw.condition !== 'string' || !conditionsFor(prop.type).includes(raw.condition as Condition)) return null;
  const rule: FilterRule = {
    kind: 'rule',
    id: typeof raw.id === 'string' && raw.id !== '' ? raw.id : uuidv7(),
    propertyId: prop.id,
    condition: raw.condition as Condition,
  };
  if (raw.value !== undefined) rule.value = raw.value;
  return rule;
}

function normaliseGroup(raw: Record<string, unknown>, props: Map<string, Property>, depth: number): FilterGroup | null {
  const items: FilterNode[] = [];
  const rawItems = Array.isArray(raw.items) ? raw.items : [];
  for (const item of rawItems) {
    if (!isObject(item)) continue;
    if (item.kind === 'rule') {
      const rule = normaliseRule(item, props);
      if (rule) items.push(rule);
    } else if (item.kind === 'group') {
      if (depth + 1 > MAX_FILTER_DEPTH) continue;
      const group = normaliseGroup(item, props, depth + 1);
      if (group && group.items.length > 0) items.push(group);
    }
  }
  return {
    kind: 'group',
    id: typeof raw.id === 'string' && raw.id !== '' ? raw.id : uuidv7(),
    op: raw.op === 'or' ? 'or' : 'and',
    items,
  };
}

function normaliseFilter(raw: unknown, props: Map<string, Property>): FilterGroup | null {
  if (!isObject(raw)) return null;
  let root: FilterGroup | null = null;
  if (raw.kind === 'group') {
    root = normaliseGroup(raw, props, 1);
  } else if (raw.kind === 'rule') {
    root = normaliseGroup({ kind: 'group', op: 'and', items: [raw] }, props, 1);
  }
  return root && root.items.length > 0 ? root : null;
}

/** Fills the defaults of a stored view config and drops anything that no longer fits the live properties. */
export function viewConfig(raw: unknown, layout: ViewLayout, properties: Property[]): ViewConfig {
  const cfg: Record<string, unknown> = isObject(raw) ? raw : {};
  const props = propsMap(properties);
  const showTitle = layout === 'table' || layout === 'list';

  const columns: ViewColumn[] = [];
  const seen = new Set<string>();
  if (Array.isArray(cfg.columns)) {
    for (const c of cfg.columns) {
      if (!isObject(c) || typeof c.propertyId !== 'string') continue;
      const prop = props.get(c.propertyId);
      if (!prop || seen.has(prop.id)) continue;
      seen.add(prop.id);
      const col: ViewColumn = { propertyId: prop.id, visible: typeof c.visible === 'boolean' ? c.visible : layout === 'table' };
      if (typeof c.width === 'number' && Number.isInteger(c.width) && c.width >= 40 && c.width <= 1200) col.width = c.width;
      if (typeof c.wrap === 'boolean') col.wrap = c.wrap;
      columns.push(col);
    }
  }
  for (const p of properties) {
    if (!seen.has(p.id)) {
      seen.add(p.id);
      columns.push({ propertyId: p.id, visible: layout === 'table' });
    }
  }
  if (showTitle) {
    for (const col of columns) {
      if (props.get(col.propertyId)?.type === 'title') col.visible = true;
    }
  }

  const sorts: SortRule[] = [];
  const sortSeen = new Set<string>();
  if (Array.isArray(cfg.sorts)) {
    for (const s of cfg.sorts) {
      if (!isObject(s) || typeof s.propertyId !== 'string') continue;
      if (!props.has(s.propertyId) || sortSeen.has(s.propertyId)) continue;
      if (s.direction !== 'ascending' && s.direction !== 'descending') continue;
      sortSeen.add(s.propertyId);
      sorts.push({ propertyId: s.propertyId, direction: s.direction });
    }
  }

  const calculations: Record<string, Calculation> = {};
  if (isObject(cfg.calculations)) {
    for (const [propertyId, calc] of Object.entries(cfg.calculations)) {
      const prop = props.get(propertyId);
      if (prop && typeof calc === 'string' && calculationsFor(prop.type).includes(calc as Calculation)) {
        calculations[propertyId] = calc as Calculation;
      }
    }
  }

  const defaultOpen = layout === 'gallery' || layout === 'calendar' ? 'center' : 'side';
  return {
    columns,
    filter: normaliseFilter(cfg.filter, props),
    sorts,
    openIn: cfg.openIn === 'side' || cfg.openIn === 'center' || cfg.openIn === 'full' ? cfg.openIn : defaultOpen,
    loadLimit: (typeof cfg.loadLimit === 'number' && LOAD_LIMITS.includes(cfg.loadLimit) ? cfg.loadLimit : 50) as LoadLimit,
    calculations,
    wrapAll: typeof cfg.wrapAll === 'boolean' ? cfg.wrapAll : false,
    showPageIcon: typeof cfg.showPageIcon === 'boolean' ? cfg.showPageIcon : true,
  };
}

// ---------- filtering ----------

const NO_VALUE_CONDITIONS: readonly Condition[] = [
  'is_empty', 'is_not_empty', 'past_week', 'past_month', 'past_year', 'this_week', 'next_week', 'next_month', 'next_year',
];

function addDays(day: Date, n: number): Date {
  return new Date(day.getFullYear(), day.getMonth(), day.getDate() + n);
}

/** Same day of another month; a day that does not exist there (31 March -> February) becomes the month's last day. */
function addMonths(day: Date, n: number): Date {
  const first = new Date(day.getFullYear(), day.getMonth() + n, 1);
  const last = new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate();
  return new Date(first.getFullYear(), first.getMonth(), Math.min(day.getDate(), last));
}

function today(now: Date): Date {
  return new Date(now.getFullYear(), now.getMonth(), now.getDate());
}

function resolveRelative(rel: string, now: Date): string | null {
  const t = today(now);
  switch (rel) {
    case 'today': return dayString(t);
    case 'tomorrow': return dayString(addDays(t, 1));
    case 'yesterday': return dayString(addDays(t, -1));
    case 'one_week_ago': return dayString(addDays(t, -7));
    case 'one_week_from_now': return dayString(addDays(t, 7));
    case 'one_month_ago': return dayString(addMonths(t, -1));
    case 'one_month_from_now': return dayString(addMonths(t, 1));
    default: return null;
  }
}

function dateRuleTarget(value: unknown, now: Date): string | null {
  if (!isObject(value)) return null;
  if (value.kind === 'exact' && typeof value.date === 'string' && /^\d{4}-\d{2}-\d{2}/.test(value.date)) {
    return value.date.slice(0, 10);
  }
  if (value.kind === 'relative' && typeof value.rel === 'string' && (RELATIVE_DATES as readonly string[]).includes(value.rel)) {
    return resolveRelative(value.rel, now);
  }
  return null;
}

function relativeRange(condition: Condition, now: Date): [string, string] | null {
  const t = today(now);
  switch (condition) {
    case 'past_week': return [dayString(addDays(t, -7)), dayString(t)];
    case 'past_month': return [dayString(addMonths(t, -1)), dayString(t)];
    case 'past_year': return [dayString(addMonths(t, -12)), dayString(t)];
    case 'next_week': return [dayString(t), dayString(addDays(t, 7))];
    case 'next_month': return [dayString(t), dayString(addMonths(t, 1))];
    case 'next_year': return [dayString(t), dayString(addMonths(t, 12))];
    case 'this_week': {
      const sinceMonday = (t.getDay() + 6) % 7;
      const monday = addDays(t, -sinceMonday);
      return [dayString(monday), dayString(addDays(monday, 6))];
    }
    default: return null;
  }
}

/** The local calendar day a date, created or edited value falls on; null when empty. */
function dayOfValue(type: PropertyType, value: unknown): string | null {
  if (type === 'date') {
    return isObject(value) && typeof value.start === 'string' && value.start.length >= 10 ? value.start.slice(0, 10) : null;
  }
  return typeof value === 'string' && value !== '' ? localDayOfIso(value) : null;
}

function stringList(value: unknown): string[] {
  if (typeof value === 'string') return value === '' ? [] : [value];
  if (Array.isArray(value)) return value.filter((v): v is string => typeof v === 'string' && v !== '');
  return [];
}

/** The picked options that still exist: a deleted one no longer filters anything. */
function liveOptions(prop: Property, value: unknown): string[] {
  const known = new Set(optionsOf(prop).map((o) => o.id));
  return stringList(value).filter((id) => known.has(id));
}

/** Does one rule accept a row? A rule that still needs its value and has none accepts every row. */
function matchesRule(row: RowData, rule: FilterRule, prop: Property, now: Date): boolean {
  const type = prop.type;
  const cond = rule.condition;
  const value = rowValue(row, prop);
  const empty = isEmptyValue(type, value);

  if (cond === 'is_empty') return empty;
  if (cond === 'is_not_empty') return !empty;

  if (isTextLike(type)) {
    if (typeof rule.value !== 'string' || rule.value === '') return true;
    const cell = norm(plainText(type, prop.config, value));
    const want = norm(rule.value);
    switch (cond) {
      case 'contains': return cell.includes(want);
      case 'not_contains': return !cell.includes(want);
      case 'equals': return cell === want;
      case 'not_equals': return cell !== want;
      case 'starts_with': return cell.startsWith(want);
      case 'ends_with': return cell.endsWith(want);
      default: return true;
    }
  }

  if (type === 'number' || type === 'unique_id') {
    if (typeof rule.value !== 'number' || !Number.isFinite(rule.value)) return true;
    const n = typeof value === 'number' ? value : null;
    if (cond === 'not_equals') return n === null || n !== rule.value;
    if (n === null) return false;
    switch (cond) {
      case 'equals': return n === rule.value;
      case 'gt': return n > rule.value;
      case 'gte': return n >= rule.value;
      case 'lt': return n < rule.value;
      case 'lte': return n <= rule.value;
      default: return true;
    }
  }

  if (type === 'select' || type === 'status') {
    const ids = liveOptions(prop, rule.value);
    if (ids.length === 0) return true;
    const hit = typeof value === 'string' && ids.includes(value);
    if (cond === 'equals') return hit;
    if (cond === 'not_equals') return !hit;
    return true;
  }

  if (type === 'multi_select') {
    const ids = liveOptions(prop, rule.value);
    if (ids.length === 0) return true;
    const hit = Array.isArray(value) && value.some((v) => typeof v === 'string' && ids.includes(v));
    if (cond === 'contains') return hit;
    if (cond === 'not_contains') return !hit;
    return true;
  }

  if (type === 'checkbox') {
    if (typeof rule.value !== 'boolean') return true;
    const checked = value === true;
    if (cond === 'equals') return checked === rule.value;
    if (cond === 'not_equals') return checked !== rule.value;
    return true;
  }

  if (DATE_LIKE.includes(type)) {
    const day = dayOfValue(type, value);
    if (NO_VALUE_CONDITIONS.includes(cond)) {
      const range = relativeRange(cond, now);
      if (range === null || day === null) return false;
      return day >= range[0] && day <= range[1];
    }
    const target = dateRuleTarget(rule.value, now);
    if (target === null) return true;
    if (day === null) return false;
    switch (cond) {
      case 'equals': return day === target;
      case 'before': return day < target;
      case 'after': return day > target;
      case 'on_or_before': return day <= target;
      case 'on_or_after': return day >= target;
      default: return true;
    }
  }

  return true;
}

function matchesNode(row: RowData, node: FilterNode, props: Map<string, Property>, now: Date): boolean | null {
  if (node.kind === 'rule') {
    const prop = props.get(node.propertyId);
    return prop ? matchesRule(row, node, prop, now) : true;
  }
  const results: boolean[] = [];
  for (const item of node.items) {
    const r = matchesNode(row, item, props, now);
    if (r !== null) results.push(r);
  }
  if (node.items.length === 0 || results.length === 0) return null; // an empty group says nothing
  return node.op === 'and' ? results.every(Boolean) : results.some(Boolean);
}

/** Does a row pass the filter? No filter, or an empty one, accepts every row. */
export function matchesFilter(row: RowData, filter: FilterGroup | null, props: Map<string, Property>, now: Date): boolean {
  if (filter === null) return true;
  return matchesNode(row, filter, props, now) ?? true;
}

// ---------- sorting ----------

const collator = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });
const GROUP_RANK: Record<string, number> = { todo: 0, in_progress: 1, complete: 2 };

type Opt = { id: string; name: string; group?: string };

function optionsOf(prop: Property): Opt[] {
  const raw = prop.config.options;
  if (!Array.isArray(raw)) return [];
  return raw.filter((o): o is Opt => isObject(o) && typeof o.id === 'string' && typeof o.name === 'string');
}

function cmpNumber(a: number, b: number): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function cmpString(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Compares two non-empty values of a property (checkbox values are always present: unchecked is a value). */
function compareValues(prop: Property, a: unknown, b: unknown): number {
  const type = prop.type;
  if (isTextLike(type)) return collator.compare(plainText(type, prop.config, a), plainText(type, prop.config, b));
  switch (type) {
    case 'number':
    case 'unique_id':
      return cmpNumber(a as number, b as number);
    case 'checkbox':
      return cmpNumber(a === true ? 1 : 0, b === true ? 1 : 0);
    case 'select': {
      const options = optionsOf(prop);
      if (prop.config.sort === 'alphabetical') {
        const name = (id: unknown) => options.find((o) => o.id === id)?.name ?? '';
        return collator.compare(name(a), name(b));
      }
      const index = (id: unknown) => {
        const i = options.findIndex((o) => o.id === id);
        return i === -1 ? options.length : i;
      };
      return cmpNumber(index(a), index(b));
    }
    case 'multi_select': {
      const options = optionsOf(prop);
      const la = Array.isArray(a) ? a : [];
      const lb = Array.isArray(b) ? b : [];
      const alpha = prop.config.sort === 'alphabetical';
      const name = (id: unknown) => options.find((o) => o.id === id)?.name ?? '';
      const index = (id: unknown) => {
        const i = options.findIndex((o) => o.id === id);
        return i === -1 ? options.length : i;
      };
      for (let i = 0; i < Math.min(la.length, lb.length); i += 1) {
        const c = alpha ? collator.compare(name(la[i]), name(lb[i])) : cmpNumber(index(la[i]), index(lb[i]));
        if (c !== 0) return c;
      }
      return cmpNumber(la.length, lb.length);
    }
    case 'status': {
      const options = optionsOf(prop);
      const find = (id: unknown) => options.findIndex((o) => o.id === id);
      const ia = find(a);
      const ib = find(b);
      const ga = ia === -1 ? 3 : (GROUP_RANK[options[ia].group ?? 'todo'] ?? 0);
      const gb = ib === -1 ? 3 : (GROUP_RANK[options[ib].group ?? 'todo'] ?? 0);
      if (ga !== gb) return cmpNumber(ga, gb);
      return cmpNumber(ia === -1 ? options.length : ia, ib === -1 ? options.length : ib);
    }
    case 'date': {
      const da = a as { start: string; end: string | null };
      const db = b as { start: string; end: string | null };
      return cmpString(da.start, db.start) || cmpString(da.end ?? '', db.end ?? '');
    }
    case 'created_time':
    case 'last_edited_time':
      return cmpString(String(a), String(b));
    case 'files':
      return cmpNumber((a as unknown[]).length, (b as unknown[]).length);
    default:
      return 0;
  }
}

/** A sorted copy. Empty values go last in both directions; ties fall back to position, then id. */
export function sortRows(rows: RowData[], sorts: SortRule[], props: Map<string, Property>): RowData[] {
  const rules = sorts
    .map((s) => ({ prop: props.get(s.propertyId), sign: s.direction === 'descending' ? -1 : 1 }))
    .filter((r): r is { prop: Property; sign: number } => r.prop !== undefined);
  const compare = (x: RowData, y: RowData): number => {
    for (const { prop, sign } of rules) {
      const a = rowValue(x, prop);
      const b = rowValue(y, prop);
      const skipEmpty = prop.type !== 'checkbox';
      const ea = skipEmpty && isEmptyValue(prop.type, a);
      const eb = skipEmpty && isEmptyValue(prop.type, b);
      if (ea && eb) continue;
      if (ea) return 1;
      if (eb) return -1;
      const c = compareValues(prop, a, b);
      if (c !== 0) return c * sign;
    }
    return cmpString(x.position, y.position) || cmpString(x.id, y.id);
  };
  return [...rows].sort(compare);
}

// ---------- search ----------

/** Rows whose title or any value contains the text (ignoring case and accents). Blank text keeps every row. */
export function searchRows(rows: RowData[], text: string, props: Property[]): RowData[] {
  const want = norm(text.trim());
  if (want === '') return rows;
  const searchable = props.filter((p) => p.type !== 'created_time' && p.type !== 'last_edited_time');
  return rows.filter((row) => {
    if (norm(row.title).includes(want)) return true;
    return searchable.some((p) => norm(plainText(p.type, p.config, rowValue(row, p))).includes(want));
  });
}

// ---------- calculations ----------

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

function daysBetween(fromDay: string, toDay: string): number {
  const a = Date.UTC(Number(fromDay.slice(0, 4)), Number(fromDay.slice(5, 7)) - 1, Number(fromDay.slice(8, 10)));
  const b = Date.UTC(Number(toDay.slice(0, 4)), Number(toDay.slice(5, 7)) - 1, Number(toDay.slice(8, 10)));
  return Math.round((b - a) / 86400000);
}

/** One footer calculation over the rows given. A calculation the type does not offer gives {kind:'none'}. */
export function calculate(calc: Calculation, prop: Property, rows: RowData[]): CalcResult {
  const type = prop.type;
  if (!calculationsFor(type).includes(calc)) return { kind: 'none' };
  const n = rows.length;
  const values = rows.map((r) => rowValue(r, prop));
  const empties = values.filter((v) => isEmptyValue(type, v)).length;
  const present = values.filter((v) => !isEmptyValue(type, v));

  switch (calc) {
    case 'count_all':
      return { kind: 'number', value: n };
    case 'count_values': {
      let total = 0;
      for (const v of present) total += type === 'multi_select' || type === 'files' ? (v as unknown[]).length : 1;
      return { kind: 'number', value: total };
    }
    case 'count_unique': {
      const keys = new Set<string>();
      for (const v of present) {
        if (type === 'multi_select') for (const id of v as string[]) keys.add(id);
        else if (type === 'files') for (const f of v as Array<{ fileId: string }>) keys.add(f.fileId);
        else if (isTextLike(type)) keys.add(plainText(type, prop.config, v).toLowerCase());
        else if (type === 'date') keys.add((v as { start: string }).start);
        else keys.add(String(v));
      }
      return { kind: 'number', value: keys.size };
    }
    case 'count_empty':
      return { kind: 'number', value: empties };
    case 'count_not_empty':
      return { kind: 'number', value: n - empties };
    case 'percent_empty':
      return n === 0 ? { kind: 'none' } : { kind: 'percent', value: round1((empties / n) * 100) };
    case 'percent_not_empty':
      return n === 0 ? { kind: 'none' } : { kind: 'percent', value: round1(((n - empties) / n) * 100) };
    case 'sum':
    case 'average':
    case 'median':
    case 'min':
    case 'max':
    case 'range': {
      const nums = (present as number[]).filter((v) => typeof v === 'number').sort((a, b) => a - b);
      if (nums.length === 0) return { kind: 'none' };
      const sum = nums.reduce((s, v) => s + v, 0);
      const mid = Math.floor(nums.length / 2);
      const value =
        calc === 'sum' ? sum
        : calc === 'average' ? sum / nums.length
        : calc === 'median' ? (nums.length % 2 === 1 ? nums[mid] : (nums[mid - 1] + nums[mid]) / 2)
        : calc === 'min' ? nums[0]
        : calc === 'max' ? nums[nums.length - 1]
        : nums[nums.length - 1] - nums[0];
      return { kind: 'number', value };
    }
    case 'earliest_date':
    case 'latest_date':
    case 'date_range': {
      if (present.length === 0) return { kind: 'none' };
      const starts: string[] = [];
      const ends: string[] = [];
      for (const v of present) {
        if (type === 'date') {
          const d = v as { start: string; end: string | null };
          starts.push(d.start);
          ends.push(d.end ?? d.start);
        } else {
          starts.push(String(v));
          ends.push(String(v));
        }
      }
      starts.sort(cmpString);
      ends.sort(cmpString);
      const earliest = starts[0];
      const latest = ends[ends.length - 1];
      if (calc === 'earliest_date') return { kind: 'date', value: earliest };
      if (calc === 'latest_date') return { kind: 'date', value: latest };
      const dayA = type === 'date' ? earliest.slice(0, 10) : localDayOfIso(earliest);
      const dayB = type === 'date' ? latest.slice(0, 10) : localDayOfIso(latest);
      if (dayA === null || dayB === null) return { kind: 'none' };
      return { kind: 'days', value: daysBetween(dayA, dayB) };
    }
    case 'checked':
    case 'unchecked':
    case 'percent_checked':
    case 'percent_unchecked': {
      const checked = values.filter((v) => v === true).length;
      if (calc === 'checked') return { kind: 'number', value: checked };
      if (calc === 'unchecked') return { kind: 'number', value: n - checked };
      if (n === 0) return { kind: 'none' };
      return { kind: 'percent', value: round1(((calc === 'percent_checked' ? checked : n - checked) / n) * 100) };
    }
    default:
      return { kind: 'none' };
  }
}

// ---------- defaults for a new row ----------

/**
 * Values a new row gets so it shows in the filtered view. Only when the root is 'and', and only
 * its direct rules; the first rule on a property decides for that property.
 */
export function defaultsFromFilter(
  filter: FilterGroup | null,
  props: Map<string, Property>,
): { title?: string; values: Record<string, unknown> } {
  const out: { title?: string; values: Record<string, unknown> } = { values: {} };
  if (filter === null || filter.op !== 'and') return out;
  const seen = new Set<string>();
  for (const item of filter.items) {
    if (item.kind !== 'rule') continue;
    const prop = props.get(item.propertyId);
    if (!prop || seen.has(prop.id)) continue;
    seen.add(prop.id);
    const type = prop.type;
    const v = item.value;
    if (isTextLike(type)) {
      if (item.condition === 'equals' && typeof v === 'string' && v !== '') {
        if (type === 'title') out.title = v;
        else out.values[prop.id] = v;
      }
    } else if (type === 'number') {
      if (item.condition === 'equals' && typeof v === 'number' && Number.isFinite(v)) out.values[prop.id] = v;
    } else if (type === 'select' || type === 'status') {
      const ids = liveOptions(prop, v);
      if (item.condition === 'equals' && ids.length > 0) out.values[prop.id] = ids[0];
    } else if (type === 'multi_select') {
      const ids = liveOptions(prop, v);
      if (item.condition === 'contains' && ids.length > 0) out.values[prop.id] = ids;
    } else if (type === 'checkbox') {
      if ((item.condition === 'equals' && v === true) || (item.condition === 'not_equals' && v === false)) out.values[prop.id] = true;
    } else if (type === 'date') {
      if (item.condition === 'equals' && isObject(v) && v.kind === 'exact' && typeof v.date === 'string' && /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2})?$/.test(v.date)) {
        out.values[prop.id] = { start: v.date, end: null };
      }
    }
  }
  return out;
}

// ---------- the whole pipeline ----------

/** Filter, then search, then sort; the footer calculations cover every matching row, not only the loaded ones. */
export function runQuery(
  rows: RowData[],
  props: Property[],
  config: ViewConfig,
  opts: { search?: string; now: Date; limit?: number },
): QueryResult {
  const map = propsMap(props);
  let matching = rows.filter((r) => matchesFilter(r, config.filter, map, opts.now));
  matching = searchRows(matching, opts.search ?? '', props);
  const sorted = sortRows(matching, config.sorts, map);
  const calculations: Record<string, CalcResult> = {};
  for (const [propertyId, calc] of Object.entries(config.calculations)) {
    const prop = map.get(propertyId);
    if (prop) calculations[propertyId] = calculate(calc, prop, sorted);
  }
  const limit = opts.limit ?? config.loadLimit;
  return {
    rows: limit === 0 ? sorted : sorted.slice(0, limit),
    total: sorted.length,
    all: rows.length,
    calculations,
  };
}
