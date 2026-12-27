// The left panel: fixed entries (search, home, new page), the favourites, and the page tree with
// drag and drop, the row menu, rename in place and the keyboard paths for moving pages.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent, PointerEvent as ReactPointerEvent } from 'react';
import { DndContext, MeasuringStrategy, pointerWithin, PointerSensor, useDraggable, useDroppable, useSensor, useSensors } from '@dnd-kit/core';
import type { DragEndEvent, DragMoveEvent, DragOverEvent, DragStartEvent } from '@dnd-kit/core';
import { ChevronRight, ChevronsLeft, FileText, House, Table, MoreHorizontal, Plus, Search, Settings as SettingsIcon, Trash2 } from 'lucide-react';
import type { PageSummary } from '../../../data/types.ts';
import { call } from '../lib/bridge.ts';
import { keys, mainKey } from '../lib/platform.ts';
import { copyPageLink, createInside, createRowIn, duplicatePage, moveAmongSiblings, movePageTo, toggleFavourite, trashPage } from '../lib/pageActions.ts';
import { t } from '../strings/index.ts';
import {
  openHome,
  openInNewTab,
  openMoveTo,
  openPage,
  rememberTitle,
  saveOpenPage,
  setSearchOpen,
  setExchange,
  setSettingsOpen,
  setSidebarCollapsed,
  setSidebarWidth,
  setTrashOpen,
  SIDEBAR_MAX,
  SIDEBAR_MIN,
  UNTITLED,
  useAppState,
} from '../state/app.ts';
import { Menu } from './Menu.tsx';
import { UpdateNotice } from './UpdateNotice.tsx';
import type { MenuItem } from './Menu.tsx';

interface Row {
  page: PageSummary;
  level: number;
}

type Item = { kind: 'row'; row: Row } | { kind: 'empty'; parentId: string; level: number };
type Zone = 'before' | 'inside' | 'after';

function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : t.shell.sidebar.fallbackError;
}

const labelOf = (p: PageSummary): string => (p.title === '' ? UNTITLED : p.title);

export function Sidebar() {
  const { pageId, treeVersion, home, sidebarCollapsed, sidebarWidth, trashOpen } = useAppState();
  const s = t.shell.sidebar;
  const [roots, setRoots] = useState<PageSummary[] | null>(null);
  const [childMap, setChildMap] = useState<Record<string, PageSummary[]>>({});
  const [favourites, setFavourites] = useState<PageSummary[]>([]);
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set());
  const [focusedId, setFocusedId] = useState<string | null>(null);
  /** The list could not be loaded: goes away when it loads. */
  const [loadError, setLoadError] = useState<string | null>(null);
  /** An action was refused: stays until the next action, whatever reloads in between. */
  const [actionError, setError] = useState<string | null>(null);
  const error = actionError ?? loadError;
  const [announce, setAnnounce] = useState('');
  const [menu, setMenu] = useState<{ page: PageSummary; anchor: HTMLElement } | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [dragId, setDragId] = useState<string | null>(null);
  const [drop, setDrop] = useState<{ id: string; zone: Zone; refused: boolean } | null>(null);

  const expandedRef = useRef(expanded);
  expandedRef.current = expanded;
  const loadSeq = useRef(0);
  const revealedFor = useRef<string | null>(null);
  const treeRef = useRef<HTMLDivElement>(null);

  // Reload the top level, the favourites and every expanded parent. Newest call wins.
  const reload = useCallback(async () => {
    const seq = ++loadSeq.current;
    const ids = [...expandedRef.current];
    const [top, favs, ...kids] = await Promise.allSettled([
      call('page.children', { parentId: null }),
      call('page.favourites'),
      ...ids.map((id) => call('page.children', { parentId: id })),
    ]);
    if (seq !== loadSeq.current) return;
    if (top === undefined || top.status === 'rejected') {
      setLoadError(messageOf(top?.status === 'rejected' ? top.reason : undefined));
      return;
    }
    setLoadError(null);
    setRoots(top.value as PageSummary[]);
    if (favs?.status === 'fulfilled') setFavourites(favs.value as PageSummary[]);
    const gone: string[] = [];
    const fresh: Record<string, PageSummary[]> = {};
    kids.forEach((res, i) => {
      const id = ids[i];
      if (id === undefined) return;
      if (res.status === 'fulfilled') fresh[id] = res.value as PageSummary[];
      else gone.push(id);
    });
    setChildMap((prev) => ({ ...prev, ...fresh }));
    if (gone.length > 0) {
      setExpanded((prev) => {
        const next = new Set(prev);
        for (const id of gone) next.delete(id);
        return next;
      });
    }
  }, []);

  useEffect(() => {
    void reload();
  }, [reload, treeVersion]);

  const loadChildren = useCallback(async (parentId: string) => {
    try {
      const list = await call('page.children', { parentId });
      // A page is in one place only. The rest of the tree is read again a moment later; until then a
      // page that just moved here must not show at its old place as well.
      const here = new Set(list.map((p) => p.id));
      const others = (pages: PageSummary[]): PageSummary[] => (pages.some((p) => here.has(p.id)) ? pages.filter((p) => !here.has(p.id)) : pages);
      setRoots((prev) => prev && others(prev));
      setChildMap((prev) => ({ ...Object.fromEntries(Object.entries(prev).map(([id, pages]) => [id, others(pages)])), [parentId]: list }));
      setLoadError(null);
    } catch (err) {
      setLoadError(messageOf(err));
    }
  }, []);

  const expand = useCallback(
    (id: string) => {
      setExpanded((prev) => (prev.has(id) ? prev : new Set(prev).add(id)));
      void loadChildren(id);
    },
    [loadChildren],
  );

  const collapse = useCallback((id: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      next.delete(id);
      return next;
    });
  }, []);

  // Make the open page visible once: open its parents (loaded from page.path).
  useEffect(() => {
    if (pageId === null || revealedFor.current === pageId) return;
    revealedFor.current = pageId;
    call('page.path', { pageId })
      .then((path) => {
        const parents = path.slice(0, -1).map((p) => p.id);
        for (const id of parents) expand(id);
      })
      .catch(() => undefined);
  }, [pageId, expand]);

  const items = useMemo<Item[]>(() => {
    const out: Item[] = [];
    const walk = (list: PageSummary[], level: number) => {
      for (const page of list) {
        out.push({ kind: 'row', row: { page, level } });
        if (expanded.has(page.id)) {
          const kids = childMap[page.id];
          if (kids === undefined) continue;
          if (kids.length === 0 && page.kind !== 'database') out.push({ kind: 'empty', parentId: page.id, level: level + 1 });
          else walk(kids, level + 1);
        }
      }
    };
    walk(roots ?? [], 1);
    return out;
  }, [roots, childMap, expanded]);

  const rows = useMemo(() => items.flatMap((it) => (it.kind === 'row' ? [it.row] : [])), [items]);
  const byId = useMemo(() => new Map(rows.map((r) => [r.page.id, r])), [rows]);

  const tabStopId = useMemo(() => {
    if (focusedId !== null && rows.some((r) => r.page.id === focusedId)) return focusedId;
    if (pageId !== null && rows.some((r) => r.page.id === pageId)) return pageId;
    return rows[0]?.page.id ?? null;
  }, [focusedId, pageId, rows]);

  const focusRow = (id: string) => {
    setFocusedId(id);
    window.requestAnimationFrame(() => treeRef.current?.querySelector<HTMLElement>(`[data-page-id="${CSS.escape(id)}"]`)?.focus());
  };

  /** After a page was moved: back to its row, unless the person has gone to another row meanwhile. */
  const focusMoved = (id: string) => {
    window.requestAnimationFrame(() => {
      const row = document.activeElement?.closest<HTMLElement>('[data-testid="tree-row"]');
      if (row && row.dataset.pageId !== id) return;
      setFocusedId(id);
      treeRef.current?.querySelector<HTMLElement>(`[data-page-id="${CSS.escape(id)}"]`)?.focus();
    });
  };

  /** Runs a page action, showing a refusal in the sidebar. */
  const act = async (fn: () => Promise<unknown>): Promise<void> => {
    setError(null);
    try {
      await fn();
    } catch (err) {
      setError(messageOf(err));
    }
  };

  const createPage = (parentId: string | null) =>
    act(async () => {
      if (parentId !== null) expand(parentId);
      await createInside(parentId);
    });

  /** "+" on a row: a page inside a page, a row in a database. */
  const addInside = (page: PageSummary) => (page.kind === 'database' ? act(() => createRowIn(page.id)) : createPage(page.id));

  /** Is `id` the dragged page or inside it? (only rows on screen can be targets) */
  const isInside = (id: string, ancestor: string): boolean => {
    let cur: string | null = id;
    while (cur !== null) {
      if (cur === ancestor) return true;
      cur = byId.get(cur)?.page.parentId ?? null;
    }
    return false;
  };

  const nest = (page: PageSummary, dir: 'in' | 'out') =>
    act(async () => {
      if (dir === 'in') {
        const sibs = page.parentId === null ? (roots ?? []) : (childMap[page.parentId] ?? []);
        const i = sibs.findIndex((p) => p.id === page.id);
        const prev = sibs[i - 1];
        if (!prev) return;
        await movePageTo(page.id, prev.id);
        expand(prev.id);
        setAnnounce(s.moved(labelOf(page), labelOf(prev)));
      } else {
        if (page.parentId === null) return;
        const parent = byId.get(page.parentId)?.page;
        const grand = parent?.parentId ?? null;
        await movePageTo(page.id, grand, { after: page.parentId });
        setAnnounce(s.moved(labelOf(page), grand === null ? null : labelOf(byId.get(grand)?.page ?? page)));
      }
      focusMoved(page.id);
    });

  const reorder = (page: PageSummary, dir: -1 | 1) =>
    act(async () => {
      if (await moveAmongSiblings(page, dir)) setAnnounce(s.movedOrder(labelOf(page)));
      focusMoved(page.id);
    });

  const menuItems = (page: PageSummary): MenuItem[] => {
    const m = t.shell.rowMenu;
    return [
      { kind: 'action', id: 'newTab', label: t.desktop.windows.openInNewTab, shortcut: keys('Ctrl+click'), onRun: () => void openInNewTab(page.id) },
      {
        kind: 'action',
        id: 'newWindow',
        label: t.desktop.windows.openInNewWindow,
        onRun: () => void act(async () => {
          await saveOpenPage();
          await call('window.open', { pageId: page.id });
        }),
      },
      { kind: 'separator' },
      { kind: 'action', id: 'add', label: page.kind === 'database' ? m.addRow : m.addInside, onRun: () => void addInside(page) },
      { kind: 'action', id: 'rename', label: m.rename, shortcut: 'F2', onRun: () => setRenaming(page.id) },
      {
        kind: 'action',
        id: 'favourite',
        label: page.isFavourite ? m.favouriteOff : m.favouriteOn,
        onRun: () => void act(() => toggleFavourite(page.id, !page.isFavourite)),
      },
      { kind: 'action', id: 'duplicate', label: m.duplicate, onRun: () => void act(() => duplicatePage(page.id)) },
      { kind: 'action', id: 'moveUp', label: m.moveUp, shortcut: 'Alt+Shift+Up', onRun: () => void reorder(page, -1) },
      { kind: 'action', id: 'moveDown', label: m.moveDown, shortcut: 'Alt+Shift+Down', onRun: () => void reorder(page, 1) },
      { kind: 'action', id: 'moveTo', label: m.moveTo, onRun: () => openMoveTo(page.id) },
      { kind: 'action', id: 'copyLink', label: m.copyLink, onRun: () => void act(() => copyPageLink(page.id)) },
      { kind: 'action', id: 'export', label: t.exchange.exporting.menu, onRun: () => setExchange({ kind: 'export', pageId: page.id }) },
      { kind: 'separator' },
      {
        kind: 'action',
        id: 'trash',
        label: m.trash,
        shortcut: 'Delete',
        danger: true,
        onRun: () =>
          void act(async () => {
            await trashPage(page.id);
            setAnnounce(s.trashed(labelOf(page)));
          }),
      },
    ];
  };

  const openMenuFor = (page: PageSummary) => {
    const el = treeRef.current?.querySelector<HTMLElement>(`[data-page-id="${CSS.escape(page.id)}"]`);
    if (el) setMenu({ page, anchor: el });
  };

  const onRowKeyDown = (e: KeyboardEvent<HTMLDivElement>, index: number) => {
    if (e.target !== e.currentTarget) return;
    const row = rows[index];
    if (row === undefined) return;
    const { page, level } = row;
    const isOpen = expanded.has(page.id);
    if (e.altKey && e.shiftKey) {
      if (e.key === 'ArrowUp') void reorder(page, -1);
      else if (e.key === 'ArrowDown') void reorder(page, 1);
      else if (e.key === 'ArrowRight') void nest(page, 'in');
      else if (e.key === 'ArrowLeft') void nest(page, 'out');
      else return;
      e.preventDefault();
      return;
    }
    switch (e.key) {
      case 'ArrowDown': {
        const next = rows[index + 1];
        if (next) focusRow(next.page.id);
        break;
      }
      case 'ArrowUp': {
        const prev = rows[index - 1];
        if (prev) focusRow(prev.page.id);
        break;
      }
      case 'Home': {
        const first = rows[0];
        if (first) focusRow(first.page.id);
        break;
      }
      case 'End': {
        const last = rows[rows.length - 1];
        if (last) focusRow(last.page.id);
        break;
      }
      case 'ArrowRight':
        if (!page.hasChildren) break;
        if (!isOpen) expand(page.id);
        else {
          const next = rows[index + 1];
          if (next && next.level === level + 1) focusRow(next.page.id);
        }
        break;
      case 'ArrowLeft':
        if (page.hasChildren && isOpen) collapse(page.id);
        else if (page.parentId !== null) focusRow(page.parentId);
        break;
      case 'Enter':
      case ' ':
        void openPage(page.id);
        break;
      case 'F2':
        setRenaming(page.id);
        break;
      case 'Delete':
        void act(async () => {
          await trashPage(page.id);
          setAnnounce(s.trashed(labelOf(page)));
        });
        break;
      case 'ContextMenu':
        openMenuFor(page);
        break;
      case 'F10':
        if (!e.shiftKey) return;
        openMenuFor(page);
        break;
      default:
        return;
    }
    e.preventDefault();
  };

  const finishRename = (page: PageSummary, value: string | null) => {
    setRenaming(null);
    focusRow(page.id);
    if (value === null || value === page.title) return;
    rememberTitle(page.id, value);
    void act(() => call('page.update', { pageId: page.id, title: value }));
  };

  // ----- drag and drop -----
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }));

  const onDragStart = (e: DragStartEvent) => {
    pointer.current = null;
    setDragId(String(e.active.id));
    setMenu(null);
  };

  // Where the pointer really is during a drag. dnd-kit's own answer (`over`) comes a moment later than
  // the pointer: a quick drop was judged by the row before the last one, and did nothing or the wrong
  // thing without a word.
  const pointer = useRef<{ x: number; y: number } | null>(null);
  useEffect(() => {
    if (dragId === null) return undefined;
    const follow = (e: PointerEvent): void => {
      pointer.current = { x: e.clientX, y: e.clientY };
    };
    window.addEventListener('pointermove', follow, true);
    window.addEventListener('pointerup', follow, true);
    return () => {
      window.removeEventListener('pointermove', follow, true);
      window.removeEventListener('pointerup', follow, true);
    };
  }, [dragId]);

  /** Where a drop would land: the row under the pointer now. */
  const dropFor = (e: DragMoveEvent | DragOverEvent | DragEndEvent): { id: string; zone: Zone; refused: boolean } | null => {
    const start = e.activatorEvent as PointerEvent;
    if (typeof start.clientY !== 'number') return null;
    const { x, y } = pointer.current ?? { x: start.clientX + e.delta.x, y: start.clientY + e.delta.y };
    const row = document
      .elementsFromPoint(x, y)
      .map((el) => el.closest<HTMLElement>('[data-testid="tree-row"]'))
      .find((el) => el !== null && treeRef.current?.contains(el) === true);
    const id = row?.dataset.pageId;
    if (!row || id === undefined) return null;
    const { top, height } = row.getBoundingClientRect();
    const zone: Zone = y < top + height * 0.28 ? 'before' : y > top + height * 0.72 ? 'after' : 'inside';
    const intoDatabase = zone === 'inside' && byId.get(id)?.page.kind === 'database';
    return { id, zone, refused: intoDatabase || isInside(id, String(e.active.id)) };
  };

  const onDragMove = (e: DragMoveEvent | DragOverEvent) => {
    const at = dropFor(e);
    setDrop((prev) => (prev && at && prev.id === at.id && prev.zone === at.zone && prev.refused === at.refused ? prev : at));
  };

  const onDragEnd = (e: DragEndEvent) => {
    // from this event, not from the last move seen: a quick drop can come before that is drawn
    const target = dropFor(e);
    const moving = String(e.active.id);
    setDragId(null);
    setDrop(null);
    if (!target) return;
    if (target.refused) {
      if (target.id !== moving) setError(isInside(target.id, moving) ? s.insideItself : s.notInDatabase);
      return;
    }
    const over = byId.get(target.id)?.page;
    const page = byId.get(moving)?.page;
    if (!over || !page) return;
    void act(async () => {
      if (target.zone === 'inside') {
        await movePageTo(moving, over.id);
        expand(over.id);
        setAnnounce(s.moved(labelOf(page), labelOf(over)));
      } else {
        await movePageTo(moving, over.parentId, target.zone === 'before' ? { before: over.id } : { after: over.id });
        setAnnounce(s.movedOrder(labelOf(page)));
      }
    });
  };

  const dragTitle = (id: string | number) => {
    const p = byId.get(String(id))?.page;
    return p ? labelOf(p) : '';
  };

  // ----- resize -----
  const onResizeDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const startX = e.clientX;
    const startW = sidebarWidth;
    const el = e.currentTarget;
    el.setPointerCapture(e.pointerId);
    const move = (ev: PointerEvent) => setSidebarWidth(startW + ev.clientX - startX);
    const up = () => {
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', up);
    };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
  };
  const onResizeKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'ArrowLeft') setSidebarWidth(sidebarWidth - 16);
    else if (e.key === 'ArrowRight') setSidebarWidth(sidebarWidth + 16);
    else if (e.key === 'Home') setSidebarWidth(SIDEBAR_MIN);
    else if (e.key === 'End') setSidebarWidth(SIDEBAR_MAX);
    else return;
    e.preventDefault();
  };

  if (sidebarCollapsed) return null;

  const entryClass =
    'flex h-(--tk-sidebar-row-height) w-full items-center gap-2 rounded-md px-2 text-left text-sm text-muted hover:bg-surface-hover';

  return (
    <nav
      aria-label={s.landmark}
      data-testid="sidebar"
      className="relative flex h-full shrink-0 flex-col border-r border-border bg-surface p-2"
      // at a high zoom the page keeps at least half of the window
      style={{ width: sidebarWidth, maxWidth: '50vw' }}
    >
      <ul className="shrink-0">
        <li>
          <button type="button" data-testid="open-search" className={entryClass} onClick={() => setSearchOpen(true)}>
            <Search size={16} strokeWidth={1.75} aria-hidden="true" />
            <span className="flex-1">{s.search}</span>
            <span className="text-xs text-faint">{s.searchShortcut}</span>
          </button>
        </li>
        <li>
          <button
            type="button"
            data-testid="open-home"
            aria-current={home ? 'page' : undefined}
            className={`${entryClass} ${home ? 'bg-surface-active text-fg' : ''}`}
            onClick={() => void openHome()}
          >
            <House size={16} strokeWidth={1.75} aria-hidden="true" />
            <span className="flex-1">{s.home}</span>
          </button>
        </li>
        <li>
          <button type="button" data-testid="new-page" className={entryClass} onClick={() => void createPage(null)}>
            <Plus size={16} strokeWidth={1.75} aria-hidden="true" />
            <span className="flex-1">{s.newPage}</span>
          </button>
        </li>
        <li>
          <button
            type="button"
            data-testid="hide-sidebar"
            aria-expanded={true}
            title={`${s.hide} (${s.hideShortcut})`}
            className={entryClass}
            onClick={() => setSidebarCollapsed(true)}
          >
            <ChevronsLeft size={16} strokeWidth={1.75} aria-hidden="true" />
            <span className="flex-1">{s.hide}</span>
            <span className="text-xs text-faint">{s.hideShortcut}</span>
          </button>
        </li>
      </ul>

      <div className="min-h-0 flex-1 overflow-y-auto">
        {favourites.length > 0 ? (
          <section aria-label={s.favouritesLabel} data-testid="favourites">
            <div className="px-2 pt-4 pb-1 text-xs text-faint">{s.favouritesHeading}</div>
            <ul>
              {favourites.map((p) => (
                <li key={p.id}>
                  <button
                    type="button"
                    data-testid="fav-row"
                    data-page-id={p.id}
                    aria-current={p.id === pageId ? 'page' : undefined}
                    className={`${entryClass} ${p.id === pageId ? 'bg-surface-active font-semibold text-fg' : ''}`}
                    onClick={(e) => void (mainKey(e) ? openInNewTab(p.id) : openPage(p.id))}
                    onAuxClick={(e) => {
                      if (e.button === 1) void openInNewTab(p.id);
                    }}
                  >
                    <span aria-hidden="true" className="inline-flex w-5 shrink-0 justify-center">
                      {p.iconEmoji ?? (p.kind === 'database' ? <Table size={16} strokeWidth={1.75} /> : <FileText size={16} strokeWidth={1.75} />)}
                    </span>
                    <span className="min-w-0 flex-1 truncate">{labelOf(p)}</span>
                  </button>
                </li>
              ))}
            </ul>
          </section>
        ) : null}

        <div className="px-2 pt-4 pb-1 text-xs text-faint">{s.pagesHeading}</div>

        {roots !== null && roots.length === 0 ? (
          <div className="px-2 py-1 text-sm">
            <p className="text-muted">{s.emptyTitle}</p>
            <p className="text-faint">{s.emptyHint}</p>
          </div>
        ) : (
          <DndContext
            sensors={sensors}
            collisionDetection={pointerWithin}
            measuring={{ droppable: { strategy: MeasuringStrategy.Always } }}
            onDragStart={onDragStart}
            onDragMove={onDragMove}
            onDragOver={onDragMove}
            onDragEnd={onDragEnd}
            onDragCancel={() => {
              setDragId(null);
              setDrop(null);
            }}
            accessibility={{
              screenReaderInstructions: { draggable: s.dnd.instructions },
              announcements: {
                onDragStart: ({ active }) => s.dnd.start(dragTitle(active.id)),
                onDragOver: ({ over }) => (over ? s.dnd.over(dragTitle(over.id)) : undefined),
                onDragMove: () => undefined,
                onDragEnd: ({ active }) => s.dnd.end(dragTitle(active.id)),
                onDragCancel: ({ active }) => s.dnd.cancel(dragTitle(active.id)),
              },
            }}
          >
            <div ref={treeRef} role="tree" aria-label={s.treeLabel}>
              {items.map((item) => {
                if (item.kind === 'empty') {
                  return (
                    <div
                      key={`empty:${item.parentId}`}
                      role="presentation"
                      className="flex h-(--tk-sidebar-row-height) items-center text-sm text-faint"
                      style={{ paddingInlineStart: `calc(var(--tk-tree-indent) * ${item.level} + var(--tk-hit-target-min) + var(--tk-space-unit))` }}
                    >
                      {s.noPagesInside}
                    </div>
                  );
                }
                const index = rows.indexOf(item.row);
                return (
                  <TreeRow
                    key={item.row.page.id}
                    row={item.row}
                    active={item.row.page.id === pageId}
                    isOpen={expanded.has(item.row.page.id)}
                    tabStop={item.row.page.id === tabStopId}
                    renaming={renaming === item.row.page.id}
                    dragging={dragId === item.row.page.id}
                    drop={drop !== null && drop.id === item.row.page.id && dragId !== null ? drop : null}
                    onFocus={() => setFocusedId(item.row.page.id)}
                    onKeyDown={(e) => onRowKeyDown(e, index)}
                    onToggle={() => (expanded.has(item.row.page.id) ? collapse(item.row.page.id) : expand(item.row.page.id))}
                    onAdd={() => void addInside(item.row.page)}
                    onMenu={(anchor) => setMenu({ page: item.row.page, anchor })}
                    onRenameDone={(v) => finishRename(item.row.page, v)}
                  />
                );
              })}
            </div>
          </DndContext>
        )}
      </div>

      <div className="shrink-0 border-t border-border pt-1">
        <UpdateNotice />
        <button
          type="button"
          data-testid="open-trash"
          aria-expanded={trashOpen}
          aria-haspopup="dialog"
          className={`${entryClass} ${trashOpen ? 'bg-surface-active text-fg' : ''}`}
          onClick={() => setTrashOpen(!trashOpen)}
        >
          <Trash2 size={16} strokeWidth={1.75} aria-hidden="true" />
          <span className="flex-1">{t.shell.trash.entry}</span>
        </button>
        <button type="button" data-testid="open-settings" aria-haspopup="dialog" className={entryClass} onClick={() => setSettingsOpen(true)}>
          <SettingsIcon size={16} strokeWidth={1.75} aria-hidden="true" />
          <span className="flex-1">{t.desktop.settings.entry}</span>
        </button>
      </div>

      {error !== null ? (
        <p role="alert" className="shrink-0 px-2 pt-2 text-sm text-danger">
          {error}
        </p>
      ) : null}
      <div role="status" aria-live="polite" className="sr-only" data-testid="sidebar-announce">
        {announce}
      </div>

      <div
        role="separator"
        aria-orientation="vertical"
        aria-label={s.resize}
        aria-valuenow={sidebarWidth}
        aria-valuemin={SIDEBAR_MIN}
        aria-valuemax={SIDEBAR_MAX}
        tabIndex={0}
        data-testid="sidebar-resize"
        onPointerDown={onResizeDown}
        onKeyDown={onResizeKey}
        className="group absolute inset-y-0 -right-1.5 z-(--tk-z-sticky) w-3 cursor-col-resize"
      >
        <span aria-hidden="true" className="absolute inset-y-0 left-1.5 w-0.5 group-hover:bg-accent group-active:bg-accent" />
      </div>

      {menu !== null ? (
        <Menu label={t.shell.rowMenu.label} testId="row-menu" items={menuItems(menu.page)} anchor={menu.anchor} onClose={() => setMenu(null)} />
      ) : null}
    </nav>
  );
}

interface TreeRowProps {
  row: Row;
  active: boolean;
  isOpen: boolean;
  tabStop: boolean;
  renaming: boolean;
  dragging: boolean;
  drop: { zone: Zone; refused: boolean } | null;
  onFocus: () => void;
  onKeyDown: (e: KeyboardEvent<HTMLDivElement>) => void;
  onToggle: () => void;
  onAdd: () => void;
  onMenu: (anchor: HTMLElement) => void;
  onRenameDone: (value: string | null) => void;
}

function TreeRow({ row, active, isOpen, tabStop, renaming, dragging, drop, onFocus, onKeyDown, onToggle, onAdd, onMenu, onRenameDone }: TreeRowProps) {
  const { page, level } = row;
  const s = t.shell.sidebar;
  const label = labelOf(page);
  // Only the pointer listeners and the node: dnd-kit's own attributes would replace the treeitem role.
  const drag = useDraggable({ id: page.id, disabled: renaming });
  const dropZone = useDroppable({ id: page.id });
  const setRef = (el: HTMLDivElement | null) => {
    drag.setNodeRef(el);
    dropZone.setNodeRef(el);
  };
  const doneRef = useRef(false);

  const dropClass =
    drop === null || drop.refused
      ? ''
      : drop.zone === 'inside'
        ? 'bg-selected outline-2 outline-accent'
        : '';
  return (
    <div
      ref={setRef}
      {...drag.listeners}
      role="treeitem"
      data-testid="tree-row"
      data-page-id={page.id}
      data-drop={drop === null ? undefined : drop.refused ? 'refused' : drop.zone}
      aria-level={level}
      aria-expanded={page.hasChildren ? isOpen : undefined}
      aria-selected={active}
      aria-current={active ? 'page' : undefined}
      tabIndex={tabStop ? 0 : -1}
      onFocus={(e) => {
        if (e.target === e.currentTarget) onFocus();
      }}
      onClick={(e) => {
        if (renaming) return;
        // Ctrl+click opens the page in a new tab, behind the current one
        if (mainKey(e)) void openInNewTab(page.id);
        else void openPage(page.id);
      }}
      onContextMenu={(e) => {
        if (renaming) return; // the box has Windows' own menu (paste)
        e.preventDefault();
        onMenu(e.currentTarget);
      }}
      onAuxClick={(e) => {
        if (e.button === 1 && !renaming) {
          e.preventDefault();
          void openInNewTab(page.id);
        }
      }}
      onKeyDown={renaming ? undefined : onKeyDown}
      style={{ paddingInlineStart: `calc(var(--tk-tree-indent) * ${level - 1} + var(--tk-space-unit))` }}
      className={`group relative flex h-(--tk-sidebar-row-height) cursor-pointer items-center gap-1 rounded-md pe-1 text-sm hover:bg-surface-hover ${
        active ? 'bg-surface-active font-semibold text-fg' : 'text-muted'
      } ${dragging ? 'opacity-50' : ''} ${drop?.refused ? 'cursor-not-allowed' : ''} ${dropClass}`}
    >
      {active ? <span aria-hidden="true" className="absolute inset-y-1 left-0 w-0.5 rounded-pill bg-accent" /> : null}
      {drop !== null && !drop.refused && drop.zone !== 'inside' ? (
        <span
          aria-hidden="true"
          className={`absolute right-0 h-0.5 bg-accent ${drop.zone === 'before' ? 'top-0' : 'bottom-0'}`}
          style={{ left: `calc(var(--tk-tree-indent) * ${level - 1})` }}
        />
      ) : null}
      {page.hasChildren ? (
        <button
          type="button"
          data-testid="tree-toggle"
          tabIndex={-1}
          aria-label={isOpen ? s.collapse(label) : s.expand(label)}
          className="flex h-(--tk-hit-target-min) w-(--tk-hit-target-min) shrink-0 items-center justify-center rounded-sm hover:bg-surface-active"
          onClick={(e) => {
            e.stopPropagation();
            onToggle();
          }}
        >
          <ChevronRight size={16} strokeWidth={1.75} aria-hidden="true" className={`transition-transform ${isOpen ? 'rotate-90' : ''}`} />
        </button>
      ) : (
        <span aria-hidden="true" className="h-(--tk-hit-target-min) w-(--tk-hit-target-min) shrink-0" />
      )}
      <span aria-hidden="true" className="inline-flex w-5 shrink-0 justify-center">
        {page.iconEmoji ?? (page.kind === 'database' ? <Table size={16} strokeWidth={1.75} data-testid="db-icon" /> : <FileText size={16} strokeWidth={1.75} />)}
      </span>
      {renaming ? (
        <input
          data-testid="tree-rename"
          aria-label={s.renameLabel}
          defaultValue={page.title}
          autoFocus
          onFocus={(e) => {
            doneRef.current = false;
            e.currentTarget.select();
          }}
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => e.stopPropagation()}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === 'Enter') {
              doneRef.current = true;
              onRenameDone(e.currentTarget.value.replace(/[\r\n]+/g, ' '));
            } else if (e.key === 'Escape') {
              doneRef.current = true;
              onRenameDone(null);
            }
          }}
          onBlur={(e) => {
            if (!doneRef.current) onRenameDone(e.currentTarget.value);
          }}
          className="h-(--tk-control-sm) min-w-0 flex-1 rounded-sm border border-border-input bg-bg px-1 text-sm text-fg"
        />
      ) : (
        <span className={`min-w-0 flex-1 truncate ${page.title === '' ? 'text-faint' : ''}`} title={label}>
          {label}
        </span>
      )}
      <button
        type="button"
        data-testid="tree-row-menu"
        tabIndex={-1}
        aria-hidden="true"
        aria-label={s.rowMenu(label)}
        className="flex h-(--tk-hit-target-min) w-(--tk-hit-target-min) shrink-0 items-center justify-center rounded-sm opacity-0 group-focus-within:opacity-100 group-hover:opacity-100 hover:bg-surface-active"
        onPointerDown={(e) => e.stopPropagation()}
        onClick={(e) => {
          e.stopPropagation();
          onMenu(e.currentTarget.closest<HTMLElement>('[role="treeitem"]') ?? e.currentTarget);
        }}
      >
        <MoreHorizontal size={16} strokeWidth={1.75} aria-hidden="true" />
      </button>
      <button
        type="button"
        data-testid="tree-add-child"
        tabIndex={-1}
        aria-label={page.kind === 'database' ? s.addRow(label) : s.addChild(label)}
        className="flex h-(--tk-hit-target-min) w-(--tk-hit-target-min) shrink-0 items-center justify-center rounded-sm opacity-0 group-focus-within:opacity-100 group-hover:opacity-100 hover:bg-surface-active focus-visible:opacity-100"
        onPointerDown={(e) => e.stopPropagation()}
        onClick={(e) => {
          e.stopPropagation();
          onAdd();
        }}
      >
        <Plus size={16} strokeWidth={1.75} aria-hidden="true" />
      </button>
    </div>
  );
}
