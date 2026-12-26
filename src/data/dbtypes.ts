// The contract for databases (phase 2). Types plus a few constant lists, no logic.
// Same conventions as types.ts: no enum, `import type`, `.ts` endings, plain data only.
// The types below describe the stored shapes.
import type { InlineNode } from './types.ts';

// ---------- property types ----------

/** Types built so far (D0, D1). Later milestones append (formula D2, relation and rollup D3). */
export const PROPERTY_TYPES = [
  'title',
  'text',
  'number',
  'select',
  'multi_select',
  'status',
  'date',
  'checkbox',
  'url',
  'email',
  'phone',
  'files',
  'created_time',
  'last_edited_time',
  'unique_id',
] as const;
export type PropertyType = (typeof PROPERTY_TYPES)[number];

/** Types whose value the app works out itself; a user never types into them. */
export const COMPUTED_TYPES: readonly PropertyType[] = ['created_time', 'last_edited_time', 'unique_id'];

/** The ten option colours (stored identifiers; the names shown are in the string list). */
export const OPTION_COLOURS = ['default', 'gray', 'brown', 'orange', 'yellow', 'green', 'blue', 'purple', 'pink', 'red'] as const;
export type OptionColour = (typeof OPTION_COLOURS)[number];

export interface SelectOption {
  id: string;
  name: string;
  colour: OptionColour;
}

export type StatusGroup = 'todo' | 'in_progress' | 'complete';
export interface StatusOption extends SelectOption {
  group: StatusGroup;
}

/** Number formats, mostly currencies. */
export const NUMBER_FORMATS = [
  'number', 'number_with_commas', 'percent',
  'dollar', 'australian_dollar', 'canadian_dollar', 'singapore_dollar', 'euro', 'pound', 'yen', 'ruble', 'rupee',
  'won', 'yuan', 'real', 'lira', 'rupiah', 'franc', 'hong_kong_dollar', 'new_zealand_dollar', 'krona', 'norwegian_krone',
  'mexican_peso', 'rand', 'new_taiwan_dollar', 'danish_krone', 'zloty', 'baht', 'forint', 'koruna', 'shekel', 'chilean_peso',
  'philippine_peso', 'dirham', 'colombian_peso', 'riyal', 'ringgit', 'leu', 'argentine_peso', 'uruguayan_peso', 'peruvian_sol',
  'vietnamese_dong', 'pakistani_rupee', 'nigerian_naira', 'bitcoin',
  'sri_lankan_rupee',
] as const;
export type NumberFormat = (typeof NUMBER_FORMATS)[number];

export const DATE_FORMATS = ['full', 'short', 'month_day_year', 'day_month_year', 'year_month_day', 'relative'] as const;
export type DateFormat = (typeof DATE_FORMATS)[number];
export type TimeFormat = '12_hour' | '24_hour';

/** Settings per type, stored in properties.config. Every field has a default (propertyTypes.ts defaultConfig). */
export interface PropertyConfigs {
  title: Record<string, never>;
  text: Record<string, never>;
  number: { format: NumberFormat; decimals: number | null; showAs: 'number' | 'bar' | 'ring'; colour: OptionColour; divideBy: number; showNumber: boolean };
  select: { options: SelectOption[]; sort: 'manual' | 'alphabetical' };
  multi_select: { options: SelectOption[]; sort: 'manual' | 'alphabetical' };
  status: { options: StatusOption[] };
  date: { dateFormat: DateFormat; timeFormat: TimeFormat };
  checkbox: Record<string, never>;
  url: Record<string, never>;
  email: Record<string, never>;
  phone: Record<string, never>;
  files: Record<string, never>;
  created_time: { dateFormat: DateFormat; timeFormat: TimeFormat };
  last_edited_time: { dateFormat: DateFormat; timeFormat: TimeFormat };
  unique_id: { prefix: string; next: number };
}
export type PropertyConfig = PropertyConfigs[PropertyType];

// ---------- values ----------

/**
 * A date or a date range. Each end is 'YYYY-MM-DD' or 'YYYY-MM-DDTHH:mm', a FLOATING local time
 * (no zone: one user on one machine; shown as written). Both ends have the same form; end >= start.
 */
export interface DateValue {
  start: string;
  end: string | null;
}

export interface FileRef {
  fileId: string;
  name: string;
}

/**
 * Stored values per type (property_values.value). An empty value is NO row, never a stored null,
 * empty string, empty list or false checkbox. title lives in pages.title; created_time and
 * last_edited_time come from the page row; unique_id is stored (assigned once, never reused).
 */
export interface PropertyValues {
  title: string;
  text: InlineNode[];
  number: number;
  select: string; // option id
  multi_select: string[]; // option ids, no repeats, in the order picked
  status: string; // option id
  date: DateValue;
  checkbox: true;
  url: string;
  email: string;
  phone: string;
  files: FileRef[];
  created_time: string; // ISO UTC
  last_edited_time: string; // ISO UTC
  unique_id: number;
}
export type PropertyValue = PropertyValues[PropertyType];

// ---------- objects as the rest of the app sees them ----------

export interface Property {
  id: string;
  dataSourceId: string;
  name: string;
  type: PropertyType;
  config: Record<string, unknown>; // a PropertyConfigs[type], kept loose across IPC
  description: string;
  position: string;
  deletedAt: string | null;
}

export interface DataSource {
  id: string;
  databaseId: string;
  title: string;
  position: string;
}

export interface Database {
  /** The database IS a page: this is its page id. Title, icon, trash and place in the tree come from the page. */
  id: string;
  title: string;
  iconEmoji: string | null;
  parentId: string | null;
  isInline: boolean;
  description: string;
  isLocked: boolean;
  trashedAt: string | null;
}

/** Everything a window needs to draw a database: the database, its sources, live properties and views. */
export interface DatabaseBundle {
  database: Database;
  dataSources: DataSource[];
  /** Live properties (not in the bin), every data source, in position order. */
  properties: Property[];
  views: View[];
}

// ---------- views ----------

export const VIEW_LAYOUTS = ['table', 'board', 'list', 'calendar', 'gallery', 'timeline'] as const;
export type ViewLayout = (typeof VIEW_LAYOUTS)[number];

export type TextCondition = 'contains' | 'not_contains' | 'equals' | 'not_equals' | 'starts_with' | 'ends_with';
export type NumberCondition = 'equals' | 'not_equals' | 'gt' | 'gte' | 'lt' | 'lte';
export type DateCondition =
  | 'equals' | 'before' | 'after' | 'on_or_before' | 'on_or_after'
  | 'past_week' | 'past_month' | 'past_year' | 'next_week' | 'next_month' | 'next_year' | 'this_week';
export type Condition =
  | TextCondition | NumberCondition | DateCondition
  | 'is_empty' | 'is_not_empty';

/** Relative dates accepted where a date condition takes a value. */
export const RELATIVE_DATES = ['today', 'tomorrow', 'yesterday', 'one_week_ago', 'one_week_from_now', 'one_month_ago', 'one_month_from_now'] as const;
export type RelativeDate = (typeof RELATIVE_DATES)[number];
export type DateFilterValue = { kind: 'exact'; date: string } | { kind: 'relative'; rel: RelativeDate };

/**
 * One filter rule. value per condition and type:
 *   text-like (title, text, url, email, phone): string
 *   number, unique_id: number
 *   select, status: string[] of option ids (any of them; not_equals = none of them)
 *   multi_select: string[] of option ids (contains = has any; not_contains = has none)
 *   checkbox: boolean (equals / not_equals only)
 *   date, created_time, last_edited_time: DateFilterValue for equals/before/after/on_or_*; none for past_*, next_*, this_week
 *   is_empty / is_not_empty: no value
 */
export interface FilterRule {
  kind: 'rule';
  id: string;
  propertyId: string;
  condition: Condition;
  value?: unknown;
}
export interface FilterGroup {
  kind: 'group';
  id: string;
  op: 'and' | 'or';
  items: FilterNode[];
}
export type FilterNode = FilterRule | FilterGroup;
/** The root group plus at most two levels of nested groups under it. */
export const MAX_FILTER_DEPTH = 3;

export interface SortRule {
  propertyId: string;
  direction: 'ascending' | 'descending';
}

export const CALCULATIONS = [
  'count_all', 'count_values', 'count_unique', 'count_empty', 'count_not_empty', 'percent_empty', 'percent_not_empty',
  'sum', 'average', 'median', 'min', 'max', 'range',
  'earliest_date', 'latest_date', 'date_range',
  'checked', 'unchecked', 'percent_checked', 'percent_unchecked',
] as const;
export type Calculation = (typeof CALCULATIONS)[number];

export type CalcResult =
  | { kind: 'number'; value: number } // counts, sums, averages ... (in the property's own unit)
  | { kind: 'percent'; value: number } // 0..100
  | { kind: 'date'; value: string } // a date end ('YYYY-MM-DD' or with time) or ISO for created/edited
  | { kind: 'days'; value: number } // a span between dates, whole days
  | { kind: 'none' }; // nothing to show (no values)

export interface ViewColumn {
  propertyId: string;
  visible: boolean;
  /** Table column width in px; absent = default. */
  width?: number;
  wrap?: boolean;
}

export type LoadLimit = 10 | 25 | 50 | 100;

/** views.config. Every field optional in storage; viewConfig() in query.ts fills the defaults. */
export interface ViewConfig {
  /** Order and visibility of properties in this view. Properties not listed are appended (visible in tables only). */
  columns: ViewColumn[];
  /** null = no filter. The root is always a group; the 'simple' filter bar edits its direct rules. */
  filter: FilterGroup | null;
  sorts: SortRule[];
  /** Where a row opens. D0 always opens the full page; peeks arrive in D1. */
  openIn: 'side' | 'center' | 'full';
  loadLimit: LoadLimit;
  /** Footer calculation per property id. */
  calculations: Record<string, Calculation>;
  wrapAll: boolean;
  showPageIcon: boolean;
}

export interface View {
  id: string;
  databaseId: string;
  dataSourceId: string;
  name: string;
  layout: ViewLayout;
  position: string;
  config: ViewConfig;
}

// ---------- rows ----------

/** One row as a view shows it. values holds only non-empty values, keyed by property id. */
export interface RowData {
  id: string;
  title: string;
  iconEmoji: string | null;
  position: string;
  createdAt: string;
  updatedAt: string;
  values: Record<string, unknown>;
}

export interface QueryResult {
  rows: RowData[];
  /** Rows that match the filter and search (before the load limit). */
  total: number;
  /** Rows in the data source (before filter and search). */
  all: number;
  /** Footer calculations over the matching rows, per property id. */
  calculations: Record<string, CalcResult>;
}
