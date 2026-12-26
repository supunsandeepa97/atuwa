// The find bar (S10): Ctrl+F on an open page. Searches the page's title and body text in the
// window, shows "3 of 12", Enter / Shift+Enter (and F3 / Shift+F3) move, Esc closes. A match
// inside a closed toggle opens that toggle when it becomes the current match.
import { useEffect, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';
import { ChevronDown, ChevronUp, SearchX, X } from 'lucide-react';
import { paint, rangesIn } from '../lib/textFind.ts';
import { t } from '../strings/index.ts';

interface FindBarProps {
  /** The page area to search (title and editor live inside it). */
  root: () => HTMLElement | null;
  initial: string;
  onClose: (current: Range | null) => void;
  /** Bumps when the document changed, so the matches are found again. */
  docVersion: number;
}

/** The text the find bar looks through: the title box's value is not DOM text, so only the editor lines. */
function lines(root: HTMLElement): Element[] {
  return [...root.querySelectorAll('.bn-editor .bn-inline-content')];
}

/**
 * Opens every closed toggle (folding list or folding heading) that holds the node in its hidden
 * children. A toggle's own line is never hidden, so only blocks reached through a child group count.
 * Returns true if one was opened.
 */
function openTogglesAround(node: Node): boolean {
  let opened = false;
  let passedGroup = false;
  let el: Element | null = node instanceof Element ? node : node.parentElement;
  while (el !== null && !el.matches('.bn-editor')) {
    if (el.matches('.bn-block-group')) passedGroup = true;
    else if (el.matches('.bn-block') && passedGroup) {
      const button = el.querySelector<HTMLButtonElement>(':scope > .bn-toggle-wrapper > .bn-toggle-button');
      if (button && button.getAttribute('aria-expanded') === 'false') {
        button.click();
        opened = true;
      }
      passedGroup = false;
    }
    el = el.parentElement;
  }
  return opened;
}

function isShown(range: Range): boolean {
  const el = range.startContainer.parentElement;
  return el !== null && el.getClientRects().length > 0;
}

export function FindBar({ root, initial, onClose, docVersion }: FindBarProps) {
  const f = t.shell.find;
  const [text, setText] = useState(initial);
  const [ranges, setRanges] = useState<Range[]>([]);
  const [current, setCurrent] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
    return () => {
      paint('find-match', []);
      paint('find-current', []);
    };
  }, []);

  // find again when the text or the document changes
  useEffect(() => {
    const el = root();
    const found = el && text !== '' ? rangesIn(lines(el), text) : [];
    setRanges(found);
    setCurrent((c) => (found.length === 0 ? 0 : Math.min(c, found.length - 1)));
  }, [text, docVersion, root]);

  // draw, and bring the current match into view (opening a closed toggle around it)
  useEffect(() => {
    const cur = ranges[current];
    if (cur && !isShown(cur) && openTogglesAround(cur.startContainer)) {
      // the toggle re-renders its children: look again on the next frame
      const id = window.requestAnimationFrame(() => {
        const el = root();
        if (el) setRanges(rangesIn(lines(el), text));
      });
      return () => window.cancelAnimationFrame(id);
    }
    paint('find-match', ranges);
    paint('find-current', cur ? [cur] : []);
    cur?.startContainer.parentElement?.scrollIntoView({ block: 'center' });
    return undefined;
    // text and root are read only to rebuild after a toggle opened
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ranges, current]);

  const move = (step: 1 | -1): void => {
    if (ranges.length === 0) return;
    setCurrent((c) => (c + step + ranges.length) % ranges.length);
  };

  const close = (): void => onClose(ranges[current] ?? null);

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>): void => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      close();
    } else if ((e.key === 'Enter' && e.target === inputRef.current) || e.key === 'F3') {
      e.preventDefault();
      move(e.shiftKey ? -1 : 1);
    }
  };

  const none = text !== '' && ranges.length === 0;
  const btn = 'flex h-(--tk-control-sm) w-(--tk-control-sm) items-center justify-center rounded-md text-muted hover:bg-surface-hover disabled:text-disabled';

  return (
    <div
      role="search"
      aria-label={f.label}
      data-testid="find-bar"
      onKeyDown={onKeyDown}
      className="fixed top-[calc(var(--tk-tabstrip-height)+var(--tk-topbar-height)+var(--tk-space-8))] right-4 z-(--tk-z-popover) flex h-(--tk-findbar-height) w-(--tk-findbar-width) items-center gap-1 rounded-lg border border-border bg-surface-raised px-2 shadow-pop"
    >
      {none ? <SearchX size={14} strokeWidth={1.75} aria-hidden="true" className="shrink-0 text-danger" /> : null}
      <input
        ref={inputRef}
        type="text"
        data-testid="find-input"
        aria-label={f.input}
        aria-invalid={none}
        spellCheck={false}
        autoComplete="off"
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          setCurrent(0);
        }}
        className={`h-(--tk-control-sm) min-w-0 flex-1 rounded-md bg-bg px-2 text-sm text-fg ${none ? 'border-2 border-danger' : 'border border-border-input'}`}
      />
      <span data-testid="find-count" role="status" aria-live="polite" className="shrink-0 px-1 text-xs text-muted">
        {text === '' ? '' : none ? f.none : f.count(current + 1, ranges.length)}
      </span>
      <button type="button" data-testid="find-prev" aria-label={f.previous} title={f.previous} disabled={ranges.length === 0} className={btn} onClick={() => move(-1)}>
        <ChevronUp size={16} strokeWidth={1.75} aria-hidden="true" />
      </button>
      <button type="button" data-testid="find-next" aria-label={f.next} title={f.next} disabled={ranges.length === 0} className={btn} onClick={() => move(1)}>
        <ChevronDown size={16} strokeWidth={1.75} aria-hidden="true" />
      </button>
      <button type="button" data-testid="find-close" aria-label={f.close} title={f.close} className={btn} onClick={close}>
        <X size={16} strokeWidth={1.75} aria-hidden="true" />
      </button>
    </div>
  );
}
