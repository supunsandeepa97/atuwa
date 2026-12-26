// The caption strip Windows draws over the top right of the window (minimise, maximise, close) is
// outside the page, so the scrim behind a dialog cannot dim it. Every scrim holds a <WindowDim />;
// while at least one is on screen the main process paints the strip in the dimmed colour.
import { useEffect } from 'react';
import { call } from './bridge.ts';

let open = 0;

function sync(): void {
  const on = open > 0;
  void call('window.dim', { on })
    .then(({ color }) => {
      // what the main process applied, for the tests and for anyone inspecting the page
      if (on === open > 0) document.documentElement.dataset.captionStrip = on ? color : '';
    })
    .catch(() => undefined);
}

/** Call once when the window starts: a reload (after a restore) must not leave the strip dimmed. */
export function resetWindowDim(): void {
  open = 0;
  sync();
}

export function WindowDim() {
  useEffect(() => {
    open += 1;
    if (open === 1) sync();
    return () => {
      open = Math.max(0, open - 1);
      if (open === 0) sync();
    };
  }, []);
  return null;
}
