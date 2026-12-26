// Our own emoji picker for page icons: a search box and a grid. The emoji are Unicode characters
// drawn by the system font; the names are plain English for search and for screen readers.
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import { t } from '../strings/index.ts';

// [emoji, name]
const EMOJI: [string, string][] = [
  ['📄', 'page'], ['📝', 'memo'], ['📒', 'ledger'], ['📓', 'notebook'], ['📔', 'decorated notebook'], ['📕', 'red book'],
  ['📗', 'green book'], ['📘', 'blue book'], ['📙', 'orange book'], ['📚', 'books'], ['📌', 'pushpin'], ['📎', 'paperclip'],
  ['📅', 'calendar'], ['📈', 'chart up'], ['📉', 'chart down'], ['📊', 'bar chart'], ['📋', 'clipboard'], ['📁', 'folder'],
  ['🗂️', 'card index dividers'], ['🗒️', 'spiral notepad'], ['✏️', 'pencil'], ['🖊️', 'pen'], ['💡', 'light bulb'], ['🔖', 'bookmark'],
  ['✅', 'check mark'], ['☑️', 'ballot box with check'], ['⭐', 'star'], ['🌟', 'glowing star'], ['🔥', 'fire'], ['⚡', 'lightning'],
  ['🎯', 'target'], ['🚀', 'rocket'], ['🏁', 'chequered flag'], ['🏆', 'trophy'], ['🎉', 'party popper'], ['🎁', 'gift'],
  ['💼', 'briefcase'], ['💰', 'money bag'], ['💳', 'credit card'], ['🧾', 'receipt'], ['🏦', 'bank'], ['🏢', 'office building'],
  ['🏠', 'house'], ['🚌', 'bus'], ['🚗', 'car'], ['✈️', 'aeroplane'], ['🌍', 'globe'], ['🗺️', 'map'],
  ['⚙️', 'gear'], ['🔧', 'wrench'], ['🔨', 'hammer'], ['🧰', 'toolbox'], ['🔒', 'lock'], ['🔑', 'key'],
  ['💻', 'laptop'], ['🖥️', 'desktop computer'], ['📱', 'mobile phone'], ['☎️', 'telephone'], ['✉️', 'envelope'], ['📮', 'postbox'],
  ['🧠', 'brain'], ['❤️', 'red heart'], ['💙', 'blue heart'], ['💚', 'green heart'], ['🙂', 'smiling face'], ['😀', 'grinning face'],
  ['😎', 'smiling face with sunglasses'], ['🤔', 'thinking face'], ['👍', 'thumbs up'], ['👋', 'waving hand'], ['🙏', 'folded hands'], ['💪', 'flexed biceps'],
  ['🌱', 'seedling'], ['🌳', 'tree'], ['🌸', 'blossom'], ['🍀', 'four leaf clover'], ['☀️', 'sun'], ['🌙', 'moon'],
  ['☕', 'hot drink'], ['🍎', 'red apple'], ['🍕', 'pizza'], ['🎵', 'musical note'], ['🎨', 'artist palette'], ['📷', 'camera'],
  ['🧪', 'test tube'], ['🔬', 'microscope'], ['🩺', 'stethoscope'], ['⚖️', 'balance scale'], ['🧮', 'abacus'], ['⏰', 'alarm clock'],
  ['❓', 'question mark'], ['❗', 'exclamation mark'], ['⚠️', 'warning'], ['🚧', 'construction'], ['🛑', 'stop sign'], ['🟢', 'green circle'],
];

const COLS = 8;

export interface EmojiPickerProps {
  anchor: HTMLElement;
  onPick: (emoji: string) => void;
  /** Left out when there is no icon to remove. */
  onRemove?: () => void;
  onClose: () => void;
}

export function EmojiPicker({ anchor, onPick, onRemove, onClose }: EmojiPickerProps) {
  const e = t.shell.emoji;
  const [text, setText] = useState('');
  const [active, setActive] = useState(0);
  const ref = useRef<HTMLDivElement>(null);
  const id = useId();
  const r = anchor.getBoundingClientRect();
  const list = useMemo(() => {
    const q = text.trim().toLowerCase();
    return q === '' ? EMOJI : EMOJI.filter(([, n]) => n.includes(q));
  }, [text]);

  useEffect(() => setActive(0), [text]);
  // in braces: scrollIntoView gives a promise back, and React would take that for a clean-up function
  useEffect(() => {
    void document.getElementById(`${id}-${active}`)?.scrollIntoView({ block: 'nearest' });
  }, [id, active, list]);
  useEffect(() => {
    const onDown = (ev: MouseEvent): void => {
      if (ref.current && !ref.current.contains(ev.target as Node) && !anchor.contains(ev.target as Node)) onClose();
    };
    window.addEventListener('mousedown', onDown, true);
    return () => window.removeEventListener('mousedown', onDown, true);
  }, [anchor, onClose]);

  const onGridKey = (ev: KeyboardEvent<HTMLElement>): void => {
    const move: Record<string, number> = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: COLS, ArrowUp: -COLS };
    if (ev.key in move) setActive((a) => Math.max(0, Math.min(list.length - 1, a + (move[ev.key] ?? 0))));
    else if (ev.key === 'Enter') {
      const hit = list[active];
      if (hit) onPick(hit[0]);
    } else if (ev.key === 'Escape') {
      onClose();
      anchor.focus();
    } else return;
    ev.preventDefault();
    ev.stopPropagation();
  };

  return createPortal(
    <div
      ref={ref}
      role="dialog"
      aria-label={e.dialog}
      data-testid="emoji-picker"
      className="fixed z-(--tk-z-popover) flex max-h-[calc(100vh-16px)] w-88 flex-col rounded-lg border border-border bg-surface-raised p-2 shadow-pop"
      style={{ top: Math.max(8, Math.min(r.bottom + 4, window.innerHeight - 340)), left: Math.max(8, Math.min(r.left, window.innerWidth - 360)) }}
    >
      <div className="mb-2 flex shrink-0 gap-2">
        <input
          autoFocus
          role="combobox"
          aria-expanded={list.length > 0}
          aria-haspopup="grid"
          aria-controls={`${id}-grid`}
          aria-activedescendant={list[active] ? `${id}-${active}` : undefined}
          aria-label={e.search}
          placeholder={e.search}
          data-testid="emoji-search"
          value={text}
          onChange={(ev) => setText(ev.target.value)}
          onKeyDown={onGridKey}
          className="h-(--tk-control-sm) min-w-0 flex-1 rounded-md border border-border-input bg-bg px-2 text-sm text-fg placeholder:text-faint"
        />
        {onRemove ? (
          <button type="button" data-testid="emoji-remove" onClick={onRemove} className="h-(--tk-control-sm) rounded-md px-2 text-sm text-muted hover:bg-surface-hover">
            {e.remove}
          </button>
        ) : null}
      </div>
      {list.length === 0 ? (
        <p className="px-1 py-2 text-sm text-faint">{e.none}</p>
      ) : (
        <div id={`${id}-grid`} role="grid" aria-label={e.grid} className="grid max-h-64 min-h-0 grid-cols-8 overflow-y-auto">
          {Array.from({ length: Math.ceil(list.length / COLS) }, (_, row) => (
            <div role="row" key={row} className="contents">
              {list.slice(row * COLS, row * COLS + COLS).map(([emoji, n], col) => {
                const i = row * COLS + col;
                return (
                  <button
                    type="button"
                    role="gridcell"
                    id={`${id}-${i}`}
                    key={emoji}
                    aria-label={n}
                    aria-selected={i === active}
                    data-testid="emoji-cell"
                    tabIndex={-1}
                    onMouseMove={() => i !== active && setActive(i)}
                    onClick={() => onPick(emoji)}
                    className={`flex h-9 w-9 items-center justify-center rounded-md text-xl hover:bg-surface-hover ${i === active ? 'bg-selected outline-2 -outline-offset-2 outline-accent' : ''}`}
                  >
                    {emoji}
                  </button>
                );
              })}
            </div>
          ))}
        </div>
      )}
    </div>,
    document.body,
  );
}
