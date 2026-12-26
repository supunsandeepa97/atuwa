// Backlinks: under the page title, "<n> pages link here" opens a
// small list of the pages that mention or link to this one. Not shown when there are none.
import { useEffect, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';
import { FileText } from 'lucide-react';
import { call } from '../lib/bridge.ts';
import { t } from '../strings/index.ts';
import { openPageAt, UNTITLED, useAppState } from '../state/app.ts';

interface Source {
  pageId: string;
  title: string;
  blockId: string;
}

export function Backlinks({ pageId }: { pageId: string }) {
  const b = t.shell.backlinks;
  const { treeVersion } = useAppState();
  const [sources, setSources] = useState<Source[]>([]);
  const [open, setOpen] = useState(false);
  const boxRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    let alive = true;
    call('links.backlinks', { pageId })
      .then((list) => {
        if (!alive) return;
        // one row per linking page (its first linking block), the count is pages
        const seen = new Set<string>();
        const rows: Source[] = [];
        for (const l of list) {
          if (l.pageId === pageId || seen.has(l.pageId)) continue;
          seen.add(l.pageId);
          rows.push({ pageId: l.pageId, title: l.title, blockId: l.blockId });
        }
        setSources(rows);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [pageId, treeVersion]);

  useEffect(() => {
    if (!open) return undefined;
    boxRef.current?.querySelector<HTMLElement>('[role="link"]')?.focus();
    const onDown = (e: MouseEvent): void => {
      if (!boxRef.current?.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener('mousedown', onDown, true);
    return () => window.removeEventListener('mousedown', onDown, true);
  }, [open]);

  if (sources.length === 0) return null;

  const onListKey = (e: KeyboardEvent<HTMLDivElement>): void => {
    const links = [...(boxRef.current?.querySelectorAll<HTMLElement>('[role="link"]') ?? [])];
    const i = links.indexOf(document.activeElement as HTMLElement);
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      setOpen(false);
      buttonRef.current?.focus();
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      links[(i + (e.key === 'ArrowDown' ? 1 : links.length - 1)) % links.length]?.focus();
    }
  };

  return (
    <div ref={boxRef} className="relative mb-2" data-testid="backlinks">
      <button
        ref={buttonRef}
        type="button"
        data-testid="backlinks-button"
        aria-expanded={open}
        className="rounded-sm px-1 text-xs text-faint hover:text-muted"
        onClick={() => setOpen((v) => !v)}
      >
        {b.button(sources.length)}
      </button>
      {open ? (
        <div
          role="list"
          aria-label={b.listLabel}
          data-testid="backlinks-list"
          onKeyDown={onListKey}
          className="absolute top-full left-0 z-(--tk-z-popover) mt-1 w-(--tk-menu-width) rounded-lg border border-border bg-surface-raised p-1 shadow-pop"
        >
          {sources.map((s) => (
            <div key={s.pageId} role="listitem">
              <span
                role="link"
                tabIndex={0}
                data-testid="backlink-row"
                data-page-id={s.pageId}
                className="flex h-(--tk-menu-item-height) cursor-pointer items-center gap-2 rounded-md px-2 text-sm text-fg hover:bg-surface-hover focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent"
                onClick={() => void openPageAt(s.pageId, s.blockId)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    void openPageAt(s.pageId, s.blockId);
                  }
                }}
              >
                <FileText size={16} strokeWidth={1.75} aria-hidden="true" className="shrink-0 text-muted" />
                <span className={`truncate ${s.title === '' ? 'text-faint' : ''}`}>{s.title === '' ? UNTITLED : s.title}</span>
              </span>
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}
