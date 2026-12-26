// The trash panel (S11): opens from the sidebar's Trash entry. A search box, then the trashed
// pages (each with where it was and when it was deleted, Restore and Delete for good), a note on
// the 30-day purge, and Empty trash (a user ask). Refreshes on trash.changed and tree.changed.
import { useCallback, useEffect, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';
import { FileText, RotateCcw, Search, Trash2 } from 'lucide-react';
import type { PageSummary } from '../../../data/types.ts';
import { call, onEvent } from '../lib/bridge.ts';
import { deleteForever, emptyTrash, restoreFromTrash } from '../lib/pageActions.ts';
import { t } from '../strings/index.ts';
import { openPage, setTrashOpen, UNTITLED, useAppState, usePageLabel } from '../state/app.ts';
import { ConfirmDialog } from './ConfirmDialog.tsx';

type Trashed = PageSummary & { trashedAt: string };
type Confirm = { kind: 'one'; page: Trashed } | { kind: 'all'; count: number };

export function TrashPanel() {
  const { trashOpen } = useAppState();
  return trashOpen ? <Panel /> : null;
}

function WasInside({ parentId }: { parentId: string }) {
  const label = usePageLabel(parentId);
  if (!label || !label.exists) return null;
  return <span data-testid="trash-row-parent">{t.shell.trash.wasInside(label.title === '' ? UNTITLED : label.title)}</span>;
}

function Panel() {
  const tr = t.shell.trash;
  const { sidebarWidth, sidebarCollapsed, treeVersion } = useAppState();
  const [text, setText] = useState('');
  const [items, setItems] = useState<Trashed[] | null>(null);
  const [total, setTotal] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [announce, setAnnounce] = useState('');
  const [confirm, setConfirm] = useState<Confirm | null>(null);
  const [version, setVersion] = useState(0);
  const panelRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const confirmOpen = useRef(false);
  confirmOpen.current = confirm !== null;

  const load = useCallback(async (): Promise<void> => {
    try {
      const [found, all] = await Promise.all([call('trash.list', { text }), call('trash.list', {})]);
      setItems(found);
      setTotal(all.length);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : tr.footer);
    }
  }, [text, tr.footer]);

  useEffect(() => {
    void load();
  }, [load, treeVersion, version]);
  useEffect(() => onEvent('trash.changed', () => setVersion((v) => v + 1)), []);

  // focus moves into the panel; a click outside closes it (not while the confirm window is up)
  useEffect(() => {
    const before = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    inputRef.current?.focus();
    const onDown = (e: MouseEvent): void => {
      if (confirmOpen.current) return;
      const target = e.target as Node;
      if (panelRef.current?.contains(target)) return;
      if (target instanceof Element && target.closest('[data-testid="open-trash"]')) return;
      setTrashOpen(false);
    };
    // Escape closes the panel wherever the focus went (a restored row takes it along when it goes)
    const onKey = (e: globalThis.KeyboardEvent): void => {
      if (e.key !== 'Escape' || confirmOpen.current || panelRef.current?.contains(document.activeElement)) return;
      e.preventDefault();
      e.stopPropagation();
      setTrashOpen(false);
    };
    window.addEventListener('mousedown', onDown, true);
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('mousedown', onDown, true);
      window.removeEventListener('keydown', onKey, true);
      if (before?.isConnected) before.focus();
    };
  }, []);

  const rows = (): HTMLElement[] => [...(panelRef.current?.querySelectorAll<HTMLElement>('[data-testid="trash-row"]') ?? [])];

  const restore = async (p: Trashed): Promise<void> => {
    try {
      const top = await restoreFromTrash(p.id);
      const name = p.title === '' ? UNTITLED : p.title;
      setAnnounce(top ? tr.restoredTop(name) : tr.restored(name));
      setVersion((v) => v + 1);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const runConfirm = async (): Promise<void> => {
    const c = confirm;
    setConfirm(null);
    if (c === null) return;
    try {
      if (c.kind === 'one') {
        await deleteForever(c.page.id);
        setAnnounce(tr.deletedForever(c.page.title === '' ? UNTITLED : c.page.title));
      } else {
        await emptyTrash();
      }
      setVersion((v) => v + 1);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const onPanelKey = (e: KeyboardEvent<HTMLDivElement>): void => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      if (e.target === inputRef.current && text !== '') setText('');
      else setTrashOpen(false);
    }
  };

  const onInputKey = (e: KeyboardEvent<HTMLInputElement>): void => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      rows()[0]?.focus();
    }
  };

  const onRowKey = (e: KeyboardEvent<HTMLDivElement>, p: Trashed, i: number): void => {
    if (e.target !== e.currentTarget) return;
    const list = rows();
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      list[i + 1]?.focus();
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      (i === 0 ? inputRef.current : list[i - 1])?.focus();
    } else if (e.key === 'Enter') {
      e.preventDefault();
      void openPage(p.id);
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      e.currentTarget.querySelector<HTMLButtonElement>('button')?.focus();
    } else if (e.key === 'Delete') {
      e.preventDefault();
      setConfirm({ kind: 'one', page: p });
    }
  };

  const iconBtn = 'flex h-(--tk-control-sm) w-(--tk-control-sm) shrink-0 items-center justify-center rounded-md text-muted hover:bg-surface-hover';

  const left = sidebarCollapsed ? 'var(--tk-space-8)' : `(min(${sidebarWidth}px, 50vw) + var(--tk-space-8))`;

  return (
    <div
      ref={panelRef}
      role="dialog"
      aria-label={tr.dialogLabel}
      data-testid="trash-panel"
      onKeyDown={onPanelKey}
      // never wider than the room right of the sidebar: it ran off a small or scaled window
      style={{ left: `calc(${left})`, maxWidth: `calc(100vw - ${left} - var(--tk-space-8))` }}
      className="fixed bottom-4 z-(--tk-z-popover) flex max-h-(--tk-modal-max-height-pct) w-(--tk-modal-moveto-width) flex-col rounded-lg border border-border bg-surface-raised shadow-pop"
    >
      <div className="flex shrink-0 items-center gap-2 border-b border-border px-3 py-2">
        <Search size={16} strokeWidth={1.75} aria-hidden="true" className="shrink-0 text-faint" />
        <input
          ref={inputRef}
          type="text"
          data-testid="trash-search"
          aria-label={tr.search}
          placeholder={tr.search}
          autoComplete="off"
          spellCheck={false}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={onInputKey}
          className="h-(--tk-control-md) min-w-0 flex-1 bg-transparent text-sm text-fg placeholder:text-faint"
        />
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto p-1">
        {error !== null ? (
          <p role="alert" className="px-2 py-2 text-sm text-danger">
            {error}
          </p>
        ) : null}
        {items !== null && items.length === 0 ? (
          <p data-testid="trash-empty" className="px-4 py-4 text-sm text-muted">
            {total === 0 ? tr.empty : tr.noMatch}
          </p>
        ) : null}
        <div role="list" aria-label={tr.listLabel}>
          {(items ?? []).map((p, i) => {
            const name = p.title === '' ? UNTITLED : p.title;
            return (
              <div
                key={p.id}
                role="listitem"
                tabIndex={-1}
                data-testid="trash-row"
                data-page-id={p.id}
                onKeyDown={(e) => onRowKey(e, p, i)}
                onClick={(e) => {
                  if (!(e.target as Element).closest('button')) void openPage(p.id);
                }}
                className="group flex cursor-pointer items-center gap-2 rounded-md px-2 py-1 text-sm hover:bg-surface-hover focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent"
              >
                <span aria-hidden="true" className="inline-flex h-5 w-5 shrink-0 items-center justify-center">
                  {p.iconEmoji ?? <FileText size={16} strokeWidth={1.75} />}
                </span>
                <span className="min-w-0 flex-1">
                  <span className={`block truncate ${p.title === '' ? 'text-faint' : 'text-fg'}`} data-testid="trash-row-title">
                    {name}
                  </span>
                  <span className="flex gap-2 truncate text-xs text-faint">
                    {p.parentId !== null ? <WasInside parentId={p.parentId} /> : null}
                    <span data-testid="trash-row-date">{tr.deleted(new Date(p.trashedAt).toLocaleString())}</span>
                  </span>
                </span>
                <button type="button" data-testid="trash-restore" aria-label={tr.restore(name)} title={tr.restore(name)} className={iconBtn} onClick={() => void restore(p)}>
                  <RotateCcw size={16} strokeWidth={1.75} aria-hidden="true" />
                </button>
                <button
                  type="button"
                  data-testid="trash-delete"
                  aria-label={tr.deleteForever(name)}
                  title={tr.deleteForever(name)}
                  className={`${iconBtn} hover:text-danger`}
                  onClick={() => setConfirm({ kind: 'one', page: p })}
                >
                  <Trash2 size={16} strokeWidth={1.75} aria-hidden="true" />
                </button>
              </div>
            );
          })}
        </div>
      </div>

      <p role="status" aria-live="polite" data-testid="trash-announce" className="shrink-0 px-3 text-xs text-muted">
        {announce}
      </p>
      <div className="flex shrink-0 items-center gap-2 border-t border-border px-3 py-2">
        <span className="flex-1 text-xs text-faint">{tr.footer}</span>
        <button
          type="button"
          data-testid="trash-empty-all"
          disabled={total === 0}
          className="h-(--tk-control-sm) rounded-md border border-border-input px-2 text-xs text-fg hover:bg-surface-hover hover:text-danger disabled:text-disabled"
          onClick={() => setConfirm({ kind: 'all', count: total })}
        >
          {tr.emptyTrash}
        </button>
      </div>

      {confirm !== null ? (
        <ConfirmDialog
          title={confirm.kind === 'one' ? tr.confirmDeleteTitle(confirm.page.title === '' ? UNTITLED : confirm.page.title) : tr.confirmEmptyTitle(confirm.count)}
          body={confirm.kind === 'one' ? tr.confirmDeleteBody : tr.confirmEmptyBody}
          confirmLabel={confirm.kind === 'one' ? tr.confirmDelete : tr.confirmEmpty}
          onConfirm={() => void runConfirm()}
          onCancel={() => setConfirm(null)}
        />
      ) : null}
    </div>
  );
}
