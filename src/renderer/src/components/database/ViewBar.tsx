// View tabs, the toolbar (filter, sort, search, new) and the filter chips under it, with the sort and
// filter editors.
import { useEffect, useRef, useState } from 'react';
import type { RefObject } from 'react';
import { ArrowUpDown, ChevronDown, ListFilter, Plus, Search, SlidersHorizontal, Table, Trash2, X } from 'lucide-react';
import type { Condition, DateFilterValue, FilterGroup, FilterNode, FilterRule, Property, RelativeDate, SortRule, View } from '../../../../data/dbtypes.ts';
import { RELATIVE_DATES } from '../../../../data/dbtypes.ts';
import { conditionsFor, readNumber } from '../../../../data/dbrules.ts';
import { todayIso } from '../../../../data/display.ts';
import { keyBetween } from '../../../../data/order.ts';
import { call } from '../../lib/bridge.ts';
import { useCommitBeforeLeave } from '../../state/app.ts';
import { t } from '../../strings/index.ts';
import { ConfirmDialog } from '../ConfirmDialog.tsx';
import { Menu } from '../Menu.tsx';
import type { MenuItem } from '../Menu.tsx';
import { optionsOf } from './cells.tsx';
import { Popover } from './Popover.tsx';
import { PropertiesPanel } from './PropertiesPanel.tsx';
import { TypeIcon } from './PropertyMenu.tsx';

const d = t.db;

function newId(): string {
  return `f${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
}

const messageOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/** A new rule on a property. A checkbox rule starts at "Ticked", which is what its box shows. */
function ruleOn(prop: Property): FilterRule {
  return { kind: 'rule', id: newId(), propertyId: prop.id, condition: conditionsFor(prop.type)[0] ?? 'is_not_empty', ...(prop.type === 'checkbox' ? { value: true } : {}) };
}

const NO_VALUE: Condition[] = ['is_empty', 'is_not_empty', 'past_week', 'past_month', 'past_year', 'next_week', 'next_month', 'next_year', 'this_week'];

/** The root group's own rules: what the simple filter bar shows and edits. */
export function simpleRules(filter: FilterGroup | null): FilterRule[] {
  if (!filter) return [];
  return filter.items.filter((i): i is FilterRule => i.kind === 'rule');
}

function withRules(filter: FilterGroup | null, rules: FilterRule[]): FilterGroup | null {
  const groups: FilterNode[] = filter ? filter.items.filter((i) => i.kind === 'group') : [];
  const items: FilterNode[] = [...rules, ...groups];
  if (items.length === 0) return null;
  return { kind: 'group', id: filter?.id ?? 'root', op: filter?.op ?? 'and', items };
}

function valueLabel(rule: FilterRule, prop: Property): string {
  const v = rule.value;
  if (NO_VALUE.includes(rule.condition)) return '';
  if (v === undefined || v === null || v === '' || (Array.isArray(v) && v.length === 0)) return d.filter.any;
  if (prop.type === 'select' || prop.type === 'status' || prop.type === 'multi_select') {
    const opts = optionsOf(prop);
    return (v as string[]).map((id) => opts.find((o) => o.id === id)?.name ?? '?').join(', ');
  }
  if (prop.type === 'checkbox') return v === true ? d.filter.yes : d.filter.no;
  if (prop.type === 'date' || prop.type === 'created_time' || prop.type === 'last_edited_time') {
    const dv = v as DateFilterValue;
    return dv.kind === 'relative' ? d.relativeDates[dv.rel] : dv.date;
  }
  return String(v);
}

export function ViewTabs({ views, activeId, databaseId, panelId, readOnly, onPick }: { views: View[]; activeId: string; databaseId: string; panelId: string; readOnly: boolean; onPick: (id: string) => void }) {
  const [deleting, setDeleting] = useState<View | null>(null);
  const [menu, setMenu] = useState<{ view: View; anchor: HTMLElement } | null>(null);
  const [renaming, setRenaming] = useState<{ view: View; anchor: HTMLElement } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const failed = (err: unknown): void => setError(messageOf(err));

  const add = async (): Promise<void> => {
    const last = views[views.length - 1];
    try {
      const { view } = await call('view.create', { databaseId, layout: 'table', name: d.defaults.newView(views.length + 1), afterViewId: last?.id ?? null });
      onPick(view.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const items = (v: View): MenuItem[] => {
    const i = views.findIndex((x) => x.id === v.id);
    const swap = async (j: number): Promise<void> => {
      const other = views[j];
      if (!other) return;
      const beyond = views[j + (j < i ? -1 : 1)];
      const position = j < i ? keyBetween(beyond?.position ?? null, other.position) : keyBetween(other.position, beyond?.position ?? null);
      await call('view.move', { viewId: v.id, position }).then(() => setError(null), failed);
    };
    return [
      { kind: 'action', id: 'rename', label: d.tabs.rename, onRun: () => setRenaming(menu) },
      {
        kind: 'action',
        id: 'duplicate',
        label: d.tabs.duplicate,
        onRun: () => {
          void call('view.create', { databaseId, layout: v.layout, name: `${v.name}`, afterViewId: v.id, copyFromViewId: v.id }).then(({ view }) => {
            setError(null);
            onPick(view.id);
          }, failed);
        },
      },
      { kind: 'action', id: 'left', label: d.tabs.moveLeft, disabled: i <= 0, onRun: () => void swap(i - 1) },
      { kind: 'action', id: 'right', label: d.tabs.moveRight, disabled: i >= views.length - 1, onRun: () => void swap(i + 1) },
      { kind: 'separator' },
      {
        kind: 'action',
        id: 'delete',
        label: d.tabs.remove,
        danger: true,
        disabled: views.length <= 1,
        onRun: () => setDeleting(v),
      },
    ];
  };

  return (
    <div className="flex min-w-0 items-center gap-0.5" data-testid="view-tabs">
    <div
      role="tablist"
      aria-label={d.tabs.label}
      className="flex min-w-0 items-center gap-0.5 overflow-x-auto"
      onKeyDown={(e) => {
        const at = views.findIndex((v) => v.id === activeId);
        const to = e.key === 'ArrowRight' ? at + 1 : e.key === 'ArrowLeft' ? at - 1 : e.key === 'Home' ? 0 : e.key === 'End' ? views.length - 1 : -1;
        const next = views[(to + views.length) % views.length];
        if (!['ArrowRight', 'ArrowLeft', 'Home', 'End'].includes(e.key) || !next) return;
        e.preventDefault();
        onPick(next.id);
        e.currentTarget.querySelector<HTMLElement>(`[data-view-id="${next.id}"]`)?.focus();
      }}
    >
      {views.map((v) => {
        const on = v.id === activeId;
        return (
          <button
            key={v.id}
            type="button"
            role="tab"
            aria-selected={on}
            aria-controls={on ? panelId : undefined}
            tabIndex={on ? 0 : -1}
            data-testid="view-tab"
            data-view-id={v.id}
            className={`flex h-(--tk-control-sm) shrink-0 items-center gap-1 rounded-md border-b-2 px-2 text-sm hover:bg-surface-hover ${on ? 'border-accent font-semibold text-fg' : 'border-transparent text-muted'}`}
            onClick={(e) => {
              if (on && !readOnly) setMenu({ view: v, anchor: e.currentTarget });
              else onPick(v.id);
            }}
            onContextMenu={(e) => {
              e.preventDefault();
              if (!readOnly) setMenu({ view: v, anchor: e.currentTarget });
            }}
            onDoubleClick={(e) => {
              if (readOnly) return;
              setMenu(null);
              setRenaming({ view: v, anchor: e.currentTarget });
            }}
          >
            <Table size={14} strokeWidth={1.75} aria-hidden="true" />
            <span className="max-w-40 truncate">{v.name === '' ? d.tabs.untitled : v.name}</span>
            {on && !readOnly ? <ChevronDown size={12} strokeWidth={1.75} aria-hidden="true" className="text-faint" /> : null}
          </button>
        );
      })}
      </div>
      {readOnly ? null : <button type="button" aria-label={d.tabs.add} title={d.tabs.add} data-testid="view-add" className="flex h-(--tk-control-sm) w-(--tk-control-sm) shrink-0 items-center justify-center rounded-md text-muted hover:bg-surface-hover" onClick={() => void add()}>
        <Plus size={14} strokeWidth={1.75} aria-hidden="true" />
      </button>}
      {menu !== null ? <Menu label={d.tabs.menu(menu.view.name)} testId="view-menu" anchor={menu.anchor} onClose={() => setMenu(null)} items={items(menu.view)} /> : null}
      {renaming !== null ? <RenameView view={renaming.view} anchor={renaming.anchor} onClose={() => setRenaming(null)} /> : null}
      {deleting !== null ? (
        <ConfirmDialog
          title={d.tabs.deleteTitle(deleting.name === '' ? d.tabs.untitled : deleting.name)}
          body={d.tabs.deleteBody}
          confirmLabel={d.tabs.deleteConfirm}
          onCancel={() => setDeleting(null)}
          onConfirm={() => {
            const v = deleting;
            setDeleting(null);
            call('view.delete', { viewId: v.id }).then(() => {
              setError(null);
              if (v.id === activeId) onPick(views.find((x) => x.id !== v.id)?.id ?? activeId);
            }, failed);
          }}
        />
      ) : null}
      {error !== null ? <span role="alert" className="text-xs text-danger">{error}</span> : null}
    </div>
  );
}

function RenameView({ view, anchor, onClose }: { view: View; anchor: HTMLElement; onClose: () => void }) {
  const [name, setName] = useState(view.name);
  const [error, setError] = useState<string | null>(null);
  const store = async (): Promise<boolean> => {
    if (name.trim() === view.name) return true;
    try {
      await call('view.update', { viewId: view.id, name: name.trim() });
      return true;
    } catch (err) {
      setError(messageOf(err));
      return false;
    }
  };
  useCommitBeforeLeave(store);
  const save = (): void => {
    void store().then((ok) => ok && onClose());
  };
  return (
    <Popover anchor={anchor} label={d.tabs.nameLabel} onClose={save} onCancel={onClose} testId="view-rename" width={240}>
      <input
        data-autofocus=""
        data-testid="view-name"
        aria-label={d.tabs.nameLabel}
        value={name}
        className="h-8 rounded-md border border-border-input bg-bg px-2 text-sm text-fg outline-none focus-visible:border-accent"
        onChange={(e) => setName(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
            e.preventDefault();
            save();
          }
        }}
      />
      {error !== null ? (
        <p role="alert" className="px-1 pt-1 text-xs text-danger">
          {error}
        </p>
      ) : null}
    </Popover>
  );
}

export interface ToolbarProps {
  view: View;
  properties: Property[];
  search: string;
  onSearch: (text: string) => void;
  onNew: () => void;
  /** Set when a property menu asked for a new filter rule on that property. */
  filterRequest: { propertyId: string; seq: number } | null;
  /** Something the toolbar tried was refused (null: it went well). */
  onError: (message: string | null) => void;
}

export function Toolbar({ view, properties, search, onSearch, onNew, filterRequest, onError }: ToolbarProps) {
  const propsBtn = useRef<HTMLButtonElement>(null);
  const searchBtn = useRef<HTMLButtonElement>(null);
  const closeFilter = useRef<(() => void) | null>(null);
  const filterBtn = useRef<HTMLButtonElement>(null);
  const sortBtn = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState<'filter' | 'sort' | 'properties' | null>(null);
  const [searching, setSearching] = useState(search !== '');
  const stopSearch = (): void => {
    onSearch('');
    setSearching(false);
    window.requestAnimationFrame(() => searchBtn.current?.focus()); // the box is gone: the keyboard stays here
  };
  const handled = useRef(0);
  /** The rules as just stored, for an editor opened before the view was read again. */
  const [start, setStart] = useState<FilterRule[] | null>(null);
  const rules = simpleRules(view.config.filter).filter((r) => properties.some((p) => p.id === r.propertyId));
  const sorts = view.config.sorts.filter((s) => properties.some((p) => p.id === s.propertyId));
  const btn = 'flex h-(--tk-control-sm) items-center gap-1 rounded-md px-2 text-sm hover:bg-surface-hover';

  // a property menu's "Filter by this" adds a rule and opens the editor
  useEffect(() => {
    if (!filterRequest || filterRequest.seq === handled.current) return;
    handled.current = filterRequest.seq;
    const prop = properties.find((p) => p.id === filterRequest.propertyId);
    if (!prop) return;
    call('view.update', { viewId: view.id, config: { filter: withRules(view.config.filter, [...simpleRules(view.config.filter), ruleOn(prop)]) } }).then(
      ({ view: fresh }) => {
        onError(null);
        setStart(simpleRules(fresh.config.filter));
        setOpen('filter');
      },
      (err: unknown) => onError(messageOf(err)),
    );
  }, [filterRequest, properties, view]);

  return (
    <div className="flex items-center gap-0.5" data-testid="db-toolbar">
      <button
        ref={filterBtn}
        type="button"
        data-testid="filter-button"
        aria-haspopup="dialog"
        aria-expanded={open === 'filter'}
        className={`${btn} ${rules.length > 0 ? 'text-accent' : 'text-muted'}`}
        onClick={() => {
          setStart(null);
          // open already: the click outside its panel closes it, and keeps it when a value is not finished
          if (open !== 'filter') setOpen('filter');
          else closeFilter.current?.();
        }}
      >
        <ListFilter size={14} strokeWidth={1.75} aria-hidden="true" />
        {d.toolbar.filter}
        {rules.length > 0 ? <span className="text-xs">{d.toolbar.count(rules.length)}</span> : null}
      </button>
      <button
        ref={sortBtn}
        type="button"
        data-testid="sort-button"
        aria-haspopup="dialog"
        aria-expanded={open === 'sort'}
        className={`${btn} ${sorts.length > 0 ? 'text-accent' : 'text-muted'}`}
        onClick={() => setOpen(open === 'sort' ? null : 'sort')}
      >
        <ArrowUpDown size={14} strokeWidth={1.75} aria-hidden="true" />
        {d.toolbar.sort}
        {sorts.length > 0 ? <span className="text-xs">{d.toolbar.count(sorts.length)}</span> : null}
      </button>
      {searching ? (
        <span className="flex h-(--tk-control-sm) items-center gap-1 rounded-md border border-border-input px-1.5">
          <Search size={14} strokeWidth={1.75} aria-hidden="true" className="text-muted" />
          <input
            autoFocus
            data-testid="view-search"
            aria-label={d.toolbar.search}
            placeholder={d.toolbar.searchPlaceholder}
            value={search}
            className="w-36 bg-transparent text-sm text-fg outline-none placeholder:text-faint"
            onChange={(e) => onSearch(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.preventDefault();
                e.stopPropagation();
                stopSearch();
              }
            }}
          />
          <button type="button" aria-label={d.toolbar.clearSearch} className="text-muted hover:text-fg" onClick={stopSearch}>
            <X size={12} strokeWidth={1.75} aria-hidden="true" />
          </button>
        </span>
      ) : (
        <button ref={searchBtn} type="button" aria-label={d.toolbar.search} title={d.toolbar.search} data-testid="search-button" className={`${btn} text-muted`} onClick={() => setSearching(true)}>
          <Search size={14} strokeWidth={1.75} aria-hidden="true" />
        </button>
      )}
      <button
        ref={propsBtn}
        type="button"
        data-testid="properties-button"
        aria-haspopup="dialog"
        aria-expanded={open === 'properties'}
        aria-label={d.toolbar.properties}
        title={d.toolbar.properties}
        className={`${btn} text-muted`}
        onClick={() => setOpen(open === 'properties' ? null : 'properties')}
      >
        <SlidersHorizontal size={14} strokeWidth={1.75} aria-hidden="true" />
      </button>
      <button type="button" data-testid="new-row-button" className="ml-1 flex h-(--tk-control-sm) items-center gap-1 rounded-md bg-accent px-2.5 text-sm text-on-accent hover:bg-accent-hover" onClick={onNew}>
        <Plus size={14} strokeWidth={1.75} aria-hidden="true" />
        {d.toolbar.newRow}
      </button>
      {open === 'filter' && filterBtn.current ? <FilterEditor anchor={filterBtn.current} view={view} properties={properties} start={start} closer={closeFilter} onClose={() => setOpen(null)} /> : null}
      {open === 'properties' && propsBtn.current ? <PropertiesPanel anchor={propsBtn.current} view={view} properties={properties} onClose={() => setOpen(null)} /> : null}
      {open === 'sort' && sortBtn.current ? <SortEditor anchor={sortBtn.current} view={view} properties={properties} onClose={() => setOpen(null)} /> : null}
    </div>
  );
}

/** Chips for the simple filter's rules, under the toolbar. A chip opens the editor for that rule. */
export function FilterChips({ view, properties, readOnly }: { view: View; properties: Property[]; readOnly: boolean }) {
  const [open, setOpen] = useState<{ anchor: HTMLElement; ruleId: string } | null>(null);
  const rules = simpleRules(view.config.filter);
  if (rules.length === 0) return null;
  return (
    <div className="flex flex-wrap items-center gap-1 py-1" data-testid="filter-chips">
      {rules.map((r) => {
        const prop = properties.find((p) => p.id === r.propertyId);
        if (!prop) return null;
        return (
          <button
            key={r.id}
            type="button"
            disabled={readOnly}
            data-testid="filter-chip"
            className="flex h-6 items-center gap-1 rounded-pill border border-accent bg-selected px-2 text-xs text-fg hover:bg-surface-hover"
            onClick={(e) => setOpen({ anchor: e.currentTarget, ruleId: r.id })}
          >
            <TypeIcon type={prop.type} size={12} />
            {d.filter.chip(prop.name, d.conditions[r.condition], valueLabel(r, prop))}
            <ChevronDown size={12} strokeWidth={1.75} aria-hidden="true" />
          </button>
        );
      })}
      {open !== null ? <FilterEditor anchor={open.anchor} view={view} properties={properties} onlyRuleId={open.ruleId} onClose={() => setOpen(null)} /> : null}
    </div>
  );
}

const field = 'h-8 min-w-0 rounded-md border border-border-input bg-bg px-1.5 text-sm text-fg outline-none focus-visible:border-accent';

interface FilterEditorProps {
  anchor: HTMLElement;
  view: View;
  properties: Property[];
  onClose: () => void;
  onlyRuleId?: string;
  /** The rules just stored, when the view has not been read again yet. */
  start?: FilterRule[] | null;
  /** Lets the button that opened this close it the same way a click outside does. */
  closer?: RefObject<(() => void) | null>;
}

function FilterEditor({ anchor, view, properties, onClose, onlyRuleId, start = null, closer }: FilterEditorProps) {
  // The rules as edited here. Each change builds on the one before it, also when the view has not
  // been read again in between.
  const now = useRef<FilterRule[]>(start ?? simpleRules(view.config.filter));
  const [rules, setRules] = useState<FilterRule[]>(now.current);
  const [error, setError] = useState<string | null>(null);
  /** Value boxes with text not stored yet; each answers false when its text is not a value. */
  const boxes = useRef(new Set<() => boolean>());
  const close = (): void => {
    if ([...boxes.current].map((commit) => commit()).every(Boolean)) onClose();
  };
  useEffect(() => {
    if (!closer) return undefined;
    closer.current = close;
    return () => {
      closer.current = null;
    };
  });
  const hasGroups = (view.config.filter?.items ?? []).some((i) => i.kind === 'group');
  const save = (next: FilterRule[]): void => {
    now.current = next;
    setRules(next);
    call('view.update', { viewId: view.id, config: { filter: withRules(view.config.filter, next) } }).then(
      () => setError(null),
      (err: unknown) => setError(messageOf(err)),
    );
  };
  const update = (id: string, patch: Partial<FilterRule>): void => save(now.current.map((r) => (r.id === id ? { ...r, ...patch } : r)));
  const filterable = properties.filter((p) => conditionsFor(p.type).length > 0);
  const add = (): void => {
    const prop = filterable[0];
    if (!prop) return;
    save([...now.current, ruleOn(prop)]);
  };
  const shown = onlyRuleId ? rules.filter((r) => r.id === onlyRuleId) : rules;
  return (
    <Popover anchor={anchor} label={d.filter.title} onClose={close} onCancel={onClose} testId="filter-editor" width={520}>
      {shown.length === 0 ? <p className="px-2 py-1.5 text-xs text-faint">{d.filter.none}</p> : null}
      <ul className="flex flex-col gap-1 p-1">
        {shown.map((r) => {
          const prop = properties.find((p) => p.id === r.propertyId);
          if (!prop) return null;
          return (
            <li key={r.id} className="flex flex-wrap items-center gap-1" data-testid="filter-rule">
              <select
                aria-label={d.filter.property}
                data-testid="filter-property"
                className={`${field} w-36`}
                value={r.propertyId}
                onChange={(e) => {
                  const p = properties.find((x) => x.id === e.target.value);
                  if (p) update(r.id, { value: undefined, ...ruleOn(p), id: r.id });
                }}
              >
                {filterable.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
              <select
                aria-label={d.filter.condition}
                data-testid="filter-condition"
                className={`${field} w-40`}
                value={r.condition}
                onChange={(e) => update(r.id, { condition: e.target.value as Condition, value: NO_VALUE.includes(e.target.value as Condition) ? undefined : r.value })}
              >
                {conditionsFor(prop.type).map((c) => (
                  <option key={c} value={c}>
                    {d.conditions[c]}
                  </option>
                ))}
              </select>
              <span className="min-w-32 flex-1">{NO_VALUE.includes(r.condition) ? null : <RuleValue key={r.propertyId} rule={r} prop={prop} boxes={boxes.current} onChange={(value) => update(r.id, { value })} />}</span>
              <button type="button" aria-label={d.filter.remove} title={d.filter.remove} data-testid="filter-remove" className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-muted hover:bg-surface-hover" onClick={() => save(now.current.filter((x) => x.id !== r.id))}>
                <Trash2 size={14} strokeWidth={1.75} aria-hidden="true" />
              </button>
            </li>
          );
        })}
      </ul>
      {error !== null ? (
        <p role="alert" className="px-2 py-1 text-xs text-danger">
          {error}
        </p>
      ) : null}
      {hasGroups ? <p className="px-2 py-1 text-xs text-faint">{d.filter.advancedNote}</p> : null}
      {onlyRuleId ? null : (
        <div className="flex justify-between border-t border-border px-1 pt-1">
          <button type="button" data-testid="filter-add" className="flex h-7 items-center gap-1 rounded-md px-2 text-sm text-muted hover:bg-surface-hover" onClick={add}>
            <Plus size={14} strokeWidth={1.75} aria-hidden="true" />
            {d.filter.add}
          </button>
          {rules.length > 0 ? (
            <button type="button" data-testid="filter-clear" className="h-7 rounded-md px-2 text-sm text-muted hover:bg-surface-hover" onClick={() => save([])}>
              {d.filter.clearAll}
            </button>
          ) : null}
        </div>
      )}
    </Popover>
  );
}

/** The value box of a rule, by property type. Text and numbers are stored on Enter, on leaving the box and on closing the panel. */
function RuleValue({ rule, prop, boxes, onChange }: { rule: FilterRule; prop: Property; boxes: Set<() => boolean>; onChange: (value: unknown) => void }) {
  const [text, setText] = useState(rule.value === undefined || rule.value === null ? '' : String(rule.value));
  const [wrong, setWrong] = useState(false);
  const isNumber = prop.type === 'number' || prop.type === 'unique_id';
  const typed = isNumber || ['title', 'text', 'url', 'email', 'phone'].includes(prop.type);
  const commit = (): boolean => {
    if (!typed) return true;
    const next = text.trim() === '' && isNumber ? undefined : text === '' ? undefined : isNumber ? readNumber(text) : text;
    if (next === null) {
      setWrong(true);
      return false;
    }
    setWrong(false);
    if (next !== (rule.value ?? undefined)) onChange(next);
    return true;
  };
  const commitRef = useRef(commit);
  commitRef.current = commit;
  useEffect(() => {
    const run = (): boolean => commitRef.current();
    boxes.add(run);
    return () => {
      boxes.delete(run);
    };
  }, [boxes]);
  useCommitBeforeLeave(commit);
  if (prop.type === 'select' || prop.type === 'status' || prop.type === 'multi_select') {
    const picked = Array.isArray(rule.value) ? (rule.value as string[]) : [];
    return (
      <select
        multiple={false}
        aria-label={d.filter.value}
        data-testid="filter-value-option"
        className={`${field} w-full`}
        value={picked[0] ?? ''}
        onChange={(e) => onChange(e.target.value === '' ? [] : [e.target.value])}
      >
        <option value="">{d.filter.any}</option>
        {optionsOf(prop).map((o) => (
          <option key={o.id} value={o.id}>
            {o.name}
          </option>
        ))}
      </select>
    );
  }
  if (prop.type === 'checkbox') {
    return (
      <select aria-label={d.filter.value} data-testid="filter-value-check" className={`${field} w-full`} value={rule.value === true ? 'yes' : rule.value === false ? 'no' : ''} onChange={(e) => onChange(e.target.value === '' ? undefined : e.target.value === 'yes')}>
        {typeof rule.value === 'boolean' ? null : <option value="">{d.filter.any}</option>}
        <option value="yes">{d.filter.yes}</option>
        <option value="no">{d.filter.no}</option>
      </select>
    );
  }
  if (prop.type === 'date' || prop.type === 'created_time' || prop.type === 'last_edited_time') {
    const v = rule.value as DateFilterValue | undefined;
    const mode = v?.kind === 'relative' ? v.rel : v?.kind === 'exact' ? 'exact' : '';
    return (
      <span className="flex gap-1">
        <select
          aria-label={d.filter.value}
          data-testid="filter-value-date-kind"
          className={`${field} w-36`}
          value={mode}
          onChange={(e) => {
            const m = e.target.value;
            if (m === '') onChange(undefined);
            else if (m === 'exact') onChange({ kind: 'exact', date: todayIso(new Date()) });
            else onChange({ kind: 'relative', rel: m as RelativeDate });
          }}
        >
          <option value="">{d.filter.any}</option>
          <option value="exact">{d.filter.pickDate}</option>
          {RELATIVE_DATES.map((r) => (
            <option key={r} value={r}>
              {d.relativeDates[r]}
            </option>
          ))}
        </select>
        {v?.kind === 'exact' ? (
          <input type="date" aria-label={d.filter.pickDate} data-testid="filter-value-date" className={`${field} w-36`} value={v.date} onChange={(e) => e.target.value && onChange({ kind: 'exact', date: e.target.value })} />
        ) : null}
      </span>
    );
  }
  return (
    <span className="flex flex-col">
    <input
      aria-label={d.filter.value}
      aria-invalid={wrong || undefined}
      data-testid="filter-value"
      className={`${field} w-full`}
      inputMode={prop.type === 'number' ? 'decimal' : undefined}
      value={text}
      onChange={(e) => setText(e.target.value)}
      onBlur={() => void commit()}
      onKeyDown={(e) => {
        if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
          e.preventDefault();
          commit();
        }
      }}
    />
    {wrong ? (
      <span role="alert" data-testid="filter-value-wrong" className="text-xs text-danger">
        {d.filter.invalidNumber}
      </span>
    ) : null}
    </span>
  );
}

function SortEditor({ anchor, view, properties, onClose }: { anchor: HTMLElement; view: View; properties: Property[]; onClose: () => void }) {
  const [sorts, setSorts] = useState<SortRule[]>(view.config.sorts.filter((s) => properties.some((p) => p.id === s.propertyId)));
  const [error, setError] = useState<string | null>(null);
  const save = (next: SortRule[]): void => {
    setSorts(next); // shown at once; the next change builds on it
    call('view.update', { viewId: view.id, config: { sorts: next } }).then(
      () => setError(null),
      (err: unknown) => setError(messageOf(err)),
    );
  };
  const free = properties.filter((p) => !sorts.some((s) => s.propertyId === p.id) && p.type !== 'files');
  return (
    <Popover anchor={anchor} label={d.sort.title} onClose={onClose} testId="sort-editor" width={400}>
      {sorts.length === 0 ? <p className="px-2 py-1.5 text-xs text-faint">{d.sort.none}</p> : null}
      <ul className="flex flex-col gap-1 p-1">
        {sorts.map((s, i) => (
          <li key={s.propertyId} className="flex items-center gap-1" data-testid="sort-rule">
            <select
              aria-label={d.sort.property}
              data-testid="sort-property"
              className={`${field} flex-1`}
              value={s.propertyId}
              onChange={(e) => save(sorts.map((x, j) => (j === i ? { ...x, propertyId: e.target.value } : x)))}
            >
              {properties
                .filter((p) => p.id === s.propertyId || !sorts.some((x) => x.propertyId === p.id))
                .filter((p) => p.type !== 'files')
                .map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
            </select>
            <select
              aria-label={d.sort.direction}
              data-testid="sort-direction"
              className={`${field} w-32`}
              value={s.direction}
              onChange={(e) => save(sorts.map((x, j) => (j === i ? { ...x, direction: e.target.value as SortRule['direction'] } : x)))}
            >
              <option value="ascending">{d.sort.ascending}</option>
              <option value="descending">{d.sort.descending}</option>
            </select>
            <button type="button" aria-label={d.sort.remove} title={d.sort.remove} data-testid="sort-remove" className="flex h-7 w-7 items-center justify-center rounded-md text-muted hover:bg-surface-hover" onClick={() => save(sorts.filter((_, j) => j !== i))}>
              <Trash2 size={14} strokeWidth={1.75} aria-hidden="true" />
            </button>
          </li>
        ))}
      </ul>
      {error !== null ? (
        <p role="alert" className="px-2 py-1 text-xs text-danger">
          {error}
        </p>
      ) : null}
      <div className="flex justify-between border-t border-border px-1 pt-1">
        <button
          type="button"
          data-testid="sort-add"
          disabled={free.length === 0}
          className="flex h-7 items-center gap-1 rounded-md px-2 text-sm text-muted hover:bg-surface-hover disabled:text-disabled"
          onClick={() => {
            const p = free[0];
            if (p) save([...sorts, { propertyId: p.id, direction: 'ascending' }]);
          }}
        >
          <Plus size={14} strokeWidth={1.75} aria-hidden="true" />
          {d.sort.add}
        </button>
        {sorts.length > 0 ? (
          <button type="button" data-testid="sort-clear" className="h-7 rounded-md px-2 text-sm text-muted hover:bg-surface-hover" onClick={() => save([])}>
            {d.sort.clearAll}
          </button>
        ) : null}
      </div>
    </Popover>
  );
}
