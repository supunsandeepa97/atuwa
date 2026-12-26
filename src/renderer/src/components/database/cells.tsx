// One value of one row: how it looks and how it is edited. Used by the table (S16) and by the row
// page's property list (S22). Every editor closes back onto its cell, so keys typed next land in the
// cell (typing again opens the editor with that key) and never go nowhere.
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import type { KeyboardEvent as ReactKeyboardEvent, ReactNode } from 'react';
import { ArrowUpRight, Check, X } from 'lucide-react';
import type { DateValue, OptionColour, Property, RowData, SelectOption } from '../../../../data/dbtypes.ts';
import { readNumber } from '../../../../data/dbrules.ts';
import { formatDateValue, formatNumber, formatTimestamp } from '../../../../data/display.ts';
import type { InlineNode } from '../../../../data/types.ts';
import { call } from '../../lib/bridge.ts';
import { mainKey } from '../../lib/platform.ts';
import { useCommitBeforeLeave } from '../../state/app.ts';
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

/** A value in words, for a screen reader. */
export function spokenValue(prop: Property, value: unknown): string {
  if (prop.type === 'checkbox') return value === true ? d.cell.yes : d.cell.no;
  if (value === undefined || value === null || value === '' || (Array.isArray(value) && value.length === 0)) return d.cell.empty;
  const now = new Date();
  switch (prop.type) {
    case 'text':
      return textOf(value);
    case 'number':
      return formatNumber(Number(value), prop.config);
    case 'select':
    case 'status':
      return optionsOf(prop).find((o) => o.id === value)?.name ?? d.cell.empty;
    case 'multi_select':
      return (value as string[]).flatMap((id) => optionsOf(prop).find((o) => o.id === id)?.name ?? []).join(', ');
    case 'date':
      return formatDateValue(value as DateValue, prop.config, now);
    case 'created_time':
    case 'last_edited_time':
      return formatTimestamp(String(value), prop.config, now);
    case 'files':
      return (value as { name: string }[]).map((f) => f.name).join(', ');
    default:
      return String(value);
  }
}

/** Where a link or email cell leads, or null when it holds something else. */
function addressOf(prop: Property, value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const v = value.trim();
  if (prop.type === 'email') return /^[^\s?&@]+@[^\s?&@]+$/.test(v) ? `mailto:${v}` : null;
  if (prop.type !== 'url' || v === '' || /\s/.test(v)) return null;
  if (/^https?:\/\//i.test(v)) return v;
  return /^[a-z][a-z0-9+.-]*:/i.test(v) && !/^[^:/]+:\d/.test(v) ? null : `https://${v}`;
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

const SEED_EVENT = 'cell-seed';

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

export interface CellProps {
  prop: Property;
  row: RowData;
  /** Saves a new value (null = empty). Resolves when stored. */
  onSave: (value: unknown) => Promise<void>;
  /** Moves focus to a neighbour cell (table only). */
  onMove?: (dir: 'up' | 'down' | 'left' | 'right') => boolean;
  /** Ctrl+Enter: opens the row (table only). */
  onOpen?: () => void;
  /** Shift+F10 or the menu key: the row's menu (table only). */
  onMenu?: (anchor: HTMLElement) => void;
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
export function Cell({ prop, row, onSave, onMove, onOpen, onMenu, extra, tabIndex = -1, readOnly = false, testId = 'db-cell', className = '', layout = 'table' }: CellProps) {
  const value = valueOf(row, prop);
  const ref = useRef<HTMLDivElement>(null);
  const [editing, setEditing] = useState<{ seed: string | null } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const editable = !readOnly && !READ_ONLY.has(prop.type);

  // Focus comes back to the cell in the same step the editor goes away: keys typed right after
  // Enter must not fall between the two. `move` goes on to a neighbour (Tab); `late` is what was
  // pressed while the value was still being saved: arrows and Tab first, then the letters, which
  // open the cell they were meant for. It is read only when the editor is gone: a key can still
  // reach the editor between the answer and the redraw.
  const comingBack = useRef<{ move?: 'down' | 'right' | 'left'; late: () => Late } | null>(null);
  const backToCell = (move?: 'down' | 'right' | 'left', late: () => Late = () => ({ moves: [], typed: '' })): void => {
    comingBack.current = { move, late };
    setEditing(null);
  };
  useLayoutEffect(() => {
    const back = comingBack.current;
    if (editing !== null || back === null) return;
    comingBack.current = null;
    const active = document.activeElement;
    // the editor closed because something else was clicked: that keeps the focus
    if (active !== null && active !== document.body && !ref.current?.contains(active)) return;
    ref.current?.focus();
    if (back.move) onMove?.(back.move);
    const late = back.late();
    for (const m of late.moves) document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { ...m, bubbles: true, cancelable: true }));
    if (late.typed !== '') document.activeElement?.dispatchEvent(new CustomEvent(SEED_EVENT, { detail: late.typed }));
  }, [editing]);

  // Letters typed into the cell before this one while it was still saving (Tab, then typing).
  useEffect(() => {
    const el = ref.current;
    if (!el || !editable || prop.type === 'checkbox') return undefined;
    const onSeed = (e: Event): void => setEditing({ seed: String((e as CustomEvent<string>).detail) });
    el.addEventListener(SEED_EVENT, onSeed);
    return () => el.removeEventListener(SEED_EVENT, onSeed);
  }, [editable, prop.type]);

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

  // A checkbox shows its new state at once, and the next press starts from what is shown. Working
  // from the stored row alone, a second press before the row was read again repeated the first.
  const [ahead, setAhead] = useState<boolean | null>(null);
  const aheadNow = useRef<boolean | null>(null);
  const toggles = useRef(0);
  const stored = value === true;
  const ticked = ahead ?? stored;
  const setBoth = (v: boolean | null): void => {
    aheadNow.current = v;
    setAhead(v);
  };
  useEffect(() => {
    if (toggles.current === 0 && aheadNow.current === stored) setBoth(null);
  }, [row, stored]);
  const toggle = (): void => {
    if (!editable) return;
    const next = !(aheadNow.current ?? stored);
    setBoth(next);
    toggles.current += 1;
    void save(next ? true : null).then((ok) => {
      toggles.current -= 1;
      if (toggles.current > 0) return;
      if (!ok) setBoth(null);
      // the stored row leads again, even if something else changed it in the meantime
      else window.setTimeout(() => toggles.current === 0 && setBoth(null), 1000);
    });
  };

  const onKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>): void => {
    if (e.target !== e.currentTarget || editing) return;
    const plain = !e.ctrlKey && !e.altKey && !e.metaKey;
    if (onOpen && e.key === 'Enter' && mainKey(e) && !e.altKey && !e.shiftKey) {
      e.preventDefault();
      e.stopPropagation();
      onOpen();
      return;
    }
    if (onMenu && plain && ((e.key === 'F10' && e.shiftKey) || e.key === 'ContextMenu')) {
      e.preventDefault();
      e.stopPropagation();
      onMenu(e.currentTarget);
      return;
    }
    if (onMove && plain) {
      const dir = e.key === 'ArrowUp' ? 'up' : e.key === 'ArrowDown' ? 'down' : e.key === 'ArrowLeft' ? 'left' : e.key === 'ArrowRight' ? 'right' : null;
      if (dir) {
        e.preventDefault();
        onMove(dir);
        return;
      }
      if (e.key === 'Tab') {
        // at the first or last column Tab goes on out of the table, as everywhere else
        if (onMove(e.shiftKey ? 'left' : 'right')) e.preventDefault();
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
    if (mainKey(e) && address !== null) {
      openAddress();
      return;
    }
    if (prop.type === 'checkbox') toggle();
    else setEditing({ seed: null });
  };

  const address = addressOf(prop, value);
  const openAddress = (): void => {
    if (address !== null) void call('app.openExternal', { url: address }).catch((err: unknown) => setError(err instanceof Error ? err.message : String(err)));
  };

  const empty = value === undefined || value === null || value === '' || (Array.isArray(value) && value.length === 0);
  return (
    <div
      ref={ref}
      role={layout === 'table' ? 'gridcell' : 'group'}
      tabIndex={tabIndex}
      data-testid={testId}
      data-row-id={row.id}
      data-prop-id={prop.id}
      data-type={prop.type}
      data-editing={editing ? 'true' : undefined}
      aria-label={d.cell.value(prop.name, spokenValue(prop, prop.type === 'checkbox' ? ticked : value))}
      aria-readonly={layout === 'table' ? !editable : undefined}
      aria-keyshortcuts={onOpen ? 'Control+Enter Shift+F10' : undefined}
      className={`group/cell relative flex min-h-(--tk-control-md) min-w-0 cursor-default items-center gap-1 px-2 outline-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent ${layout === 'page' ? 'rounded-md hover:bg-surface-hover' : ''} ${className}`}
      onKeyDown={onKeyDown}
      onClick={onClick}
    >
      {prop.type === 'checkbox' ? (
        <span
          role="checkbox"
          aria-checked={ticked}
          aria-label={prop.name}
          data-testid="checkbox-cell"
          className={`flex h-4 w-4 shrink-0 items-center justify-center rounded-sm border ${ticked ? 'border-accent bg-accent text-on-accent' : 'border-border-input bg-bg'}`}
        >
          {ticked ? <Check size={12} strokeWidth={2.5} aria-hidden="true" /> : null}
        </span>
      ) : editing && TYPED.has(prop.type) ? (
        <TextEditor
          prop={prop}
          initial={editing.seed ?? initialText(prop, value)}
          seeded={editing.seed !== null}
          onCancel={() => {
            setError(null);
            backToCell();
          }}
          onCommit={async (text, then, lateKeys) => {
            // opened and left as it was: nothing to save (the row's edited time stays, and a newer
            // value from another window is not overwritten)
            if (text === initialText(prop, value)) {
              setError(null);
              backToCell(then, lateKeys);
              return true;
            }
            let next: unknown = text;
            if (prop.type === 'number') {
              if (text.trim() === '') next = null;
              else if (readNumber(text) === null) {
                setError(d.cell.invalidNumber);
                return false;
              }
            } else if (prop.type !== 'title' && text.trim() === '') next = null;
            const ok = await save(next);
            if (!ok) return false;
            backToCell(then, lateKeys);
            return true;
          }}
        />
      ) : (
        <>
          <span className={`flex min-w-0 flex-1 items-center ${layout === 'page' ? 'flex-wrap py-1' : ''}`}>
            {empty && layout === 'page' ? <span className="text-faint">{d.cell.empty}</span> : <ValueView prop={prop} value={value} />}
          </span>
          {address !== null ? (
            <button
              type="button"
              tabIndex={layout === 'page' ? 0 : -1}
              data-testid="cell-open-link"
              aria-label={d.cell.openLink(String(value))}
              title={d.cell.openLink(String(value))}
              className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md border border-border bg-bg text-muted opacity-0 hover:bg-surface-hover focus-visible:opacity-100 group-hover/cell:opacity-100"
              onClick={(e) => {
                e.stopPropagation();
                openAddress();
              }}
            >
              <ArrowUpRight size={12} strokeWidth={1.75} aria-hidden="true" />
            </button>
          ) : null}
          {extra}
        </>
      )}
      {editing && PICKED.has(prop.type) && ref.current ? (
        prop.type === 'date' ? (
          <DateEditor anchor={ref.current} prop={prop} value={(value as DateValue | undefined) ?? null} onSave={save} onClose={() => backToCell()} />
        ) : (
          <OptionPicker anchor={ref.current} prop={prop} value={value} seed={editing.seed} onSave={save} onClose={() => backToCell()} />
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

/** Keys pressed while a cell was still saving. */
interface Late {
  moves: { key: string; shiftKey: boolean }[];
  typed: string;
}
const MOVES = new Set(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Tab']);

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
  /** `lateKeys` hands over (once) the keys pressed after the commit began. */
  onCommit: (text: string, then: 'down' | 'right' | 'left' | undefined, lateKeys: () => Late) => Promise<boolean>;
  onCancel: () => void;
}) {
  const late = useRef<Late>({ moves: [], typed: '' });
  const ref = useRef<HTMLInputElement>(null);
  const [text, setText] = useState(initial);
  const done = useRef(false);
  const running = useRef<Promise<boolean> | null>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.focus();
    const end = el.value.length;
    if (seeded) el.setSelectionRange(end, end);
    else el.select();
  }, [seeded]);
  const commit = (then?: 'down' | 'right' | 'left'): Promise<boolean> => {
    // already saving (or dropped with Escape)
    if (done.current) return running.current ?? Promise.resolve(true);
    done.current = true;
    running.current = store(then);
    return running.current;
  };
  // leaving the page or closing the window with the box still open keeps what is in it
  useCommitBeforeLeave(() => commit());
  const store = async (then?: 'down' | 'right' | 'left'): Promise<boolean> => {
    late.current = { moves: [], typed: '' };
    const ok = await onCommit(text, then, () => {
      const keys = late.current;
      late.current = { moves: [], typed: '' };
      return keys;
    });
    if (!ok) {
      done.current = false;
      const { typed } = late.current;
      if (typed !== '') setText((x) => x + typed);
      late.current = { moves: [], typed: '' };
      running.current = null;
      ref.current?.focus();
    }
    return ok;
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
        if (done.current && e.key.length === 1 && !e.ctrlKey && !e.altKey && !e.metaKey) {
          // still saving: this box is about to close, so the letter waits for what opens next
          e.preventDefault();
          late.current.typed += e.key;
        } else if (done.current && MOVES.has(e.key) && !e.ctrlKey && !e.altKey && !e.metaKey) {
          e.preventDefault();
          // after a letter it would move inside the next box, not between cells
          if (late.current.typed === '') late.current.moves.push({ key: e.key, shiftKey: e.shiftKey });
        } else if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
          e.preventDefault();
          void commit();
        } else if (e.key === 'Tab') {
          e.preventDefault();
          void commit(e.shiftKey ? 'left' : 'right');
        } else if (e.key === 'Escape' && !e.nativeEvent.isComposing) {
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
  // What is picked right now: a second Enter can come before the first
  // one is stored, and must build on it. The saves run one after another.
  const pickedNow = useRef(picked);
  const queue = useRef<Promise<void>>(Promise.resolve());
  const inTurn = (job: () => Promise<void>): Promise<void> => {
    const next = queue.current.then(job);
    queue.current = next.catch(() => undefined);
    return next;
  };
  const [active, setActive] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const listId = useId();
  const q = query.trim().toLowerCase();
  const shown = options.filter((o) => q === '' || o.name.toLowerCase().includes(q));
  const exact = options.find((o) => o.name.toLowerCase() === q);
  const canCreate = q !== '' && exact === undefined && !query.includes(',');
  const rows: ({ kind: 'option'; option: SelectOption } | { kind: 'create'; name: string })[] = [
    ...shown.map((option) => ({ kind: 'option' as const, option })),
    ...(canCreate ? [{ kind: 'create' as const, name: query.trim() }] : []),
  ];
  const activeIndex = Math.min(active, Math.max(0, rows.length - 1));

  const apply = async (ids: string[]): Promise<void> => {
    const before = pickedNow.current;
    pickedNow.current = ids;
    setPicked(ids);
    const ok = await onSave(multi ? (ids.length === 0 ? null : ids) : (ids[0] ?? null));
    if (!ok) {
      // the cell shows why; the ticks here must not claim it was stored
      pickedNow.current = before;
      setPicked(before);
    }
  };

  const pick = async (id: string): Promise<void> => {
    const have = pickedNow.current;
    if (multi) await apply(have.includes(id) ? have.filter((x) => x !== id) : [...have, id]);
    else {
      await apply(have[0] === id ? [] : [id]);
      onClose();
    }
  };

  const create = async (name: string): Promise<void> => {
    try {
      // added to the stored list, not to this copy of it: another window may have added some too
      const { property, optionId } = await call('property.addOption', { propertyId: prop.id, name });
      setOptions(optionsOf(property));
      setError(null);
      if (!pickedNow.current.includes(optionId)) await pick(optionId);
    } catch (err) {
      // the property refused the name (too long): say so and put it back in the box
      setError(err instanceof Error ? err.message : String(err));
      setQuery((x) => (x === '' ? name : x));
    }
  };

  const run = async (i: number): Promise<void> => {
    const r = rows[i];
    if (!r) return;
    if (multi) setQuery(''); // at once: letters typed while it is stored belong to the next one
    await inTurn(() => (r.kind === 'option' ? pick(r.option.id) : create(r.name)));
  };

  const pickedOptions = picked.map((id) => options.find((o) => o.id === id)).filter((o): o is SelectOption => o !== undefined);
  return (
    <Popover anchor={anchor} label={d.options.label(prop.name)} onClose={onClose} testId="option-picker" width={280} cover>
      <div className="flex flex-wrap items-center gap-1 border-b border-border px-1.5 pb-1.5 pt-1">
        {pickedOptions.map((o) => (
          <OptionChip key={o.id} option={o} onRemove={() => void inTurn(() => apply(pickedNow.current.filter((x) => x !== o.id)))} />
        ))}
        <input
          data-autofocus=""
          data-testid="option-search"
          role="combobox"
          aria-expanded="true"
          aria-controls={listId}
          aria-activedescendant={rows.length > 0 ? `${listId}-${activeIndex}` : undefined}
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
              void inTurn(() => apply(pickedNow.current.slice(0, -1)));
            }
          }}
        />
      </div>
      {error !== null ? (
        <p role="alert" className="px-2 py-1 text-xs text-danger">
          {error}
        </p>
      ) : null}
      <ul id={listId} role="listbox" aria-label={d.options.label(prop.name)} aria-multiselectable={multi} className="mt-1 flex flex-col">
        {rows.length === 0 ? <li className="px-2 py-1.5 text-xs text-faint">{d.options.none}</li> : null}
        {rows.map((r, i) => (
          <li
            key={r.kind === 'option' ? r.option.id : '__create'}
            role="option"
            id={`${listId}-${i}`}
            ref={i === activeIndex ? (el) => void el?.scrollIntoView({ block: 'nearest' }) : undefined}
            aria-selected={r.kind === 'option' && picked.includes(r.option.id)}
            data-testid={r.kind === 'option' ? 'option-row' : 'option-create'}
            className={`flex h-8 cursor-pointer items-center gap-2 rounded-md px-2 ${i === activeIndex ? 'bg-surface-hover' : ''}`}
            onMouseMove={() => i !== activeIndex && setActive(i)}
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

  const [problem, setProblem] = useState<string | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const closed = useRef(false);

  /** The value in the boxes, or what is wrong with it. */
  const build = (): DateValue | null | { problem: string } => {
    const s = state.current;
    // a date half typed reads as empty: it must not wipe the cell
    if ([...(box.current?.querySelectorAll('input') ?? [])].some((x) => x.validity.badInput)) return { problem: d.date.incomplete };
    if (s.day === '') return s.hasEnd && s.endDay !== '' ? { problem: d.date.incomplete } : null;
    const at = (dd: string, tt: string): string => (s.hasTime ? `${dd}T${tt === '' ? '09:00' : tt}` : dd);
    const startV = at(s.day, s.time);
    if (!s.hasEnd) return { start: startV, end: null };
    if (s.endDay === '') return { problem: d.date.endMissing };
    const endV = at(s.endDay, s.endTime);
    if (endV < startV) return { problem: d.date.endBeforeStart };
    return { start: startV, end: endV };
  };

  /** Saves what is in the boxes. False when it is not a date yet: the panel stays, with the reason. */
  const commit = async (): Promise<boolean> => {
    if (closed.current) return true;
    if (!cleared.current) {
      const next = build();
      if (next !== null && 'problem' in next) {
        setProblem(next.problem);
        return false;
      }
      const same = JSON.stringify(next) === JSON.stringify(value ?? null);
      if (!same && !(await onSave(next))) return false;
    }
    closed.current = true;
    return true;
  };
  useCommitBeforeLeave(commit);
  const close = (): void => {
    void commit().then((ok) => ok && onClose());
  };

  const field = 'h-8 w-full rounded-md border border-border-input bg-bg px-2 text-sm text-fg';
  const row = 'flex items-center justify-between gap-2 px-2 py-1';
  return (
    <Popover anchor={anchor} label={d.date.label(prop.name)} onClose={close} onCancel={onClose} testId="date-editor" width={280} cover>
      <div
        ref={box}
        className="flex flex-col gap-1 p-1"
        onChange={() => setProblem(null)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && e.target instanceof HTMLInputElement && e.target.type !== 'checkbox') {
            e.preventDefault();
            close();
          }
        }}
      >
        {problem !== null ? (
          <p role="alert" data-testid="date-problem" className="px-1 text-xs text-danger">
            {problem}
          </p>
        ) : null}
        <label className="flex flex-col gap-0.5 px-1 text-xs text-muted">
          {d.date.start}
          <input type="date" data-testid="date-start" max="9999-12-31" className={field} value={day} onChange={(e) => setDay(e.target.value)} />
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
            <input type="date" data-testid="date-end" max="9999-12-31" className={field} value={endDay} onChange={(e) => setEndDay(e.target.value)} />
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
              closed.current = true;
              void onSave(null).then(onClose);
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
