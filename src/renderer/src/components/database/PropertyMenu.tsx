// The property header menu (rename, change type, sort, filter, hide, move, delete), the type
// picker, and the panel that adds a property.
import { useEffect, useId, useRef, useState } from 'react';
import type { ComponentType } from 'react';
import {
  AlignLeft, ArrowDown, ArrowLeft, ArrowRight, ArrowUp, Calendar, CircleChevronDown, CircleDot, Clock, EyeOff, Fingerprint, Hash, History,
  Link, List, ListFilter, Mail, Paperclip, Phone, SquareCheck, Tags, Trash2, Type,
} from 'lucide-react';
import type { Property, PropertyType, SelectOption, View } from '../../../../data/dbtypes.ts';
import { DATE_FORMATS } from '../../../../data/dbtypes.ts';
import { call } from '../../lib/bridge.ts';
import { useCommitBeforeLeave } from '../../state/app.ts';
import { t } from '../../strings/index.ts';
import { ConfirmDialog } from '../ConfirmDialog.tsx';
import { OptionList } from './OptionList.tsx';
import { Popover } from './Popover.tsx';

const d = t.db;

type IconType = ComponentType<{ size?: number; strokeWidth?: number; className?: string; 'aria-hidden'?: boolean | 'true' }>;

export const TYPE_ICON: Record<PropertyType, IconType> = {
  title: Type,
  text: AlignLeft,
  number: Hash,
  select: CircleChevronDown,
  multi_select: Tags,
  status: CircleDot,
  date: Calendar,
  checkbox: SquareCheck,
  url: Link,
  email: Mail,
  phone: Phone,
  files: Paperclip,
  created_time: Clock,
  last_edited_time: History,
  unique_id: Fingerprint,
};

/** Types a person can pick in D0/D1 (files arrives with its upload cell in D1). */
export const PICKABLE: PropertyType[] = ['text', 'number', 'select', 'multi_select', 'status', 'date', 'checkbox', 'url', 'email', 'phone', 'created_time', 'last_edited_time', 'unique_id'];

export function TypeIcon({ type, size = 14 }: { type: PropertyType; size?: number }) {
  const Icon = TYPE_ICON[type] ?? AlignLeft;
  return <Icon size={size} strokeWidth={1.75} aria-hidden="true" className="shrink-0 text-muted" />;
}

/** A list of types to pick from, filtered by typing. */
function TypeList({ current, onPick, testId, focusNow = false }: { current?: PropertyType; onPick: (type: PropertyType) => void; testId: string; /** Take the focus when shown (it replaces the menu). */ focusNow?: boolean }) {
  const listId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (focusNow) inputRef.current?.focus();
  }, [focusNow]);
  const [q, setQ] = useState('');
  const [active, setActive] = useState(0);
  /** The highlight went by the arrow keys: only then is the list scrolled to it. */
  const moved = useRef(false);
  const shown = PICKABLE.filter((ty) => d.types[ty].toLowerCase().includes(q.trim().toLowerCase()));
  const idx = Math.min(active, Math.max(0, shown.length - 1));
  return (
    <div className="flex flex-col" data-testid={testId}>
      <input
        ref={inputRef}
        role="combobox"
        aria-expanded="true"
        aria-controls={listId}
        aria-activedescendant={shown.length > 0 ? `${listId}-${idx}` : undefined}
        aria-label={d.property.typeFilter}
        placeholder={d.property.typeFilter}
        value={q}
        data-testid="type-filter"
        className="mx-1 mb-1 h-8 rounded-md border border-border-input bg-bg px-2 text-sm text-fg outline-none placeholder:text-faint focus-visible:border-accent"
        onChange={(e) => {
          setQ(e.target.value);
          setActive(0);
        }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') {
            e.preventDefault();
            moved.current = true;
            setActive((a) => Math.min(a + 1, shown.length - 1));
          } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            moved.current = true;
            setActive((a) => Math.max(a - 1, 0));
          } else if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
            e.preventDefault();
            const ty = shown[idx];
            if (ty) onPick(ty);
          }
        }}
      />
      <ul id={listId} role="listbox" aria-label={d.property.pickType} className="flex flex-col">
        {shown.map((ty, i) => (
          <li
            key={ty}
            role="option"
            id={`${listId}-${i}`}
            ref={i === idx && moved.current ? (el) => void el?.scrollIntoView({ block: 'nearest' }) : undefined}
            aria-selected={ty === current}
            data-testid="type-option"
            data-type={ty}
            className={`flex h-9 cursor-pointer items-center gap-2 rounded-md px-2 ${i === idx ? 'bg-surface-hover' : ''}`}
            onMouseEnter={() => {
              moved.current = false;
              setActive(i);
            }}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => onPick(ty)}
          >
            <TypeIcon type={ty} size={16} />
            <span className="flex min-w-0 flex-col leading-tight">
              <span className="text-sm text-fg">{d.types[ty]}</span>
              <span className="truncate text-xs text-faint">{d.typeHints[ty]}</span>
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** The panel behind the header's "+": a name and a type. Creates the property, visible in this view. */
export function AddPropertyPanel({ anchor, view, afterPropertyId, onClose, onAdded }: { anchor: HTMLElement; view: View; afterPropertyId: string | null; onClose: () => void; onAdded?: (p: Property) => void }) {
  const [name, setName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const add = async (type: PropertyType): Promise<void> => {
    try {
      const { property } = await call('property.create', {
        dataSourceId: view.dataSourceId,
        type,
        name: name.trim() === '' ? undefined : name.trim(),
        viewId: view.id,
        afterPropertyId,
      });
      onClose();
      onAdded?.(property);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };
  return (
    <Popover anchor={anchor} label={d.property.addTitle} onClose={onClose} testId="add-property" width={300}>
      <label className="flex flex-col gap-0.5 px-1 pb-1 text-xs text-muted">
        {d.property.addName}
        <input
          data-autofocus=""
          data-testid="new-property-name"
          value={name}
          className="h-8 rounded-md border border-border-input bg-bg px-2 text-sm text-fg outline-none focus-visible:border-accent"
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
              e.preventDefault();
              void add('text');
            }
          }}
        />
      </label>
      <p className="px-2 pb-1 pt-1 text-xs text-muted">{d.property.addType}</p>
      <TypeList onPick={(ty) => void add(ty)} testId="add-property-types" />
      {error !== null ? (
        <p role="alert" className="px-2 py-1 text-xs text-danger">
          {error}
        </p>
      ) : null}
    </Popover>
  );
}

export interface PropertyMenuProps {
  anchor: HTMLElement;
  prop: Property;
  view: View;
  onClose: () => void;
  /** Opens the filter editor with a new rule on this property. */
  onFilter: () => void;
}

/** The header menu of a property. The name box saves on Enter or a click outside; Escape drops it. */
export function PropertyMenu({ anchor, prop, view, onClose, onFilter }: PropertyMenuProps) {
  const [name, setName] = useState(prop.name);
  const [part, setPart] = useState<'menu' | 'type' | 'options'>('menu');
  /** A question in place of the menu: a change that cannot be taken back, or a delete. */
  const [asking, setAsking] = useState<{ title: string; body: string; label: string; onYes: () => Promise<unknown>; back: 'menu' | 'options' | null } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const isTitle = prop.type === 'title';

  const saveName = async (): Promise<boolean> => {
    const trimmed = name.trim();
    if (trimmed === prop.name || trimmed === '') return true;
    try {
      await call('property.update', { propertyId: prop.id, name: trimmed });
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      return false;
    }
  };
  // a name that is refused keeps the menu open, with the reason
  const nameRef = useRef<HTMLInputElement>(null);
  const close = (): void => {
    void saveName().then((ok) => {
      if (ok) onClose();
      else nameRef.current?.focus(); // back to the name: Escape drops it, typing mends it
    });
  };
  useCommitBeforeLeave(saveName);
  const columns = view.config.columns;
  const at = columns.findIndex((c) => c.propertyId === prop.id);
  const visibleOrder = columns.filter((c) => c.visible);
  const vIndex = visibleOrder.findIndex((c) => c.propertyId === prop.id);

  const moveBy = async (dir: -1 | 1): Promise<void> => {
    const target = visibleOrder[vIndex + dir];
    if (!target) return;
    const next = columns.slice();
    const from = at;
    const to = next.findIndex((c) => c.propertyId === target.propertyId);
    const [item] = next.splice(from, 1);
    next.splice(to, 0, item!);
    await call('view.update', { viewId: view.id, config: { columns: next } });
  };

  const run = (fn: () => Promise<unknown> | void) => async (): Promise<void> => {
    const ok = await saveName();
    if (!ok) return;
    try {
      await fn();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const setConfig = (patch: Record<string, unknown>): void => {
    call('property.update', { propertyId: prop.id, config: { ...prop.config, ...patch } }).then(
      () => setError(null),
      (err: unknown) => setError(err instanceof Error ? err.message : String(err)),
    );
  };

  const changeType = async (type: PropertyType): Promise<void> => {
    if (type === prop.type) return onClose();
    if (!(await saveName())) return;
    const change = (): Promise<unknown> => call('property.changeType', { propertyId: prop.id, type });
    try {
      const { filled, lost } = await call('property.typeChangeLoss', { propertyId: prop.id, type });
      if (lost > 0) {
        setAsking({ title: d.property.changeTitle(d.types[type]), body: d.property.changeBody(lost, filled), label: d.property.changeConfirm, onYes: change, back: null });
        return;
      }
      await change();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const deleteOption = async (option: SelectOption): Promise<void> => {
    const remove = (): Promise<unknown> => call('property.deleteOption', { propertyId: prop.id, optionId: option.id });
    try {
      const { rows } = await call('property.optionUse', { propertyId: prop.id, optionId: option.id });
      if (rows > 0) setAsking({ title: d.options.deleteTitle(option.name), body: d.options.deleteBody(rows), label: d.options.deleteConfirm, onYes: remove, back: 'options' });
      else await remove();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  if (asking !== null) {
    const { back } = asking;
    return (
      <ConfirmDialog
        title={asking.title}
        body={asking.body}
        confirmLabel={asking.label}
        onCancel={() => setAsking(null)}
        onConfirm={() => {
          asking.onYes().then(
            () => (back === null ? onClose() : setAsking(null)),
            (err: unknown) => {
              setError(err instanceof Error ? err.message : String(err));
              setAsking(null);
            },
          );
        }}
      />
    );
  }

  const hasOptions = prop.type === 'select' || prop.type === 'multi_select' || prop.type === 'status';
  const hasDate = prop.type === 'date' || prop.type === 'created_time' || prop.type === 'last_edited_time';
  const pickBox = 'h-7 min-w-0 flex-1 rounded-md border border-border-input bg-bg px-1.5 text-sm text-fg outline-none focus-visible:border-accent';
  const pickLine = 'flex h-8 shrink-0 items-center gap-2 px-2 text-sm text-fg';
  const storedFormat = String(prop.config.format ?? 'number');

  const item = 'flex h-8 w-full items-center gap-2 rounded-md px-2 text-left text-sm text-fg hover:bg-surface-hover focus-visible:bg-surface-hover focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent disabled:text-disabled disabled:hover:bg-transparent';
  return (
    <Popover anchor={anchor} label={d.property.menu(prop.name)} onClose={close} onCancel={onClose} testId="property-menu" width={part === 'options' ? 320 : 260}>
      <input
        ref={nameRef}
        data-autofocus=""
        data-testid="property-name"
        aria-label={d.property.nameLabel}
        value={name}
        className="mx-1 mb-1 h-8 rounded-md border border-border-input bg-bg px-2 text-sm text-fg outline-none focus-visible:border-accent"
        onChange={(e) => setName(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
            e.preventDefault();
            close();
          }
        }}
      />
      {error !== null ? (
        <p role="alert" data-testid="property-error" className="px-2 pb-1 text-xs text-danger">
          {error}
        </p>
      ) : null}
      {part === 'type' ? (
        <TypeList current={prop.type} testId="change-type" focusNow onPick={(type) => void changeType(type)} />
      ) : part === 'options' ? (
        <OptionList prop={prop} onDelete={(o) => void deleteOption(o)} />
      ) : (
        <div role="menu" aria-label={d.property.menu(prop.name)} className="flex flex-col">
          <button type="button" role="menuitem" data-testid="prop-change-type" className={item} disabled={isTitle} aria-describedby={isTitle ? 'title-locked' : undefined} onClick={() => setPart('type')}>
            <TypeIcon type={prop.type} size={16} />
            <span className="flex-1">{d.property.changeType}</span>
            <span className="text-xs text-faint">{d.types[prop.type]}</span>
          </button>
          {hasOptions ? (
            <button type="button" role="menuitem" data-testid="prop-options" className={item} onClick={() => setPart('options')}>
              <List size={16} strokeWidth={1.75} aria-hidden="true" className="text-muted" />
              {d.options.edit}
            </button>
          ) : null}
          {prop.type === 'number' ? (
            <label className={pickLine}>
              <span className="shrink-0">{d.property.numberFormat}</span>
              <select data-testid="number-format" className={pickBox} value={storedFormat} onChange={(e) => setConfig({ format: e.target.value })}>
                {[...new Set([...Object.keys(d.numberFormats), storedFormat])].map((f) => (
                  <option key={f} value={f}>
                    {d.numberFormats[f] ?? f.replace(/_/g, ' ')}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
          {hasDate ? (
            <>
              <label className={pickLine}>
                <span className="shrink-0">{d.property.dateFormat}</span>
                <select data-testid="date-format" className={pickBox} value={String(prop.config.dateFormat ?? 'full')} onChange={(e) => setConfig({ dateFormat: e.target.value })}>
                  {DATE_FORMATS.map((f) => (
                    <option key={f} value={f}>
                      {d.dateFormats[f]}
                    </option>
                  ))}
                </select>
              </label>
              <label className={pickLine}>
                <span className="shrink-0">{d.property.timeFormat}</span>
                <select data-testid="time-format" className={pickBox} value={String(prop.config.timeFormat ?? '12_hour')} onChange={(e) => setConfig({ timeFormat: e.target.value })}>
                  <option value="12_hour">{d.timeFormats['12_hour']}</option>
                  <option value="24_hour">{d.timeFormats['24_hour']}</option>
                </select>
              </label>
            </>
          ) : null}
          <div className="my-1 border-t border-border" role="separator" />
          <button type="button" role="menuitem" data-testid="prop-sort-asc" className={item} onClick={run(() => call('view.update', { viewId: view.id, config: { sorts: [{ propertyId: prop.id, direction: 'ascending' }] } }))}>
            <ArrowUp size={16} strokeWidth={1.75} aria-hidden="true" className="text-muted" />
            {d.property.sortAsc}
          </button>
          <button type="button" role="menuitem" data-testid="prop-sort-desc" className={item} onClick={run(() => call('view.update', { viewId: view.id, config: { sorts: [{ propertyId: prop.id, direction: 'descending' }] } }))}>
            <ArrowDown size={16} strokeWidth={1.75} aria-hidden="true" className="text-muted" />
            {d.property.sortDesc}
          </button>
          <button type="button" role="menuitem" data-testid="prop-filter" className={item} onClick={run(onFilter)}>
            <ListFilter size={16} strokeWidth={1.75} aria-hidden="true" className="text-muted" />
            {d.property.filter}
          </button>
          <div className="my-1 border-t border-border" role="separator" />
          <button type="button" role="menuitem" data-testid="prop-move-left" className={item} disabled={vIndex <= 0} onClick={run(() => moveBy(-1))}>
            <ArrowLeft size={16} strokeWidth={1.75} aria-hidden="true" className="text-muted" />
            {d.property.moveLeft}
          </button>
          <button type="button" role="menuitem" data-testid="prop-move-right" className={item} disabled={vIndex < 0 || vIndex >= visibleOrder.length - 1} onClick={run(() => moveBy(1))}>
            <ArrowRight size={16} strokeWidth={1.75} aria-hidden="true" className="text-muted" />
            {d.property.moveRight}
          </button>
          <button
            type="button"
            role="menuitem"
            data-testid="prop-hide"
            className={item}
            disabled={isTitle}
            onClick={run(() => call('view.update', { viewId: view.id, config: { columns: columns.map((c) => (c.propertyId === prop.id ? { ...c, visible: false } : c)) } }))}
          >
            <EyeOff size={16} strokeWidth={1.75} aria-hidden="true" className="text-muted" />
            {d.property.hide}
          </button>
          <div className="my-1 border-t border-border" role="separator" />
          <button type="button" role="menuitem" data-testid="prop-delete" className={`${item} ${isTitle ? '' : 'text-danger'}`} disabled={isTitle} aria-describedby={isTitle ? 'title-locked' : undefined} onClick={() => setAsking({ title: d.property.deleteTitle(prop.name), body: d.property.deleteBody, label: d.property.deleteConfirm, onYes: () => call('property.delete', { propertyId: prop.id }), back: null })}>
            <Trash2 size={16} strokeWidth={1.75} aria-hidden="true" />
            {d.property.remove}
          </button>
          {isTitle ? (
            <p id="title-locked" className="px-2 py-1 text-xs text-faint">
              {d.property.titleLocked}
            </p>
          ) : null}
        </div>
      )}
    </Popover>
  );
}
