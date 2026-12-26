// The move-to picker (S13): a modal with a page list filtered by what is typed.
// The page itself and its own sub-pages are listed but cannot be picked. Blocks use the same picker:
// they can go to any page (database rows too), not to a database or the top level.
import { useEffect, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';
import { FileText, CornerDownRight } from 'lucide-react';
import { call } from '../lib/bridge.ts';
import { allPages, movePageTo } from '../lib/pageActions.ts';
import type { PageWithPath } from '../lib/pageActions.ts';
import { t } from '../strings/index.ts';
import { openBlockMove, openMoveTo, UNTITLED, useAppState, usePageLabel } from '../state/app.ts';
import { WindowDim } from '../lib/windowDim.tsx';

interface Choice {
  id: string | null;
  title: string;
  path: string;
  icon: string | null;
  disabled: string | null;
}

export function MoveToDialog() {
  const { moveTarget, blockMove } = useAppState();
  if (blockMove !== null) return <Picker pageId={blockMove.fromPageId} onPick={blockMove.run} />;
  if (moveTarget === null) return null;
  return <Picker pageId={moveTarget} />;
}

/** `onPick`: blocks of this page are being moved, not the page. */
function Picker({ pageId, onPick }: { pageId: string; onPick?: (targetPageId: string) => void }) {
  const m = t.shell.moveTo;
  const label = usePageLabel(pageId);
  const heading = onPick ? t.editor.blockMenu.moveToTitle : m.title(label?.title ? label.title : UNTITLED);
  const [pages, setPages] = useState<PageWithPath[] | null>(null);
  const [text, setText] = useState('');
  const [active, setActive] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const opener = useRef<Element | null>(document.activeElement);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const load = async (): Promise<PageWithPath[]> => {
      const tree = await allPages();
      if (onPick === undefined) return tree;
      const rows = (await call('page.suggest', { text: '', limit: 10_000 })).filter((p) => p.isRow);
      return [...tree.filter((p) => p.kind !== 'database'), ...rows.map((p) => ({ ...p, path: [], level: 1 }))].filter((p) => p.id !== pageId);
    };
    load()
      .then(setPages)
      .catch((err: unknown) => setError(err instanceof Error ? err.message : String(err)));
    inputRef.current?.focus();
    // the picker is drawn anew for each move
  }, []);

  const choices = useMemo<Choice[]>(() => {
    if (pages === null) return [];
    const me = pages.find((p) => p.id === pageId);
    const blocked = new Set<string>([pageId]);
    for (const p of pages) if (p.parentId !== null && blocked.has(p.parentId)) blocked.add(p.id);
    const q = text.trim().toLowerCase();
    const list: Choice[] = [];
    if (q === '' && onPick === undefined) list.push({ id: null, title: m.topLevel, path: '', icon: null, disabled: me?.parentId === null ? m.currentParent : null });
    for (const p of pages) {
      const name = p.title === '' ? UNTITLED : p.title;
      if (q !== '' && !name.toLowerCase().includes(q)) continue;
      list.push({
        id: p.id,
        title: name,
        path: p.path.join(' / '),
        icon: p.iconEmoji,
        disabled: onPick ? null : blocked.has(p.id) ? m.insideItself : me?.parentId === p.id ? m.currentParent : null,
      });
    }
    return list;
  }, [pages, text, pageId, m, onPick]);

  useEffect(() => setActive(0), [text]);
  // in braces: scrollIntoView gives a promise back, and React would take that for a clean-up function
  useEffect(() => {
    void document.getElementById(`move-to-${active}`)?.scrollIntoView({ block: 'nearest' });
  }, [active, choices]);

  const close = (): void => {
    if (onPick) openBlockMove(null);
    else openMoveTo(null);
    if (opener.current instanceof HTMLElement) opener.current.focus();
  };

  const pick = async (c: Choice | undefined): Promise<void> => {
    if (!c || c.disabled !== null) return;
    if (onPick) {
      close();
      if (c.id !== null) onPick(c.id);
      return;
    }
    try {
      await movePageTo(pageId, c.id);
      close();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>): void => {
    if (e.key === 'ArrowDown') setActive((a) => Math.min(choices.length - 1, a + 1));
    else if (e.key === 'ArrowUp') setActive((a) => Math.max(0, a - 1));
    else if (e.key === 'Enter') void pick(choices[active]);
    else if (e.key === 'Escape') {
      if (text !== '') setText('');
      else close();
    } else if (e.key !== 'Tab') return; // Tab stays: the box is the only stop in here
    e.preventDefault();
  };

  return (
    <div className="fixed inset-0 z-(--tk-z-modal) flex items-start justify-center bg-scrim pt-[15vh]" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <WindowDim />
      <div
        role="dialog"
        aria-modal="true"
        aria-label={heading}
        data-testid="move-to"
        className="flex max-h-[80vh] w-(--tk-modal-moveto-width) max-w-9/10 flex-col rounded-xl border border-border bg-surface-raised shadow-modal"
      >
        <div className="border-b border-border p-4 pb-3">
          <p className="mb-2 text-lg text-fg">{heading}</p>
          <input
            ref={inputRef}
            role="combobox"
            aria-expanded="true"
            aria-controls="move-to-list"
            aria-activedescendant={choices[active] ? `move-to-${active}` : undefined}
            aria-label={m.search}
            placeholder={m.search}
            data-testid="move-to-search"
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={onKeyDown}
            className="h-(--tk-control-md) w-full rounded-md border border-border-input bg-bg px-2 text-sm text-fg placeholder:text-faint"
          />
        </div>
        <ul id="move-to-list" role="listbox" aria-label={m.listLabel} className="min-h-0 flex-1 overflow-y-auto p-1">
          {pages === null && error === null ? <li className="px-2 py-2 text-sm text-faint" aria-busy="true" /> : null}
          {pages !== null && choices.length === 0 ? <li className="px-2 py-2 text-sm text-faint">{m.none}</li> : null}
          {choices.map((c, i) => (
            <li
              key={c.id ?? '#top'}
              id={`move-to-${i}`}
              role="option"
              aria-selected={i === active}
              aria-disabled={c.disabled !== null || undefined}
              data-testid="move-to-option"
              data-page-id={c.id ?? ''}
              onMouseMove={() => i !== active && setActive(i)}
              onMouseDown={(e) => e.preventDefault()} // the box keeps the focus, also on a place that cannot be picked
              onClick={() => void pick(c)}
              className={`flex min-h-10 cursor-pointer items-center gap-2 rounded-md px-2 py-1 text-sm ${i === active ? 'bg-surface-hover outline-2 -outline-offset-2 outline-accent' : ''} ${
                c.disabled !== null ? 'text-disabled' : 'text-fg'
              }`}
            >
              <span aria-hidden="true" className="inline-flex w-5 shrink-0 justify-center">
                {c.id === null ? <CornerDownRight size={16} strokeWidth={1.75} /> : (c.icon ?? <FileText size={16} strokeWidth={1.75} />)}
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate">{c.title}</span>
                {c.disabled !== null ? <span className="block text-xs text-faint">{c.disabled}</span> : null}
              </span>
              {c.path !== '' ? <span className="max-w-[40%] truncate text-xs text-faint">{c.path}</span> : null}
            </li>
          ))}
        </ul>
        {error !== null ? (
          <p role="alert" className="px-4 pb-3 text-sm text-danger">
            {error}
          </p>
        ) : null}
      </div>
    </div>
  );
}
