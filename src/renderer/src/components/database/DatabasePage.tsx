// A full-page database (S16 as its own page): the top bar, the database's title, then its views.
// The title is the page title (page.update), saved as typed, like a page's.
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { MoreHorizontal, RotateCcw, Star, Trash2 } from 'lucide-react';
import type { Page } from '../../../../data/types.ts';
import { call, onEvent } from '../../lib/bridge.ts';
import { copyPageLink, duplicatePage, restoreFromTrash, toggleFavourite, trashPage } from '../../lib/pageActions.ts';
import { attempt, onBeforeLeavePage, openMoveTo, setExchange, rememberTitle } from '../../state/app.ts';
import { t } from '../../strings/index.ts';
import { Menu } from '../Menu.tsx';
import type { MenuItem } from '../Menu.tsx';
import { PageTopBar } from '../PageTopBar.tsx';
import { DatabaseView } from './DatabaseView.tsx';

const d = t.db;
const TITLE_SAVE_MS = 400;

export function DatabasePage({ initial }: { initial: Page }) {
  const [page, setPage] = useState<Page>(initial);
  const [title, setTitle] = useState(initial.title);
  const [menuAnchor, setMenuAnchor] = useState<HTMLElement | null>(null);
  const timer = useRef<number | undefined>(undefined);
  const pending = useRef<string | null>(null);
  const titleRef = useRef<HTMLTextAreaElement>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const live = page.trashedAt === null;
  // a long title wraps and the box grows with it
  useLayoutEffect(() => {
    const el = titleRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight}px`;
  }, [title]);

  const saving = useRef<Promise<boolean>>(Promise.resolve(true));
  const flush = (): Promise<boolean> => {
    window.clearTimeout(timer.current);
    // one after another: a save on its way counts too when the page is left
    saving.current = saving.current.then((ok) => (pending.current === null ? ok : saveTitle()));
    return saving.current;
  };
  const saveTitle = async (): Promise<boolean> => {
    const next = pending.current;
    if (next === null) return true;
    pending.current = null;
    try {
      const { page: saved } = await call('page.update', { pageId: page.id, title: next });
      setPage(saved);
      setFailure(null);
      return true;
    } catch (err) {
      // still in the box: kept as unsaved, so leaving the page or the next letter tries again
      pending.current ??= next;
      setFailure(err instanceof Error ? err.message : String(err));
      return false;
    }
  };
  const flushRef = useRef(flush);
  flushRef.current = flush;

  useEffect(() => onBeforeLeavePage(() => flushRef.current()), []);
  useEffect(() => () => void flushRef.current(), []);
  useEffect(
    () =>
      onEvent('tree.changed', (e) => {
        if (!e.pageIds.includes(page.id)) return;
        void call('page.get', { pageId: page.id }).then(({ page: p }) => {
          setPage(p);
          if (pending.current === null && document.activeElement !== titleRef.current) setTitle(p.title);
        }).catch(() => undefined); // deleted for good: the tabs say so
      }),
    [page.id],
  );
  useEffect(() => {
    // a new, untitled database: start typing its name
    if (initial.title === '' && live) titleRef.current?.focus();
  }, []);

  const onTitle = (value: string): void => {
    const clean = value.replace(/\n/g, ' ');
    setTitle(clean);
    rememberTitle(page.id, clean);
    pending.current = clean;
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => void flushRef.current(), TITLE_SAVE_MS);
  };

  const pm = t.shell.pageMenu;
  const items: MenuItem[] = [
    { kind: 'action', id: 'favourite', label: page.isFavourite ? pm.favouriteOff : pm.favouriteOn, onRun: () => void attempt(() => toggleFavourite(page.id, !page.isFavourite)) },
    { kind: 'action', id: 'copyLink', label: pm.copyLink, shortcut: pm.copyLinkShortcut, onRun: () => void attempt(() => copyPageLink(page.id)) },
    {
      kind: 'action',
      id: 'duplicate',
      label: pm.duplicate,
      onRun: () => void duplicatePage(page.id).catch((err: unknown) => setFailure(err instanceof Error ? err.message : String(err))),
    },
    { kind: 'action', id: 'moveTo', label: pm.moveTo, onRun: () => openMoveTo(page.id) },
    { kind: 'action', id: 'export', label: t.exchange.exporting.menu, onRun: () => setExchange({ kind: 'export', pageId: page.id }) },
    { kind: 'separator' },
    { kind: 'action', id: 'trash', label: pm.trash, danger: true, onRun: () => void attempt(() => trashPage(page.id)) },
  ];

  return (
    <div className="relative flex min-h-full flex-col" data-testid="page-view" data-page-id={page.id} data-kind="database">
      <PageTopBar pageId={page.id}>
        {live ? (
          <>
            <button
              type="button"
              data-testid="page-star"
              aria-pressed={page.isFavourite}
              aria-label={page.isFavourite ? t.shell.topBar.favouriteOff : t.shell.topBar.favouriteOn}
              className="flex h-7 w-7 items-center justify-center rounded-md text-muted hover:bg-surface-hover"
              onClick={() => void attempt(async () => {
                await toggleFavourite(page.id, !page.isFavourite);
                setPage((p) => ({ ...p, isFavourite: !page.isFavourite }));
              })}
            >
              <Star size={16} strokeWidth={1.75} aria-hidden="true" className={page.isFavourite ? 'fill-current text-warning' : ''} />
            </button>
            <button
              type="button"
              data-testid="page-menu-button"
              aria-haspopup="menu"
              aria-label={t.shell.topBar.pageMenu}
              className="flex h-7 w-7 items-center justify-center rounded-md text-muted hover:bg-surface-hover"
              onClick={(e) => setMenuAnchor(e.currentTarget)}
            >
              <MoreHorizontal size={16} strokeWidth={1.75} aria-hidden="true" />
            </button>
          </>
        ) : null}
      </PageTopBar>
      {menuAnchor !== null ? <Menu label={pm.label} testId="page-menu" anchor={menuAnchor} onClose={() => setMenuAnchor(null)} items={items} /> : null}
      {!live ? (
        <div role="status" data-testid="trash-banner" className="flex min-h-(--tk-control-lg) w-full items-center gap-2 bg-danger-soft px-4 py-1 text-sm text-fg">
          <Trash2 size={16} strokeWidth={1.75} aria-hidden="true" className="text-danger" />
          <span className="flex-1">{d.inTrash}</span>
          <button
            type="button"
            data-testid="banner-restore"
            className="flex h-(--tk-control-sm) items-center gap-1 rounded-md border border-border-input bg-bg px-2 text-sm hover:bg-surface-hover"
            onClick={() => void attempt(async () => {
              await restoreFromTrash(page.trashedRootId ?? page.id);
              setPage((await call('page.get', { pageId: page.id })).page);
            })}
          >
            <RotateCcw size={14} strokeWidth={1.75} aria-hidden="true" />
            {t.shell.banner.restore}
          </button>
        </div>
      ) : null}
      <div className="w-full flex-1 px-(--tk-content-padding-x-min) pb-24">
        <h1 className="mb-3 mt-10 flex items-center gap-2">
          {page.iconEmoji ? (
            <span aria-hidden="true" style={{ fontSize: 'var(--tk-page-icon-size)' }} className="leading-none">
              {page.iconEmoji}
            </span>
          ) : null}
          <textarea
            ref={titleRef}
            data-testid="page-title"
            aria-label={t.editor.frame.titleLabel}
            rows={1}
            value={title}
            readOnly={!live}
            placeholder={d.titlePlaceholder}
            spellCheck={false}
            onChange={(e) => onTitle(e.target.value)}
            onBlur={() => void flush()}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                void flush();
                // Enter leaves the title for the table's first cell (keys typed next land there)
                const cell = document.querySelector<HTMLElement>('[data-testid="database-view"] [role="gridcell"]');
                (cell ?? document.querySelector<HTMLElement>('[data-testid="new-row-button"]'))?.focus();
              }
            }}
            className="block w-full resize-none overflow-hidden bg-transparent text-display text-fg placeholder:text-faint focus-visible:outline-none"
          />
        </h1>
        {failure !== null ? (
          <p role="alert" className="pb-2 text-sm text-danger" data-testid="db-title-failure">
            {failure}
          </p>
        ) : null}
        <DatabaseView databaseId={page.id} mode="page" readOnly={!live} />
      </div>
    </div>
  );
}
