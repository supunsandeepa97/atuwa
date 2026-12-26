// The table layout (S16): a header of properties, one row per page, a "+ New" line and "Show more".
// Cells are a grid: arrows move between them, Enter or a typed letter edits (cells.tsx).
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { DragEvent } from 'react';
import { ArrowUpRight, GripVertical, Plus } from 'lucide-react';
import type { Property, QueryResult, RowData, View } from '../../../../data/dbtypes.ts';
import { call } from '../../lib/bridge.ts';
import { mainKey } from '../../lib/platform.ts';
import { openInNewTab, openPage } from '../../state/app.ts';
import { t } from '../../strings/index.ts';
import { Menu } from '../Menu.tsx';
import { Cell } from './cells.tsx';
import { AddPropertyPanel, PropertyMenu, TypeIcon } from './PropertyMenu.tsx';

const d = t.db;
const DEFAULT_WIDTH = 200;
const TITLE_WIDTH = 280;

export interface TableViewProps {
  view: View;
  properties: Property[];
  result: QueryResult | null;
  title: string;
  readOnly: boolean;
  onShowMore: () => void;
  onNewRow: () => Promise<void>;
  onFilterBy: (propertyId: string) => void;
  onClearFilter: () => void;
  /** A row to put the focus in once it is drawn (a row just added). */
  focusRow: string | null;
  onFocused: () => void;
  /**
   * A row just added that may not fit the view (a filter or search it does not match): it stays
   * drawn at the bottom until the focus leaves it, so what is typed into it is never lost.
   */
  pinnedRow: string | null;
  onUnpin: () => void;
}

export function TableView({ view, properties, result, title, readOnly, onShowMore, onNewRow, onFilterBy, onClearFilter, focusRow, onFocused, pinnedRow, onUnpin }: TableViewProps) {
  const gridRef = useRef<HTMLDivElement>(null);
  const [propMenu, setPropMenu] = useState<{ prop: Property; anchor: HTMLElement } | null>(null);
  const [addAnchor, setAddAnchor] = useState<HTMLElement | null>(null);
  const [rowMenu, setRowMenu] = useState<{ row: RowData; anchor: HTMLElement; index: number } | null>(null);
  const [dragging, setDragging] = useState<string | null>(null);
  const [dropAt, setDropAt] = useState<{ id: string; after: boolean } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const byId = new Map(properties.map((p) => [p.id, p]));
  const columns = view.config.columns.filter((c) => c.visible && byId.has(c.propertyId)).map((c) => ({ col: c, prop: byId.get(c.propertyId)! }));
  const shown = result?.rows ?? [];
  const [pinnedData, setPinnedData] = useState<RowData | null>(null);
  const pinnedOutside = pinnedRow !== null && !shown.some((r) => r.id === pinnedRow);
  useEffect(() => {
    if (!pinnedOutside || pinnedRow === null) {
      setPinnedData(null);
      return;
    }
    let alive = true;
    void call('row.get', { pageId: pinnedRow })
      .then((r) => alive && setPinnedData(r.row))
      .catch(() => alive && setPinnedData(null));
    return () => {
      alive = false;
    };
  }, [pinnedOutside, pinnedRow, result]);
  const rows = pinnedOutside && pinnedData !== null && pinnedData.id === pinnedRow ? [...shown, pinnedData] : shown;

  // A cell that had focus keeps it when the rows are drawn again (a sort can move its row, and a
  // moved element loses focus): keys typed next must still land in it.
  // A layout effect: focus is back before any key can arrive.
  const lastCell = useRef<{ row: string; prop: string } | null>(null);
  useLayoutEffect(() => {
    const cellNow = lastCell.current;
    if (cellNow === null) return;
    const active = document.activeElement;
    if (active !== null && active !== document.body) return;
    gridRef.current?.querySelector<HTMLElement>(`[data-row-id="${cellNow.row}"][data-prop-id="${cellNow.prop}"]`)?.focus();
  });

  const sorted = view.config.sorts.length > 0;
  const widthOf = (p: Property, w?: number): number => w ?? (p.type === 'title' ? TITLE_WIDTH : DEFAULT_WIDTH);

  // focus the title cell of a row just added, once it is drawn, and start typing its title
  const drawn = focusRow !== null && rows.some((r) => r.id === focusRow);
  useEffect(() => {
    if (!drawn || focusRow === null) return;
    const el = gridRef.current?.querySelector<HTMLElement>(`[data-row-id="${focusRow}"][data-type="title"]`);
    if (el) {
      el.focus();
      el.click();
    }
    onFocused();
  }, [drawn, focusRow, onFocused]);

  const move = (rowIndex: number, colIndex: number) => (dir: 'up' | 'down' | 'left' | 'right'): boolean => {
    let r = rowIndex;
    let c = colIndex;
    if (dir === 'up') r -= 1;
    if (dir === 'down') r += 1;
    if (dir === 'left') c -= 1;
    if (dir === 'right') c += 1;
    if (c < 0 || c >= columns.length || r < 0 || r >= rows.length) return false;
    const row = rows[r];
    const col = columns[c];
    if (!row || !col) return false;
    gridRef.current?.querySelector<HTMLElement>(`[data-row-id="${row.id}"][data-prop-id="${col.prop.id}"]`)?.focus();
    return true;
  };

  /** Runs an action; when it is refused, says why under the table. */
  const attempt = (job: Promise<unknown>): Promise<void> =>
    job.then(
      () => setNotice(null),
      (err: unknown) => setNotice(err instanceof Error ? err.message : String(err)),
    );

  const saveValue = (row: RowData, prop: Property) => async (value: unknown): Promise<void> => {
    await call('row.setValue', { pageId: row.id, propertyId: prop.id, value });
  };

  const moveRowTo = async (row: RowData, target: RowData | undefined, after: boolean): Promise<void> => {
    if (sorted) {
      setNotice(d.table.movedSorted);
      return;
    }
    if (target) await attempt(call('row.moveNextTo', { pageId: row.id, targetId: target.id, after }));
  };

  const open = async (row: RowData, newTab: boolean): Promise<void> => {
    if (newTab) await openInNewTab(row.id);
    else await openPage(row.id);
  };

  const onDrop = (e: DragEvent, target: RowData): void => {
    e.preventDefault();
    const id = dragging;
    setDragging(null);
    setDropAt(null);
    if (!id || id === target.id) return;
    const row = rows.find((r) => r.id === id);
    if (!row) return;
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const after = e.clientY > rect.top + rect.height / 2;
    void moveRowTo(row, target, after);
  };

  const totalWidth = 32 + columns.reduce((sum, c) => sum + widthOf(c.prop, c.col.width), 0) + 40;
  const left = result ? result.total - rows.length : 0;

  return (
    <div className="relative min-w-0" data-testid="db-table">
      <div className="overflow-x-auto pb-1">
        <div
          ref={gridRef}
          role="grid"
          aria-label={d.table.label(title)}
          aria-rowcount={(result?.total ?? 0) + 1}
          className="text-sm"
          style={{ minWidth: totalWidth }}
          onFocus={(e) => {
            const el = e.target instanceof HTMLElement ? e.target.closest<HTMLElement>('[role="gridcell"]') : null;
            const row = el?.getAttribute('data-row-id');
            const prop = el?.getAttribute('data-prop-id');
            lastCell.current = row && prop ? { row, prop } : null;
          }}
          onBlur={(e) => {
            // focus moves somewhere else on purpose (not lost to a redraw): forget the cell. Also for a
            // place inside the table: onFocus notes the new cell. A redraw between the two used to
            // pull the focus back.
            const next = e.relatedTarget as Node | null;
            if (next !== null && !(next instanceof Element && next.closest('[data-popover]'))) lastCell.current = null;
          }}
        >
          {/* header */}
          <div role="row" className="flex h-(--tk-control-md) border-y border-border text-muted" data-testid="db-header">
            <div className="w-8 shrink-0" aria-hidden="true" />
            {columns.map(({ col, prop }) => (
              <div key={prop.id} role="columnheader" className="flex shrink-0 border-r border-border last:border-r-0" style={{ width: widthOf(prop, col.width) }}>
                <button
                  type="button"
                  data-testid="db-column"
                  data-prop-id={prop.id}
                  data-type={prop.type}
                  aria-haspopup="dialog"
                  disabled={readOnly}
                  className="flex h-full min-w-0 flex-1 items-center gap-1.5 px-2 text-left text-sm hover:bg-surface-hover disabled:hover:bg-transparent"
                  onClick={(e) => setPropMenu({ prop, anchor: e.currentTarget })}
                >
                  <TypeIcon type={prop.type} />
                  <span className="truncate">{prop.name}</span>
                </button>
              </div>
            ))}
            {readOnly ? null : (
              <div role="columnheader" className="shrink-0">
              <button
                type="button"
                aria-label={d.table.addProperty}
                title={d.table.addProperty}
                data-testid="add-property-button"
                className="flex h-full w-10 shrink-0 items-center justify-center hover:bg-surface-hover"
                onClick={(e) => setAddAnchor(e.currentTarget)}
              >
                <Plus size={14} strokeWidth={1.75} aria-hidden="true" />
              </button>
              </div>
            )}
          </div>

          {/* rows */}
          {rows.map((row, ri) => (
            <div
              key={row.id}
              role="row"
              aria-rowindex={ri + 2}
              data-testid="db-row"
              data-row-id={row.id}
              className={`group/row relative flex border-b border-border ${dragging === row.id ? 'opacity-50' : ''}`}
              onDragOver={(e) => {
                if (!dragging) return;
                e.preventDefault();
                const rect = e.currentTarget.getBoundingClientRect();
                setDropAt({ id: row.id, after: e.clientY > rect.top + rect.height / 2 });
              }}
              onDragLeave={() => setDropAt((x) => (x?.id === row.id ? null : x))}
              onBlur={(e) => {
                if (row.id !== pinnedRow) return;
                const next = e.relatedTarget as Node | null;
                if (next instanceof Element && (e.currentTarget.contains(next) || next.closest('[data-popover]'))) return;
                if (next === null) return; // lost to a redraw, not left on purpose
                onUnpin();
              }}
              onDrop={(e) => onDrop(e, row)}
            >
              {dropAt?.id === row.id ? <div aria-hidden="true" className={`pointer-events-none absolute right-0 left-8 h-0.5 bg-accent ${dropAt.after ? '-bottom-px' : '-top-px'}`} /> : null}
              <div role="gridcell" className="flex w-8 shrink-0 items-center justify-center">
                {readOnly ? null : (
                  <button
                    type="button"
                    draggable
                    tabIndex={-1}
                    aria-label={d.table.rowMenu(row.title === '' ? t.shell.untitled : row.title)}
                    title={d.table.dragRow}
                    data-testid="row-handle"
                    className="flex h-6 w-5 cursor-grab items-center justify-center rounded-sm text-faint opacity-0 hover:bg-surface-hover focus-visible:opacity-100 group-hover/row:opacity-100"
                    onClick={(e) => setRowMenu({ row, anchor: e.currentTarget, index: ri })}
                    onDragStart={(e) => {
                      setDragging(row.id);
                      e.dataTransfer.effectAllowed = 'move';
                      e.dataTransfer.setData('text/plain', row.id);
                    }}
                    onDragEnd={() => {
                      setDragging(null);
                      setDropAt(null);
                    }}
                  >
                    <GripVertical size={14} strokeWidth={1.75} aria-hidden="true" />
                  </button>
                )}
              </div>
              {columns.map(({ col, prop }, ci) => (
                <div key={prop.id} className="flex shrink-0 border-r border-border last:border-r-0" style={{ width: widthOf(prop, col.width) }}>
                  <Cell
                    prop={prop}
                    row={row}
                    readOnly={readOnly}
                    tabIndex={ri === 0 && ci === 0 ? 0 : -1}
                    className="w-full"
                    onSave={saveValue(row, prop)}
                    onMove={move(ri, ci)}
                    onOpen={() => void open(row, false)}
                    onMenu={readOnly ? undefined : (anchor) => setRowMenu({ row, anchor, index: ri })}
                    extra={
                      prop.type === 'title' ? (
                        <>
                          {row.iconEmoji ? <span aria-hidden="true" className="order-first">{row.iconEmoji}</span> : null}
                          <button
                            type="button"
                            tabIndex={-1}
                            data-testid="row-open"
                            aria-label={d.table.openRow(row.title === '' ? t.shell.untitled : row.title)}
                            className="flex h-6 shrink-0 items-center gap-1 rounded-md border border-border bg-bg px-1.5 text-xs text-muted opacity-0 hover:bg-surface-hover focus-visible:opacity-100 group-hover/row:opacity-100"
                            onClick={(e) => {
                              e.stopPropagation();
                              void open(row, mainKey(e));
                            }}
                          >
                            <ArrowUpRight size={12} strokeWidth={1.75} aria-hidden="true" />
                            {d.table.open}
                          </button>
                        </>
                      ) : undefined
                    }
                  />
                </div>
              ))}
            </div>
          ))}

          {/* empty states */}
          {result !== null && rows.length === 0 ? (
            <div className="flex items-center gap-2 border-b border-border px-10 py-2 text-sm text-faint" role="status" data-testid={result.all === 0 ? 'db-empty' : 'db-no-match'}>
              {result.all === 0 ? (
                <span>{d.table.empty}</span>
              ) : (
                <>
                  <span>{d.table.noMatch}</span>
                  {view.config.filter ? (
                    <button type="button" className="rounded-md px-1.5 text-accent hover:bg-surface-hover" onClick={onClearFilter}>
                      {d.table.clearFilter}
                    </button>
                  ) : null}
                </>
              )}
            </div>
          ) : null}

          {left > 0 ? (
            <button type="button" data-testid="show-more" className="flex h-(--tk-control-md) w-full items-center border-b border-border px-10 text-left text-sm text-muted hover:bg-surface-hover" onClick={onShowMore}>
              {d.table.showMore(left)}
            </button>
          ) : null}

          {readOnly ? null : (
            <button type="button" data-testid="new-row-line" className="flex h-(--tk-control-md) w-full items-center gap-1.5 px-2.5 text-left text-sm text-faint hover:bg-surface-hover" onClick={() => void onNewRow()}>
              <Plus size={14} strokeWidth={1.75} aria-hidden="true" />
              {d.table.newRow}
            </button>
          )}
        </div>
      </div>
      {notice !== null ? (
        <div role="status" className="px-2 py-1 text-xs text-muted" data-testid="db-notice">
          {notice}
        </div>
      ) : null}

      {propMenu !== null ? (
        <PropertyMenu
          anchor={propMenu.anchor}
          prop={byId.get(propMenu.prop.id) ?? propMenu.prop}
          view={view}
          onClose={() => setPropMenu(null)}
          onFilter={() => onFilterBy(propMenu.prop.id)}
        />
      ) : null}
      {addAnchor !== null ? <AddPropertyPanel anchor={addAnchor} view={view} afterPropertyId={columns[columns.length - 1]?.prop.id ?? null} onClose={() => setAddAnchor(null)} /> : null}
      {rowMenu !== null ? (
        <Menu
          label={d.table.rowMenu(rowMenu.row.title)}
          testId="row-menu"
          anchor={rowMenu.anchor}
          onClose={() => setRowMenu(null)}
          items={[
            { kind: 'action', id: 'open', label: d.table.rowOpen, onRun: () => void open(rowMenu.row, false) },
            {
              kind: 'action',
              id: 'duplicate',
              label: t.shell.rowMenu.duplicate,
              onRun: () => void attempt(call('page.duplicate', { pageId: rowMenu.row.id })),
            },
            {
              kind: 'action',
              id: 'up',
              label: d.table.rowMoveUp,
              disabled: rowMenu.index === 0,
              onRun: () => void moveRowTo(rowMenu.row, rows[rowMenu.index - 1], false),
            },
            {
              kind: 'action',
              id: 'down',
              label: d.table.rowMoveDown,
              disabled: rowMenu.index >= rows.length - 1,
              onRun: () => void moveRowTo(rowMenu.row, rows[rowMenu.index + 1], true),
            },
            { kind: 'separator' },
            {
              kind: 'action',
              id: 'delete',
              label: d.table.rowDelete, danger: true,
              onRun: () => {
                // the keyboard goes on to the row next to it
                const beside = rows[rowMenu.index + 1] ?? rows[rowMenu.index - 1];
                const first = columns[0]?.prop.id;
                lastCell.current = beside && first ? { row: beside.id, prop: first } : null;
                void attempt(call('page.trash', { pageId: rowMenu.row.id }));
              },
            },
          ]}
        />
      ) : null}
    </div>
  );
}

