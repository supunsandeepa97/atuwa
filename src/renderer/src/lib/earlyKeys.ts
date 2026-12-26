// Keys typed while a page is still loading. There is no editor yet to take them, so they used to be
// lost: with a big page or a slow PC that is a whole word or more. They are held here from the
// moment the page is asked for, and typed into the editor as soon as it is up.
//
// One page loads at a time per window, so there is one buffer.

/** A letter, or 'Enter'. */
export type EarlyKey = string;

export interface KeyLike {
  key: string;
  ctrlKey: boolean;
  altKey: boolean;
  metaKey: boolean;
  isComposing: boolean;
}

/**
 * The buffer after one more key; null when the key is not one to hold. Backspace takes back a held
 * letter. Enter counts only after a letter: the first one may be the Enter that opened the page.
 */
export function holdKey(held: readonly EarlyKey[], e: KeyLike): EarlyKey[] | null {
  if (e.ctrlKey || e.altKey || e.metaKey || e.isComposing) return null;
  if (e.key.length === 1) return [...held, e.key];
  if (held.length === 0) return null;
  if (e.key === 'Enter') return [...held, 'Enter'];
  if (e.key === 'Backspace') return held.slice(0, -1);
  return null;
}

let held: EarlyKey[] = [];
let stop: (() => void) | null = null;

/** Starts holding keys. `clickedRow` answers the sidebar row last pressed by mouse. Returns the undo. */
export function startEarlyKeys(clickedRow: () => Element | null): () => void {
  stop?.();
  held = [];
  const onKey = (e: globalThis.KeyboardEvent): void => {
    const active = document.activeElement;
    const nothing = active === null || active === document.body || active === document.documentElement;
    // the same rule as the page's own key guard: a letter does nothing on a button, Space presses it
    const onButton = active instanceof HTMLButtonElement && e.key.length === 1 && e.key !== ' ';
    const onRow = active !== null && active === clickedRow();
    // the editor got focus while keys are still waiting: this one goes behind them, in order
    const behind = held.length > 0 && active instanceof HTMLElement && active.closest('.bn-editor') !== null;
    if (!nothing && !onButton && !onRow && !behind) return;
    if (document.querySelector('[role="dialog"], [role="alertdialog"], [role="menu"]')) return;
    const next = holdKey(held, e);
    // Delete right after a click on a page is meant for its text, not for the page itself
    if (next === null && onRow && e.key === 'Delete' && !e.ctrlKey && !e.altKey && !e.metaKey) {
      e.preventDefault();
      e.stopImmediatePropagation();
      return;
    }
    if (next === null) return;
    held = next;
    e.preventDefault();
    e.stopImmediatePropagation();
  };
  window.addEventListener('keydown', onKey, true);
  const off = (): void => {
    window.removeEventListener('keydown', onKey, true);
    if (stop === off) {
      stop = null;
      held = [];
    }
  };
  stop = off;
  return off;
}

/** Stops holding and hands over what was typed. */
export function takeEarlyKeys(): EarlyKey[] {
  const keys = held;
  stop?.();
  return keys;
}
