// The move-to picker (S13): a modal with a page list filtered by what is typed.
// The page itself and its own sub-pages are listed but cannot be picked.
import { useEffect, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';
import { FileText, CornerDownRight } from 'lucide-react';
import { allPages, movePageTo } from '../lib/pageActions.ts';
import type { PageWithPath } from '../lib/pageActions.ts';
import { t } from '../strings/index.ts';
import { openMoveTo, UNTITLED, useAppState, usePageLabel } from '../state/app.ts';
import { WindowDim } from '../lib/windowDim.tsx';

interface Choice {
  id: string | null;
  title: string;
  path: string;
  icon: string | null;
  disabled: string | null;
}

export function MoveToDialog() {
  const { moveTarget } = useAppState();
  if (moveTarget === null) return null;
  return <Picker pageId={moveTarget} />;
}

function Picker({ pageId }: { pageId: string }) {
  const m = t.shell.moveTo;
  const label = usePageLabel(pageId);
  const title = label?.title ? label.title : UNTITLED;
  const [pages, setPages] = useState<PageWithPath[] | null>(null);
  const [text, setText] = useState('');
  const [active, setActive] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const opener = useRef<Element | null>(document.activeElement);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    allPages()
      .then(setPages)
      .catch((err: unknown) => setError(err instanceof Error ? err.message : String(err)));
    inputRef.current?.focus();
  }, []);

  const choices = useMemo<Choice[]>(() => {
    if (pages === null) return [];
    const me = pages.find((p) => p.id === pageId);
    const blocked = new Set<string>([pageId]);
    for (const p of pages) if (p.parentId !== null && blocked.has(p.parentId)) blocked.add(p.id);
    const q = text.trim().toLowerCase();
    const list: Choice[] = [];
    if (q === '') list.push({ id: null, title: m.topLevel, path: '', icon: null, disabled: me?.parentId === null ? m.currentParent : null });
    for (const p of pages) {
      const name = p.title === '' ? UNTITLED : p.title;
      if (q !== '' && !name.toLowerCase().includes(q)) continue;
      list.push({
        id: p.id,
        title: name,
        path: p.path.join(' / '),
        icon: p.iconEmoji,
        disabled: blocked.has(p.id) ? m.insideItself : me?.parentId === p.id ? m.currentParent : null,
      });
    }
    return list;
  }, [pages, text, pageId, m]);

  useEffect(() => setActive(0), [text]);

  const close = (): void => {
    openMoveTo(null);
    if (opener.current instanceof HTMLElement) opener.current.focus();
  };

  const pick = async (c: Choice | undefined): Promise<void> => {
    if (!c || c.disabled !== null) return;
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
    } else return;
    e.preventDefault();
  };

  return (
    <div className="fixed inset-0 z-(--tk-z-modal) flex items-start justify-center bg-scrim pt-[15vh]" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <WindowDim />
      <div
        role="dialog"
        aria-modal="true"
        aria-label={m.title(title)}
        data-testid="move-to"
        className="flex max-h-[80vh] w-(--tk-modal-moveto-width) flex-col rounded-xl border border-border bg-surface-raised shadow-modal"
      >
        <div className="border-b border-border p-4 pb-3">
          <p className="mb-2 text-lg text-fg">{m.title(title)}</p>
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
              onMouseEnter={() => setActive(i)}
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
