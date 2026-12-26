// The page top bar: show-sidebar button, back and forward, the breadcrumb, then whatever the page
// puts on the right (favourite star, save status, page menu button).
import { useEffect, useRef, useState } from 'react';
import type { KeyboardEvent, ReactNode } from 'react';
import { ArrowLeft, ArrowRight, ChevronsRight } from 'lucide-react';
import type { PageSummary } from '../../../data/types.ts';
import { call } from '../lib/bridge.ts';
import { t } from '../strings/index.ts';
import { isMac } from '../lib/platform.ts';
import { goBack, goForward, openPage, setSidebarCollapsed, UNTITLED, useAppState } from '../state/app.ts';
import { Menu } from './Menu.tsx';

const iconBtn =
  'flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-muted hover:bg-surface-hover disabled:text-disabled disabled:hover:bg-transparent';

/** Roving focus inside the bar: it is one tab stop, Left and Right move. */
function onBarKeys(e: KeyboardEvent<HTMLDivElement>): void {
  if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
  if ((e.target as HTMLElement).closest('input, textarea')) return;
  const all = [...e.currentTarget.querySelectorAll<HTMLElement>('button:not([disabled])')];
  const i = all.indexOf(document.activeElement as HTMLElement);
  if (i < 0) return;
  all[(i + (e.key === 'ArrowRight' ? 1 : -1) + all.length) % all.length]?.focus();
  e.preventDefault();
}

export function PageTopBar({ pageId, children }: { pageId: string | null; children?: ReactNode }) {
  const { back, forward, sidebarCollapsed, treeVersion } = useAppState();
  const tb = t.shell.topBar;
  const [path, setPath] = useState<PageSummary[]>([]);
  const [hiddenMenu, setHiddenMenu] = useState<HTMLElement | null>(null);
  const moreRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (pageId === null) {
      setPath([]);
      return;
    }
    let alive = true;
    call('page.path', { pageId })
      .then((p) => alive && setPath(p))
      .catch(() => alive && setPath([]));
    return () => {
      alive = false;
    };
  }, [pageId, treeVersion]);

  const name = (p: PageSummary): string => (p.title === '' ? UNTITLED : p.title);
  // 1 to 3 levels in full; 4 or more fold the middle into a "…" button.
  const folded = path.length >= 4;
  const shown = folded ? [path[0]!, null, ...path.slice(-2)] : path;
  const hidden = folded ? path.slice(1, -2) : [];

  return (
    <div
      role="toolbar"
      aria-label={tb.label}
      data-testid="top-bar"
      onKeyDown={onBarKeys}
      className="sticky top-0 z-(--tk-z-sticky) flex h-(--tk-topbar-height) shrink-0 items-center gap-1 bg-bg px-3"
    >
      {sidebarCollapsed ? (
        <button type="button" data-testid="show-sidebar" aria-expanded={false} aria-label={t.shell.sidebar.show} title={`${t.shell.sidebar.show} (${t.shell.sidebar.hideShortcut})`} className={iconBtn} onClick={() => setSidebarCollapsed(false)}>
          <ChevronsRight size={16} strokeWidth={1.75} aria-hidden="true" />
        </button>
      ) : null}
      <button type="button" data-testid="nav-back" aria-label={tb.back} aria-keyshortcuts={isMac ? 'Meta+[' : 'Alt+ArrowLeft'} title={`${tb.back} (${tb.backShortcut})`} disabled={back.length === 0} className={iconBtn} onClick={() => void goBack()}>
        <ArrowLeft size={16} strokeWidth={1.75} aria-hidden="true" />
      </button>
      <button type="button" data-testid="nav-forward" aria-label={tb.forward} aria-keyshortcuts={isMac ? 'Meta+]' : 'Alt+ArrowRight'} title={`${tb.forward} (${tb.forwardShortcut})`} disabled={forward.length === 0} className={iconBtn} onClick={() => void goForward()}>
        <ArrowRight size={16} strokeWidth={1.75} aria-hidden="true" />
      </button>

      <nav aria-label={tb.breadcrumb} className="min-w-0 flex-1" data-testid="breadcrumb">
        <ol className="flex min-w-0 items-center gap-1 text-sm text-muted">
          {shown.map((p, i) => {
            const last = i === shown.length - 1;
            return (
              <li key={p === null ? '#more' : p.id} className="flex min-w-0 items-center gap-1">
                {i > 0 ? (
                  <span aria-hidden="true" className="text-faint">
                    /
                  </span>
                ) : null}
                {p === null ? (
                  <button ref={moreRef} type="button" aria-label={tb.hiddenParents} className="rounded-md px-1 hover:bg-surface-hover" onClick={(e) => setHiddenMenu(e.currentTarget)}>
                    …
                  </button>
                ) : (
                  <button
                    type="button"
                    data-page-id={p.id}
                    aria-current={last ? 'page' : undefined}
                    className={`flex max-w-40 min-w-0 items-center gap-1 truncate rounded-md px-1 hover:bg-surface-hover ${last ? 'text-fg' : ''}`}
                    onClick={() => void openPage(p.id)}
                  >
                    {p.iconEmoji ? <span aria-hidden="true">{p.iconEmoji}</span> : null}
                    <span className="truncate">{name(p)}</span>
                  </button>
                )}
              </li>
            );
          })}
        </ol>
      </nav>
      {children}
      {hiddenMenu !== null ? (
        <Menu
          label={tb.hiddenParents}
          anchor={hiddenMenu}
          onClose={() => setHiddenMenu(null)}
          items={hidden.map((p) => ({ kind: 'action' as const, id: p.id, label: name(p), onRun: () => void openPage(p.id) }))}
        />
      ) : null}
    </div>
  );
}
