// Closing a window without losing the last words typed. The window is asked to save; it answers
// whether everything is on disk. If it could not save, or takes too long, the person decides.
// Pure: the dialog, the clock and the window's own actions are passed in, so every case is tested.

export interface CloserDeps<W> {
  /** Asks the window to save; it answers through answer() with the same round number. */
  save(win: W, round: number): void;
  /** Asks "Keep open" or "Close anyway"; true to close. `signal` takes the question away again. */
  ask(win: W, late: boolean, signal: AbortSignal): Promise<boolean>;
  close(win: W): void;
  setTimer(fn: () => void, ms: number): unknown;
  clearTimer(handle: unknown): void;
  waitMs: number;
}

export interface Closer<W> {
  /** The window wants to close. True when it may; false when it must wait for the save. */
  request(win: W): boolean;
  /** The window's answer to save(). */
  answer(win: W, round: number, saved: boolean): void;
  /** Closes without asking anything more (the window's process died, for one). */
  force(win: W): void;
  /** The window lives on after all (a restore reloaded it). */
  reset(win: W): void;
}

export function createCloser<W extends object>(deps: CloserDeps<W>): Closer<W> {
  interface Open { round: number; timer: unknown; asking: AbortController | null }
  const open = new Map<W, Open>();
  const may = new WeakSet<W>();
  let rounds = 0;

  function drop(win: W): void {
    const st = open.get(win);
    if (!st) return;
    deps.clearTimer(st.timer);
    open.delete(win);
    st.asking?.abort();
  }

  function finish(win: W): void {
    drop(win);
    if (may.has(win)) return;
    may.add(win);
    deps.close(win);
  }

  function ask(win: W, st: Open, late: boolean): void {
    deps.clearTimer(st.timer);
    const asking = new AbortController();
    st.asking = asking;
    deps.ask(win, late, asking.signal).then(
      (close) => {
        if (open.get(win) !== st) return; // settled meanwhile
        st.asking = null; // answered: nothing to take away
        if (close) finish(win);
        else drop(win);
      },
      () => drop(win),
    );
  }

  return {
    request(win) {
      if (may.has(win)) return true;
      if (open.has(win)) return false; // already saving, or already asking
      rounds += 1;
      const st: Open = { round: rounds, timer: null, asking: null };
      open.set(win, st);
      st.timer = deps.setTimer(() => {
        if (open.get(win) === st && st.asking === null) ask(win, st, true);
      }, deps.waitMs);
      deps.save(win, st.round);
      return false;
    },
    answer(win, round, saved) {
      const st = open.get(win);
      if (!st || st.round !== round) return; // an answer to an earlier close, or to no close at all
      if (saved) finish(win);
      else if (st.asking === null) ask(win, st, false);
    },
    force: finish,
    reset(win) {
      drop(win);
      may.delete(win);
    },
  };
}
