// One value of one row: how it looks and how it is edited. Used by the table (S16) and by the row
// page's property list (S22). Every editor closes back onto its cell, so keys typed next land in the
// cell (typing again opens the editor with that key) and never go nowhere.
import { useEffect, useRef, useState } from 'react';
import type { KeyboardEvent as ReactKeyboardEvent, ReactNode } from 'react';
import { Check, X } from 'lucide-react';
import type { DateValue, OptionColour, Property, RowData, SelectOption } from '../../../../data/dbtypes.ts';
import { OPTION_COLOURS } from '../../../../data/dbtypes.ts';
import { formatDateValue, formatNumber, formatTimestamp } from '../../../../data/display.ts';
import type { InlineNode } from '../../../../data/types.ts';
import { call } from '../../lib/bridge.ts';
import { t } from '../../strings/index.ts';
import { Popover } from './Popover.tsx';

const d = t.db;

/** Literal class names (Tailwind only finds whole strings). */
const CHIP: Record<OptionColour, string> = {
  default: 'bg-surface-active',
  gray: 'bg-block-gray-bg',
  brown: 'bg-block-brown-bg',
  orange: 'bg-block-orange-bg',
  yellow: 'bg-block-yellow-bg',
  green: 'bg-block-green-bg',
  blue: 'bg-block-blue-bg',
  purple: 'bg-block-purple-bg',
  pink: 'bg-block-pink-bg',
  red: 'bg-block-red-bg',
};

export function OptionChip({ option, onRemove }: { option: SelectOption; onRemove?: () => void }) {
  return (
    <span
      data-testid="option-chip"
      data-colour={option.colour}
      className={`inline-flex h-5 max-w-full shrink-0 items-center gap-0.5 rounded-sm px-1.5 text-sm leading-5 text-fg ${CHIP[option.colour] ?? CHIP.default}`}
    >
      <span className="truncate">{option.name}</span>
      {onRemove ? (
        <button
          type="button"
          aria-label={d.options.remove(option.name)}
          className="flex h-4 w-4 items-center justify-center rounded-sm text-muted hover:bg-surface-hover"
          onMouseDown={(e) => e.preventDefault()}
          onClick={onRemove}
        >
          <X size={12} strokeWidth={1.75} aria-hidden="true" />
        </button>
      ) : null}
    </span>
  );
}

export function optionsOf(prop: Property): SelectOption[] {
  const list = (prop.config as { options?: SelectOption[] }).options;
  return Array.isArray(list) ? list : [];
}

function nextColour(count: number): OptionColour {
  const cycle = OPTION_COLOURS.filter((c) => c !== 'default');
  return cycle[count % cycle.length]!;
}

/** The text of a stored text value. */
export function textOf(value: unknown): string {
  if (!Array.isArray(value)) return '';
  return (value as InlineNode[]).map((n) => (n.type === 'text' ? n.text : '')).join('');
}

/** The value of a property on a row, including the title and the computed times. */
export function valueOf(row: RowData, prop: Property): unknown {
  if (prop.type === 'title') return row.title;
  if (prop.type === 'created_time') return row.createdAt;
  if (prop.type === 'last_edited_time') return row.updatedAt;
  return row.values[prop.id];
}

/** Read-only drawing of a value. */
export function ValueView({ prop, value }: { prop: Property; value: unknown }): ReactNode {
  const now = new Date();
  if (value === undefined || value === null || value === '') return null;
  switch (prop.type) {
    case 'title':
    case 'url':
    case 'email':
    case 'phone':
      return <span className={`truncate ${prop.type === 'title' ? 'font-medium' : 'text-fg underline decoration-border underline-offset-2'}`}>{String(value)}</span>;
    case 'text':
      return <span className="truncate">{textOf(value)}</span>;
    case 'number':
      return <span className="block w-full truncate text-right tabular-nums">{formatNumber(Number(value), prop.config)}</span>;
    case 'unique_id': {
      const prefix = String((prop.config as { prefix?: string }).prefix ?? '');
      return <span className="truncate tabular-nums">{prefix === '' ? String(value) : `${prefix}-${String(value)}`}</span>;
    }
    case 'select':
    case 'status': {
      const opt = optionsOf(prop).find((o) => o.id === value);
      return opt ? <OptionChip option={opt} /> : null;
    }
    case 'multi_select': {
      const opts = optionsOf(prop);
      const picked = (value as string[]).map((id) => opts.find((o) => o.id === id)).filter((o): o is SelectOption => o !== undefined);
      return (
        <span className="flex min-w-0 flex-wrap gap-1 overflow-hidden">
          {picked.map((o) => (
            <OptionChip key={o.id} option={o} />
          ))}
        </span>
      );
    }
    case 'date':
      return <span className="truncate">{formatDateValue(value as DateValue, prop.config, now)}</span>;
    case 'created_time':
    case 'last_edited_time':
      return <span className="truncate text-muted">{formatTimestamp(String(value), prop.config, now)}</span>;
    case 'files':
      return <span className="truncate">{(value as { name: string }[]).map((f) => f.name).join(', ')}</span>;
    default:
      return null;
  }
}

/** Types typed into straight in the cell (an input over the cell). */
const TYPED = new Set(['title', 'text', 'number', 'url', 'email', 'phone']);
const PICKED = new Set(['select', 'multi_select', 'status', 'date']);
const READ_ONLY = new Set(['created_time', 'last_edited_time', 'unique_id', 'files']);

function initialText(prop: Property, value: unknown): string {
  if (value === undefined || value === null) return '';
  if (prop.type === 'text') return textOf(value);
  if (prop.type === 'number') return String(value);
  return String(value);
}

const NUMBER_RE = /^\s*[+-]?(\d{1,3}(,\d{3})+|\d+)?(\.\d+)?\s*$/;

export interface CellProps {
  prop: Property;
  row: RowData;
  /** Saves a new value (null = empty). Resolves when stored. */
  onSave: (value: unknown) => Promise<void>;
  /** Moves focus to a neighbour cell (table only). */
  onMove?: (dir: 'up' | 'down' | 'left' | 'right') => void;
  /** Extra content drawn after the value (the title cell's Open button). */
  extra?: ReactNode;
  /** The cell's own focus place for the grid: table cells take -1 except the active one. */
  tabIndex?: number;
  readOnly?: boolean;
  testId?: string;
  className?: string;
  /** Row page: a wider, two-line friendly look. */
  layout?: 'table' | 'page';
}

/**
 * A focusable cell (a div, never a button: the page's key guard sends letters typed on a focused
 * button into the editor). Enter, F2, a click or a typed letter opens its editor; Delete clears it;
 * Space ticks a checkbox. Escape inside an editor drops the change and comes back to the cell.
 */
export function Cell({ prop, row, onSave, onMove, extra, tabIndex = -1, readOnly = false, testId = 'db-cell', className = '', layout = 'table' }: CellProps) {
  const value = valueOf(row, prop);
  const ref = useRef<HTMLDivElement>(null);
  const [editing, setEditing] = useState<{ seed: string | null } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const editable = !readOnly && !READ_ONLY.has(prop.type);

  const backToCell = (): void => {
    setEditing(null);
    window.requestAnimationFrame(() => ref.current?.focus());
  };

  const save = async (next: unknown): Promise<boolean> => {
    try {
      await onSave(next);
      setError(null);
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      return false;
    }
  };

  const toggle = (): void => {
    if (!editable) return;
    void save(value === true ? null : true);
  };

  const onKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>): void => {
    if (e.target !== e.currentTarget || editing) return;
    const plain = !e.ctrlKey && !e.altKey && !e.metaKey;
    if (onMove && plain) {
      const dir = e.key === 'ArrowUp' ? 'up' : e.key === 'ArrowDown' ? 'down' : e.key === 'ArrowLeft' ? 'left' : e.key === 'ArrowRight' ? 'right' : null;
      if (dir) {
        e.preventDefault();
        onMove(dir);
        return;
      }
      if (e.key === 'Tab') {
        e.preventDefault();
        onMove(e.shiftKey ? 'left' : 'right');
        return;
      }
    }
    if (!editable || !plain) return;
    if (prop.type === 'checkbox') {
      if (e.key === ' ' || e.key === 'Enter') {
        e.preventDefault();
        toggle();
      }
      return;
    }
    if (e.key === 'Enter' || e.key === 'F2') {
      e.preventDefault();
      setEditing({ seed: null });
    } else if (e.key === 'Delete' || e.key === 'Backspace') {
      // not wiped at once: an empty editor (Enter saves the empty value, Escape brings it back), or the picker
      e.preventDefault();
      setEditing({ seed: TYPED.has(prop.type) ? '' : null });
    } else if (e.key.length === 1 && !e.nativeEvent.isComposing) {
      // the key starts the edit and is not lost: it becomes the first letter
      e.preventDefault();
      setEditing({ seed: e.key });
    }
  };

  const onClick = (e: React.MouseEvent): void => {
    if (!editable || editing) return;
    if ((e.target as HTMLElement).closest('button, a')) return;
    if (prop.type === 'checkbox') toggle();
    else setEditing({ seed: null });
  };

  const empty = value === undefined || value === null || value === '' || (Array.isArray(value) && value.length === 0);
  return (
    <div
      ref={ref}
      role="gridcell"
      tabIndex={tabIndex}
      data-testid={testId}
      data-row-id={row.id}
      data-prop-id={prop.id}
      data-type={prop.type}
      data-editing={editing ? 'true' : undefined}
      aria-label={`${prop.name}`}
      aria-readonly={!editable}
      className={`group/cell relative flex min-h-(--tk-control-md) min-w-0 cursor-default items-center gap-1 px-2 outline-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent ${layout === 'page' ? 'rounded-md hover:bg-surface-hover' : ''} ${className}`}
      onKeyDown={onKeyDown}
      onClick={onClick}
    >
      {prop.type === 'checkbox' ? (
        <span
          role="checkbox"
          aria-checked={value === true}
          aria-label={prop.name}
          data-testid="checkbox-cell"
          className={`flex h-4 w-4 shrink-0 items-center justify-center rounded-sm border ${value === true ? 'border-accent bg-accent text-on-accent' : 'border-border-input bg-bg'}`}
        >
          {value === true ? <Check size={12} strokeWidth={2.5} aria-hidden="true" /> : null}
        </span>
      ) : editing && TYPED.has(prop.type) ? (
        <TextEditor
          prop={prop}
          initial={editing.seed ?? initialText(prop, value)}
          seeded={editing.seed !== null}
          onCancel={backToCell}
          onCommit={async (text, then) => {
            let next: unknown = text;
            if (prop.type === 'number') {
              if (text.trim() === '') next = null;
              else if (!NUMBER_RE.test(text) || text.trim() === '.' || text.trim() === '') {
                setError(d.cell.invalidNumber);
                return false;
              }
            } else if (prop.type !== 'title' && text.trim() === '') next = null;
            const ok = await save(next);
            if (!ok) return false;
            backToCell();
            if (then) window.requestAnimationFrame(() => onMove?.(then));
            return true;
          }}
        />
      ) : (
        <>
          <span className={`flex min-w-0 flex-1 items-center ${layout === 'page' ? 'flex-wrap py-1' : ''}`}>
            {empty && layout === 'page' ? <span className="text-faint">{d.cell.empty}</span> : <ValueView prop={prop} value={value} />}
          </span>
          {extra}
        </>
      )}
      {editing && PICKED.has(prop.type) && ref.current ? (
        prop.type === 'date' ? (
          <DateEditor anchor={ref.current} prop={prop} value={(value as DateValue | undefined) ?? null} onSave={save} onClose={backToCell} />
        ) : (
          <OptionPicker anchor={ref.current} prop={prop} value={value} seed={editing.seed} onSave={save} onClose={backToCell} />
        )
      ) : null}
      {error !== null ? (
        <span role="alert" data-testid="cell-error" className="absolute top-full left-0 z-(--tk-z-sticky) mt-0.5 max-w-xs rounded-md border border-danger bg-danger-soft px-2 py-1 text-xs text-fg">
          {error}
        </span>
      ) : null}
    </div>
  );
}

/** A text box over the cell. Enter saves and stays; Tab saves and moves on; Escape drops the change. */
function TextEditor({
  prop,
  initial,
  seeded,
  onCommit,
  onCancel,
}: {
  prop: Property;
  initial: string;
  seeded: boolean;
  onCommit: (text: string, then?: 'down' | 'right' | 'left') => Promise<boolean>;
  onCancel: () => void;
}) {
  const ref = useRef<HTMLInputElement>(null);
  const [text, setText] = useState(initial);
  const done = useRef(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.focus();
    const end = el.value.length;
    if (seeded) el.setSelectionRange(end, end);
    else el.select();
  }, [seeded]);
  const commit = async (then?: 'down' | 'right' | 'left'): Promise<void> => {
    if (done.current) return;
    done.current = true;
    const ok = await onCommit(text, then);
    if (!ok) {
      done.current = false;
      ref.current?.focus();
    }
  };
  return (
    <input
      ref={ref}
      data-testid="cell-input"
      aria-label={d.cell.editLabel(prop.name)}
      inputMode={prop.type === 'number' ? 'decimal' : undefined}
      value={text}
      spellCheck={prop.type === 'title' || prop.type === 'text'}
      className={`h-full min-w-0 flex-1 bg-transparent text-sm text-fg outline-none ${prop.type === 'number' ? 'text-right tabular-nums' : ''} ${prop.type === 'title' ? 'font-medium' : ''}`}
      onChange={(e) => setText(e.target.value)}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
          e.preventDefault();
          void commit();
        } else if (e.key === 'Tab') {
          e.preventDefault();
          void commit(e.shiftKey ? 'left' : 'right');
        } else if (e.key === 'Escape') {
          e.preventDefault();
          done.current = true;
          onCancel();
        }
      }}
      onBlur={() => void commit()}
    />
  );
}

/**
 * Pick, add and remove options (select, multi-select, status). Typing filters; Enter picks the
 * highlighted option or adds what was typed as a new option. A select closes after a pick; a
 * multi-select stays open. Backspace in the empty box removes the last picked option.
 */
function OptionPicker({
  anchor,
  prop,
  value,
  seed,
  onSave,
  onClose,
}: {
  anchor: HTMLElement;
  prop: Property;
  value: unknown;
  seed: string | null;
  onSave: (v: unknown) => Promise<boolean>;
  onClose: () => void;
}) {
  const multi = prop.type === 'multi_select';
  const [options, setOptions] = useState<SelectOption[]>(optionsOf(prop));
  const [picked, setPicked] = useState<string[]>(multi ? ((value as string[] | undefined) ?? []) : typeof value === 'string' ? [value] : []);
  const [query, setQuery] = useState(seed ?? '');
  const [active, setActive] = useState(0);
  const q = query.trim().toLowerCase();
  const shown = options.filter((o) => q === '' || o.name.toLowerCase().includes(q));
  const exact = options.find((o) => o.name.toLowerCase() === q);
  const canCreate = q !== '' && exact === undefined && prop.type !== 'status' && !query.includes(',');
  const rows: ({ kind: 'option'; option: SelectOption } | { kind: 'create'; name: string })[] = [
    ...shown.map((option) => ({ kind: 'option' as const, option })),
    ...(canCreate ? [{ kind: 'create' as const, name: query.trim() }] : []),
  ];
  const activeIndex = Math.min(active, Math.max(0, rows.length - 1));

  const apply = async (ids: string[]): Promise<void> => {
    setPicked(ids);
    await onSave(multi ? (ids.length === 0 ? null : ids) : (ids[0] ?? null));
  };

  const pick = async (id: string): Promise<void> => {
    if (multi) {
      await apply(picked.includes(id) ? picked.filter((x) => x !== id) : [...picked, id]);
      setQuery('');
    } else {
      await apply(picked[0] === id ? [] : [id]);
      onClose();
    }
  };

  const create = async (name: string): Promise<void> => {
    const option = { name, colour: nextColour(options.length) };
    try {
      const { property } = await call('property.update', { propertyId: prop.id, config: { ...prop.config, options: [...options, option] } });
      const next = optionsOf(property);
      setOptions(next);
      const made = next.find((o) => o.name === name);
      if (made) await pick(made.id);
    } catch {
      // the property refused the name (a comma, a duplicate): leave the box as typed
    }
  };

  const run = async (i: number): Promise<void> => {
    const r = rows[i];
    if (!r) return;
    if (r.kind === 'option') await pick(r.option.id);
    else await create(r.name);
  };

  const pickedOptions = picked.map((id) => options.find((o) => o.id === id)).filter((o): o is SelectOption => o !== undefined);
  return (
    <Popover anchor={anchor} label={d.options.label(prop.name)} onClose={onClose} testId="option-picker" width={280} cover>
      <div className="flex flex-wrap items-center gap-1 border-b border-border px-1.5 pb-1.5 pt-1">
        {pickedOptions.map((o) => (
          <OptionChip key={o.id} option={o} onRemove={() => void apply(picked.filter((x) => x !== o.id))} />
        ))}
        <input
          data-autofocus=""
          data-testid="option-search"
          aria-label={d.options.search}
          placeholder={pickedOptions.length === 0 ? d.options.search : ''}
          value={query}
          className="h-7 min-w-24 flex-1 bg-transparent text-sm text-fg outline-none placeholder:text-faint"
          onChange={(e) => {
            setQuery(e.target.value);
            setActive(0);
          }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') {
              e.preventDefault();
              setActive((a) => Math.min(a + 1, rows.length - 1));
            } else if (e.key === 'ArrowUp') {
              e.preventDefault();
              setActive((a) => Math.max(a - 1, 0));
            } else if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
              e.preventDefault();
              void run(activeIndex);
            } else if (e.key === 'Backspace' && query === '' && picked.length > 0) {
              e.preventDefault();
              void apply(picked.slice(0, -1));
            }
          }}
        />
      </div>
      <ul role="listbox" aria-label={d.options.label(prop.name)} aria-multiselectable={multi} className="mt-1 flex flex-col">
        {rows.length === 0 ? <li className="px-2 py-1.5 text-xs text-faint">{d.options.none}</li> : null}
        {rows.map((r, i) => (
          <li
            key={r.kind === 'option' ? r.option.id : '__create'}
            role="option"
            aria-selected={r.kind === 'option' && picked.includes(r.option.id)}
            data-testid={r.kind === 'option' ? 'option-row' : 'option-create'}
            className={`flex h-8 cursor-pointer items-center gap-2 rounded-md px-2 ${i === activeIndex ? 'bg-surface-hover' : ''}`}
            onMouseEnter={() => setActive(i)}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => void run(i)}
          >
            {r.kind === 'option' ? (
              <>
                <OptionChip option={r.option} />
                <span className="flex-1" />
                {picked.includes(r.option.id) ? <Check size={14} strokeWidth={1.75} aria-label={d.options.picked} /> : null}
              </>
            ) : (
              <span className="truncate">{d.options.create(r.name)}</span>
            )}
          </li>
        ))}
      </ul>
    </Popover>
  );
}

function splitDate(s: string | null | undefined): { day: string; time: string } {
  if (!s) return { day: '', time: '' };
  return { day: s.slice(0, 10), time: s.length > 10 ? s.slice(11, 16) : '' };
}

/** A date or a span, with or without a time. Saves when closed; Clear empties it. */
function DateEditor({ anchor, prop, value, onSave, onClose }: { anchor: HTMLElement; prop: Property; value: DateValue | null; onSave: (v: unknown) => Promise<boolean>; onClose: () => void }) {
  const start = splitDate(value?.start);
  const end = splitDate(value?.end);
  const [day, setDay] = useState(start.day);
  const [time, setTime] = useState(start.time);
  const [endDay, setEndDay] = useState(end.day);
  const [endTime, setEndTime] = useState(end.time);
  const [hasEnd, setHasEnd] = useState(value?.end != null);
  const [hasTime, setHasTime] = useState(start.time !== '');
  const cleared = useRef(false);
  const state = useRef({ day, time, endDay, endTime, hasEnd, hasTime });
  state.current = { day, time, endDay, endTime, hasEnd, hasTime };

  const build = (): DateValue | null => {
    const s = state.current;
    if (s.day === '') return null;
    const at = (dd: string, tt: string): string => (s.hasTime ? `${dd}T${tt === '' ? '09:00' : tt}` : dd);
    const startV = at(s.day, s.time);
    if (!s.hasEnd || s.endDay === '') return { start: startV, end: null };
    let endV = at(s.endDay, s.endTime);
    if (endV < startV) endV = startV;
    return { start: startV, end: endV };
  };

  const close = (): void => {
    if (!cleared.current) {
      const next = build();
      const same = JSON.stringify(next) === JSON.stringify(value ?? null);
      if (!same) void onSave(next);
    }
    onClose();
  };

  const field = 'h-8 w-full rounded-md border border-border-input bg-bg px-2 text-sm text-fg';
  const row = 'flex items-center justify-between gap-2 px-2 py-1';
  return (
    <Popover anchor={anchor} label={d.date.label(prop.name)} onClose={close} testId="date-editor" width={280} cover>
      <div className="flex flex-col gap-1 p-1">
        <label className="flex flex-col gap-0.5 px-1 text-xs text-muted">
          {d.date.start}
          <input type="date" data-testid="date-start" className={field} value={day} onChange={(e) => setDay(e.target.value)} />
        </label>
        {hasTime ? (
          <label className="flex flex-col gap-0.5 px-1 text-xs text-muted">
            {d.date.time}
            <input type="time" data-testid="date-time" className={field} value={time} onChange={(e) => setTime(e.target.value)} />
          </label>
        ) : null}
        {hasEnd ? (
          <label className="flex flex-col gap-0.5 px-1 text-xs text-muted">
            {d.date.end}
            <input type="date" data-testid="date-end" className={field} value={endDay} onChange={(e) => setEndDay(e.target.value)} />
          </label>
        ) : null}
        {hasEnd && hasTime ? (
          <label className="flex flex-col gap-0.5 px-1 text-xs text-muted">
            {d.date.endTime}
            <input type="time" className={field} value={endTime} onChange={(e) => setEndTime(e.target.value)} />
          </label>
        ) : null}
        <label className={row}>
          <span>{d.date.hasEnd}</span>
          <input type="checkbox" data-testid="date-has-end" checked={hasEnd} onChange={(e) => setHasEnd(e.target.checked)} />
        </label>
        <label className={row}>
          <span>{d.date.hasTime}</span>
          <input type="checkbox" data-testid="date-has-time" checked={hasTime} onChange={(e) => setHasTime(e.target.checked)} />
        </label>
        <div className="flex justify-between gap-2 border-t border-border px-1 pt-1.5">
          <button
            type="button"
            data-testid="date-clear"
            className="h-7 rounded-md px-2 text-sm text-muted hover:bg-surface-hover"
            onClick={() => {
              cleared.current = true;
              void onSave(null);
              onClose();
            }}
          >
            {d.date.clear}
          </button>
          <button type="button" data-testid="date-done" className="h-7 rounded-md bg-accent px-3 text-sm text-on-accent hover:bg-accent-hover" onClick={close}>
            {d.date.done}
          </button>
        </div>
      </div>
    </Popover>
  );
}
