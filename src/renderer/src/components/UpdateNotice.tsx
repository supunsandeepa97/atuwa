// "Atuwa 0.3.1 is out", at the foot of the sidebar. Hidden for that version once dismissed.
import { useEffect, useState } from 'react';
import { Download, X } from 'lucide-react';
import { call, onEvent } from '../lib/bridge.ts';
import { t } from '../strings/index.ts';

const DISMISSED = 'updates.dismissed';

export function UpdateNotice() {
  const s = t.exchange.update;
  const [version, setVersion] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    const load = (): void => {
      Promise.all([call('update.status'), call('settings.get', { key: DISMISSED, fallback: null })])
        .then(([status, dismissed]) => {
          if (alive) setVersion(status.version === dismissed ? null : status.version);
        })
        .catch(() => undefined);
    };
    load();
    const off = onEvent('update.changed', load);
    return () => {
      alive = false;
      off();
    };
  }, []);
  if (version === null) return null;
  return (
    <div role="status" data-testid="update-notice" className="mb-1 flex items-center gap-1 rounded-md bg-selected px-2 py-1 text-sm text-fg">
      <button type="button" data-testid="update-open" title={s.get} className="flex min-w-0 flex-1 items-center gap-2 text-start" onClick={() => void call('update.open').catch(() => undefined)}>
        <Download size={16} strokeWidth={1.75} aria-hidden="true" className="shrink-0" />
        <span className="min-w-0 flex-1">
          {s.out(version)}
          <span className="block text-xs text-muted">{s.get}</span>
        </span>
      </button>
      <button
        type="button"
        data-testid="update-dismiss"
        aria-label={s.dismiss}
        title={s.dismiss}
        className="flex size-(--tk-hit-target-min) shrink-0 items-center justify-center rounded-sm text-muted hover:bg-surface-hover"
        onClick={() => {
          setVersion(null);
          void call('settings.set', { key: DISMISSED, value: version }).catch(() => undefined);
        }}
      >
        <X size={14} strokeWidth={1.75} aria-hidden="true" />
      </button>
    </div>
  );
}
