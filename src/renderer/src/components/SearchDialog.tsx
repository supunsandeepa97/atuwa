// The search window: recent pages when the box is empty, matches in titles and text otherwise.
import { useEffect, useId, useRef, useState } from 'react';
import type { KeyboardEvent, ReactNode } from 'react';
import { Check, FileText, Search, X } from 'lucide-react';
import { call } from '../lib/bridge.ts';
import { t } from '../strings/index.ts';
import { getAppState, openPage, openPageAt, setSearchOpen, UNTITLED, useAppState, usePageLabel } from '../state/app.ts';
import { WindowDim } from '../lib/windowDim.tsx';

type Sort = 'best' | 'edited_desc' | 'created_desc';
type Edited = 'any' | 'today' | 'week' | 'month';

/** The start of a local day, N days back, as an ISO instant (the stored dates are UTC instants). */
function dayStart(daysBack: number): string {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() - daysBack);
  return d.toISOString();
}

function editedFrom(edited: Edited): string | undefined {
  if (edited === 'today') return dayStart(0);
  if (edited === 'week') return dayStart(6);
  if (edited === 'month') return dayStart(29);
  return undefined;
}

const chipBase = 'inline-flex h-6 items-center gap-1 rounded-full border px-2 text-xs';
const chipOff = `${chipBase} border-border-input text-muted hover:bg-surface-hover`;
const chipOn = `${chipBase} border-accent bg-selected text-fg`;

interface Hit {
  key: string;
  pageId: string;
  title: string;
  iconEmoji: string | null;
  /** Only for a match inside a block. */
  snippet: string | null;
  blockId: string | null;
}

type Mode = 'recent' | 'results';

function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : t.shell.search.fallbackError;
}

/** Draws the [bracketed] words of a snippet as marks, without the brackets. */
function Snippet({ text }: { text: string }): ReactNode {
  const parts = text.split(/\[([^\]]*)\]/);
  return parts.map((part, i) =>
    i % 2 === 1 ? (
      <mark key={i} className="rounded-sm bg-highlight text-fg">
        {part}
      </mark>
    ) : (
      part
    ),
  );
}

function open(hit: Hit): void {
  if (hit.blockId !== null) void openPageAt(hit.pageId, hit.blockId);
  else void openPage(hit.pageId);
}

function InPageChip({ pageId, on, onToggle }: { pageId: string | null; on: boolean; onToggle: () => void }) {
  const s = t.shell.search;
  const label = usePageLabel(pageId ?? '');
  const title = label?.title ? label.title : UNTITLED;
  return (
    <button
      type="button"
      data-testid="search-in-page"
      aria-pressed={on}
      disabled={pageId === null}
      title={pageId === null ? s.inPageNone : undefined}
      className={`${on ? chipOn : chipOff} disabled:text-disabled`}
      onClick={onToggle}
    >
      {on ? <Check size={14} strokeWidth={1.75} aria-hidden="true" /> : null}
      {on ? s.inPageOn(title) : s.inPage}
    </button>
  );
}

function SearchPanel() {
  const s = t.shell.search;
  const openPageId = useRef(getAppState().pageId).current;
  const [titleOnly, setTitleOnly] = useState(false);
  const [inPage, setInPage] = useState(false);
  const [edited, setEdited] = useState<Edited>('any');
  const [sort, setSort] = useState<Sort>('best');
  const [text, setText] = useState('');
  const [hits, setHits] = useState<Hit[]>([]);
  const [mode, setMode] = useState<Mode>('recent');
  const [answeredFor, setAnsweredFor] = useState('');
  const [active, setActive] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const seq = useRef(0);
  // What the list on screen answers. Enter pressed before the answer to the words in the box is there
  // waits for it: it used to open the first hit of the words typed before.
  const [answers, setAnswers] = useState<string | null>(null); // drawn together with the list
  // The words are read from the box itself, which is ahead of what was last drawn.
  const enterFor = useRef<string | null>(null);
  const askedWith = (words: string): string => JSON.stringify([words.trim(), titleOnly, inPage, edited, sort]);
  const asked = askedWith(text);
  const listId = useId();
  const optionId = (i: number) => `${listId}-opt-${i}`;

  // Focus the box on open; give focus back to whatever had it when the window closes.
  useEffect(() => {
    const before = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    inputRef.current?.focus();
    return () => before?.focus();
  }, []);

  // Recent pages for an empty box, a debounced query otherwise. Only the newest answer counts.
  useEffect(() => {
    const query = text.trim();
    const mine = ++seq.current;
    const run = async () => {
      let found: Hit[] = [];
      try {
        if (query === '') {
          const pages = await call('page.recent', { limit: 8 });
          if (mine !== seq.current) return;
          found = pages.map((p) => ({ key: p.id, pageId: p.id, title: p.title, iconEmoji: p.iconEmoji, snippet: null, blockId: null }));
          setMode('recent');
        } else {
          const from = editedFrom(edited);
          const rows = await call('search.query', {
            text: query,
            limit: 30,
            sort,
            ...(titleOnly ? { titleOnly: true } : {}),
            ...(inPage && openPageId !== null ? { inPageId: openPageId } : {}),
            ...(from !== undefined ? { from } : {}),
          });
          if (mine !== seq.current) return;
          found = rows.map((r) => ({
              key: `${r.pageId}:${r.blockId ?? 'title'}`,
              pageId: r.pageId,
              title: r.title,
              iconEmoji: r.iconEmoji,
              snippet: r.blockId === null ? null : r.snippet,
              blockId: r.blockId,
            }));
          setMode('results');
        }
        setHits(found);
        setAnswers(asked);
        setAnsweredFor(query);
        setActive(0);
        setError(null);
      } catch (err) {
        if (mine === seq.current) setError(messageOf(err));
      }
    };
    if (query === '') {
      void run();
      return undefined;
    }
    const timer = window.setTimeout(() => void run(), 120);
    return () => window.clearTimeout(timer);
  }, [text, titleOnly, inPage, edited, sort, openPageId]);

  useEffect(() => {
    if (answers === null || enterFor.current !== answers) return;
    enterFor.current = null;
    if (hits[0]) open(hits[0]);
  }, [answers, hits]);

  useEffect(() => {
    document.getElementById(optionId(active))?.scrollIntoView?.({ block: 'nearest' });
    // optionId is derived from listId, which never changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, hits]);

  const onInputKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (hits.length === 0) return;
      const step = e.key === 'ArrowDown' ? 1 : hits.length - 1;
      setActive((i) => (i + step) % hits.length);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const now = askedWith(e.currentTarget.value);
      if (answers !== now) {
        enterFor.current = now;
        return;
      }
      const hit = hits[active];
      if (hit) open(hit);
    }
  };

  const onPanelKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      setSearchOpen(false);
    } else if (e.key === 'Tab') {
      const stops = [...e.currentTarget.querySelectorAll<HTMLElement>('input, button:not(:disabled), select')];
      const first = stops[0];
      const last = stops[stops.length - 1];
      if (!first || !last) return;
      if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      } else if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      }
    }
  };

  const query = text.trim();
  const noResults = mode === 'results' && hits.length === 0 && answeredFor === query && query !== '';

  return (
    <div
      className="fixed inset-0 z-(--tk-z-modal) flex items-start justify-center bg-scrim"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) setSearchOpen(false);
      }}
    >
      <WindowDim />
      <div
        role="dialog"
        aria-modal="true"
        aria-label={t.shell.search.dialogLabel}
        data-testid="search-dialog"
        onKeyDown={onPanelKeyDown}
        className="mt-[min(6rem,8vh)] flex max-h-[max(80%,calc(92vh-1rem))] [@media(min-height:400px)]:max-h-(--tk-modal-max-height-pct) w-(--tk-modal-search-width) max-w-9/10 flex-col rounded-lg border border-border bg-surface-raised shadow-modal"
      >
        <div className="flex shrink-0 items-center gap-2 border-b border-border px-4 py-3">
          <Search size={16} strokeWidth={1.75} aria-hidden="true" className="shrink-0 text-faint" />
          <input
            ref={inputRef}
            data-testid="search-input"
            type="text"
            role="combobox"
            aria-label={t.shell.search.inputLabel}
            aria-expanded={hits.length > 0}
            aria-controls={listId}
            aria-activedescendant={hits.length > 0 ? optionId(active) : undefined}
            aria-autocomplete="list"
            autoComplete="off"
            spellCheck={false}
            placeholder={t.shell.search.placeholder}
            value={text}
            onChange={(e) => {
              enterFor.current = null;
              setText(e.target.value);
            }}
            onKeyDown={onInputKeyDown}
            className="min-w-0 flex-1 bg-transparent text-base text-fg placeholder:text-faint"
          />
        </div>

        <div role="group" aria-label={s.filtersLabel} data-testid="search-filters" className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border px-4 py-2">
          <button type="button" data-testid="search-title-only" aria-pressed={titleOnly} className={titleOnly ? chipOn : chipOff} onClick={() => setTitleOnly((v) => !v)}>
            {titleOnly ? <Check size={14} strokeWidth={1.75} aria-hidden="true" /> : null}
            {s.titlesOnly}
          </button>
          <InPageChip pageId={openPageId} on={inPage} onToggle={() => setInPage((v) => !v)} />
          <span className={edited === 'any' ? chipOff : chipOn}>
            <select
              data-testid="search-edited"
              aria-label={s.edited}
              value={edited}
              onChange={(e) => setEdited(e.target.value as Edited)}
              className="bg-transparent text-xs"
            >
              <option value="any">{s.editedOn(s.editedAny)}</option>
              <option value="today">{s.editedOn(s.editedToday)}</option>
              <option value="week">{s.editedOn(s.editedWeek)}</option>
              <option value="month">{s.editedOn(s.editedMonth)}</option>
            </select>
            {edited !== 'any' ? (
              <button type="button" aria-label={s.clearFilter(s.edited)} className="text-muted hover:text-fg" onClick={() => setEdited('any')}>
                <X size={14} strokeWidth={1.75} aria-hidden="true" />
              </button>
            ) : null}
          </span>
          <span className="ms-auto inline-flex items-center gap-1 text-xs text-faint">
            <label htmlFor={`${listId}-sort`}>{s.sortLabel}</label>
            <select id={`${listId}-sort`} data-testid="search-sort" value={sort} onChange={(e) => setSort(e.target.value as Sort)} className={chipOff}>
              <option value="best">{s.sortBest}</option>
              <option value="edited_desc">{s.sortEdited}</option>
              <option value="created_desc">{s.sortCreated}</option>
            </select>
          </span>
        </div>

        <div ref={listRef} className="min-h-0 flex-1 overflow-y-auto p-2">
          {error !== null ? (
            <p role="alert" className="px-2 py-2 text-sm text-danger">
              {error}
            </p>
          ) : null}
          {mode === 'recent' && hits.length > 0 ? <div className="px-2 pb-1 text-xs text-faint">{t.shell.search.recent}</div> : null}
          <p role="status" aria-live="polite" className="sr-only" data-testid="search-count">
            {mode === 'results' && answeredFor === query && query !== '' ? (hits.length === 0 ? s.noResultsFor(query) : s.count(hits.length)) : ''}
          </p>
          {noResults ? (
            <div className="px-2 py-4 text-sm">
              <p className="text-muted">{t.shell.search.noResultsFor(answeredFor)}</p>
              <p className="text-faint">{t.shell.search.noResultsHint}</p>
            </div>
          ) : null}
          <div id={listId} role="listbox" aria-label={t.shell.search.resultsLabel}>
            {hits.map((hit, i) => {
              const isActive = i === active;
              return (
                <div
                  key={hit.key}
                  id={optionId(i)}
                  role="option"
                  data-testid="search-result"
                  data-page-id={hit.pageId}
                  data-block-id={hit.blockId ?? undefined}
                  aria-selected={isActive}
                  onMouseMove={() => {
                    if (!isActive) setActive(i);
                  }}
                  onClick={() => open(hit)}
                  className={`flex cursor-pointer items-start gap-2 rounded-md px-2 py-2 text-sm ${
                    isActive ? 'bg-surface-hover outline-2 -outline-offset-2 outline-accent' : ''
                  }`}
                >
                  <span aria-hidden="true" className="inline-flex h-5 w-5 shrink-0 items-center justify-center">
                    {hit.iconEmoji ?? <FileText size={16} strokeWidth={1.75} />}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className={`block truncate text-fg ${hit.title === '' ? 'text-faint' : ''}`}>
                      {hit.title === '' ? UNTITLED : hit.title}
                    </span>
                    {hit.snippet !== null ? (
                      <span className="block truncate text-xs text-muted">
                        <Snippet text={hit.snippet} />
                      </span>
                    ) : null}
                  </span>
                </div>
              );
            })}
          </div>
        </div>

        <div className="shrink-0 border-t border-border px-4 py-2 text-xs text-faint [@media(max-height:320px)]:hidden">{t.shell.search.footer}</div>
      </div>
    </div>
  );
}

export function SearchDialog() {
  const { searchOpen } = useAppState();
  return searchOpen ? <SearchPanel /> : null;
}
