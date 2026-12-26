// When a part of the window fails while it is drawn, React removes it: without this the whole window
// went blank. This shows what happened and a way on. Around the open page (the sidebar stays usable)
// and, as the last net, around everything.
import { Component } from 'react';
import type { ReactNode } from 'react';
import { onEvent } from '../lib/bridge.ts';
import { t } from '../strings/index.ts';

interface Props {
  children: ReactNode;
  /** Around the whole window: also answers "save now" when the window is closed, since App is gone. */
  whole?: boolean;
}

export class Crash extends Component<Props, { message: string | null }> {
  override state = { message: null as string | null };
  private off: (() => void) | null = null;

  static getDerivedStateFromError(err: unknown): { message: string } {
    return { message: err instanceof Error ? err.message : String(err) };
  }

  override componentDidCatch(err: unknown): void {
    console.error('[notesapp] a part of the window failed', err);
    // the open page saved itself as it was taken away; nothing is left to wait for
    if (this.props.whole) this.off ??= onEvent('app.flush', ({ round }) => void window.notes.flushed(round, true));
  }

  override componentWillUnmount(): void {
    this.off?.();
  }

  override render(): ReactNode {
    const { message } = this.state;
    if (message === null) return this.props.children;
    const c = t.shell.crash;
    return (
      <div role="alert" data-testid="crash" className="flex h-full flex-col items-center justify-center gap-3 bg-bg p-8 text-center text-fg">
        <h1 className="text-lg font-semibold">{c.title}</h1>
        <p className="max-w-md text-sm text-muted">{c.body}</p>
        <p className="max-w-md text-xs break-words text-faint">{message}</p>
        <button type="button" autoFocus className="h-(--tk-control-md) rounded-md bg-accent px-3 text-sm text-on-accent" onClick={() => window.location.reload()}>
          {c.reload}
        </button>
      </div>
    );
  }
}
