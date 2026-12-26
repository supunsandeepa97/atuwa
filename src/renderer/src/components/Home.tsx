// Home (S03): recently opened pages as cards, the favourites, and every page as a list.
import { useEffect, useState } from 'react';
import type { KeyboardEvent } from 'react';
import { FileText, Plus } from 'lucide-react';
import type { PageSummary } from '../../../data/types.ts';
import { call } from '../lib/bridge.ts';
import { allPages, createInside } from '../lib/pageActions.ts';
import type { PageWithPath } from '../lib/pageActions.ts';
import { t } from '../strings/index.ts';
import { attempt, openPage, UNTITLED, useAppState } from '../state/app.ts';

const name = (p: PageSummary): string => (p.title === '' ? UNTITLED : p.title);

/** Left and Right move between the cards of one section. */
function cardKeys(e: KeyboardEvent<HTMLElement>): void {
  if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
  const list = e.currentTarget.parentElement?.parentElement;
  const cards = list ? [...list.querySelectorAll<HTMLElement>('[data-card]')] : [];
  const i = cards.indexOf(e.currentTarget);
  cards[e.key === 'ArrowLeft' ? i - 1 : i + 1]?.focus();
  e.preventDefault();
}

function Cards({ pages, testId }: { pages: PageSummary[]; testId: string }) {
  return (
    <ul className="flex gap-3 overflow-x-auto pb-2" data-testid={testId}>
      {pages.map((p) => (
        <li key={p.id}>
          <button
            type="button"
            data-card
            data-page-id={p.id}
            onKeyDown={cardKeys}
            onClick={() => void openPage(p.id)}
            className="flex h-26 w-36 flex-col justify-between rounded-lg border border-border bg-surface p-3 text-left hover:bg-surface-hover active:bg-surface-active"
          >
            <span aria-hidden="true" className="text-xl">
              {p.iconEmoji ?? <FileText size={20} strokeWidth={1.75} />}
            </span>
            <span className="line-clamp-2 text-sm text-fg">{name(p)}</span>
          </button>
        </li>
      ))}
    </ul>
  );
}

export function Home() {
  const h = t.shell.home;
  const { treeVersion } = useAppState();
  const [recent, setRecent] = useState<PageSummary[] | null>(null);
  const [favs, setFavs] = useState<PageSummary[]>([]);
  const [all, setAll] = useState<PageWithPath[]>([]);

  useEffect(() => {
    let alive = true;
    void Promise.all([call('page.recent', { limit: 12 }), call('page.favourites'), allPages()])
      .then(([r, f, a]) => {
        if (!alive) return;
        setRecent(r);
        setFavs(f);
        setAll(a);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [treeVersion]);

  return (
    <div className="mx-auto w-full max-w-(--tk-content-width) px-(--tk-content-padding-x-min) pt-16 pb-24" data-testid="home">
      <h1 className="mb-8 text-2xl text-fg">{h.greeting}</h1>

      <section aria-label={h.recent} className="mb-8">
        <h2 className="mb-2 text-sm font-medium text-muted">{h.recent}</h2>
        {recent !== null && recent.length === 0 ? (
          <div className="flex items-center gap-3 text-sm text-faint">
            <span>{h.recentEmpty}</span>
            <button
              type="button"
              className="flex h-(--tk-control-sm) items-center gap-1 rounded-md bg-accent px-2 text-sm text-on-accent hover:bg-accent-hover"
              onClick={() => void attempt(() => createInside(null))}
            >
              <Plus size={14} strokeWidth={1.75} aria-hidden="true" />
              {h.newPage}
            </button>
          </div>
        ) : (
          <Cards pages={recent ?? []} testId="home-recent" />
        )}
      </section>

      <section aria-label={h.favourites} className="mb-8">
        <h2 className="mb-2 text-sm font-medium text-muted">{h.favourites}</h2>
        {favs.length === 0 ? <p className="text-sm text-faint">{h.favouritesEmpty}</p> : <Cards pages={favs} testId="home-favourites" />}
      </section>

      <section aria-label={h.all}>
        <h2 className="mb-2 text-sm font-medium text-muted">{h.all}</h2>
        {all.length === 0 ? (
          <p className="text-sm text-faint">{h.allEmpty}</p>
        ) : (
          <ul data-testid="home-all">
            {all.map((p) => (
              <li key={p.id}>
                <button
                  type="button"
                  data-page-id={p.id}
                  onClick={() => void openPage(p.id)}
                  className="flex h-(--tk-sidebar-row-height) w-full items-center gap-2 rounded-md px-2 text-left text-sm text-fg hover:bg-surface-hover"
                  style={{ paddingInlineStart: `calc(var(--tk-tree-indent) * ${p.level - 1} + var(--tk-space-unit) * 2)` }}
                >
                  <span aria-hidden="true" className="inline-flex w-5 shrink-0 justify-center">
                    {p.iconEmoji ?? <FileText size={16} strokeWidth={1.75} />}
                  </span>
                  <span className="min-w-0 flex-1 truncate">{name(p)}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
