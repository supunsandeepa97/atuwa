// One short message at the bottom of the window, for actions with no place of their own to report:
// "Link copied", or why something started from a menu or a shortcut did not work. Good news goes
// away by itself; a failure stays until it is dismissed or another message replaces it.
import { useEffect } from 'react';
import { AlertTriangle, Check, X } from 'lucide-react';
import { t } from '../strings/index.ts';
import { clearNotice, useAppState } from '../state/app.ts';

const SHOWN_MS = 3000;

export function AppNotice() {
  const { notice } = useAppState();
  useEffect(() => {
    if (notice === null || notice.failed) return undefined;
    const timer = window.setTimeout(() => clearNotice(notice.seq), SHOWN_MS);
    return () => window.clearTimeout(timer);
  }, [notice]);
  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-4 z-(--tk-z-modal) flex justify-center px-4">
      <div role="status" aria-live="polite">
        {notice !== null && !notice.failed ? (
          <p data-testid="app-notice" className="flex items-center gap-2 rounded-md border border-border bg-surface-raised px-3 py-2 text-sm text-fg shadow-pop">
            <Check size={16} strokeWidth={1.75} aria-hidden="true" className="shrink-0 text-muted" />
            {notice.text}
          </p>
        ) : null}
      </div>
      {notice !== null && notice.failed ? (
        <div role="alert" data-testid="app-notice-failed" className="pointer-events-auto flex max-w-(--tk-content-width) items-start gap-2 rounded-md border border-danger bg-danger-soft px-3 py-2 text-sm text-fg shadow-pop">
          <AlertTriangle size={16} strokeWidth={1.75} aria-hidden="true" className="mt-0.5 shrink-0 text-danger" />
          <p className="min-w-0 flex-1">{notice.text}</p>
          <button type="button" aria-label={t.editor.frame.dismiss} title={t.editor.frame.dismiss} className="shrink-0 rounded-md p-0.5 text-muted hover:bg-surface-hover" onClick={() => clearNotice(notice.seq)}>
            <X size={14} strokeWidth={1.75} aria-hidden="true" />
          </button>
        </div>
      ) : null}
    </div>
  );
}
