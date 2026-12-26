// The toolbar's "Properties" panel: which properties this view shows, and the deleted ones, which
// come back with their values.
import { useEffect, useState } from 'react';
import { Undo2 } from 'lucide-react';
import type { Property, View } from '../../../../data/dbtypes.ts';
import { call } from '../../lib/bridge.ts';
import { t } from '../../strings/index.ts';
import { Popover } from './Popover.tsx';
import { TypeIcon } from './PropertyMenu.tsx';

const d = t.db;

export function PropertiesPanel({ anchor, view, properties, onClose }: { anchor: HTMLElement; view: View; properties: Property[]; onClose: () => void }) {
  const [deleted, setDeleted] = useState<Property[]>([]);
  const [error, setError] = useState<string | null>(null);
  const attempt = (job: Promise<unknown>): void => {
    job.then(
      () => setError(null),
      (err: unknown) => setError(err instanceof Error ? err.message : String(err)),
    );
  };
  useEffect(() => {
    let alive = true;
    attempt(call('property.listDeleted', { databaseId: view.databaseId }).then((list) => alive && setDeleted(list.filter((p) => p.dataSourceId === view.dataSourceId))));
    return () => {
      alive = false;
    };
  }, [view.databaseId, view.dataSourceId, properties]);

  const columns = view.config.columns.flatMap((c) => {
    const prop = properties.find((p) => p.id === c.propertyId);
    return prop ? [{ prop, visible: c.visible }] : [];
  });
  const show = (id: string, visible: boolean): void =>
    attempt(call('view.update', { viewId: view.id, config: { columns: view.config.columns.map((c) => (c.propertyId === id ? { ...c, visible } : c)) } }));

  return (
    <Popover anchor={anchor} label={d.toolbar.properties} onClose={onClose} testId="properties-panel" width={300}>
      <p className="px-2 pt-1 pb-1 text-xs text-muted">{d.property.shownHere}</p>
      {columns.map(({ prop, visible }) => (
        <label key={prop.id} className="flex h-8 shrink-0 items-center gap-2 rounded-md px-2 text-sm text-fg hover:bg-surface-hover">
          <input
            type="checkbox"
            data-testid="property-visible"
            data-prop-id={prop.id}
            checked={visible || prop.type === 'title'}
            disabled={prop.type === 'title'}
            onChange={(e) => show(prop.id, e.target.checked)}
          />
          <TypeIcon type={prop.type} />
          <span className="min-w-0 flex-1 truncate">{prop.name}</span>
        </label>
      ))}
      {deleted.length > 0 ? (
        <>
          <p className="mt-1 border-t border-border px-2 pt-2 pb-1 text-xs text-muted">{d.property.deleted}</p>
          {deleted.map((prop) => (
            <div key={prop.id} className="flex h-8 shrink-0 items-center gap-2 px-2 text-sm text-muted">
              <TypeIcon type={prop.type} />
              <span className="min-w-0 flex-1 truncate">{prop.name}</span>
              <button
                type="button"
                data-testid="property-restore"
                aria-label={d.property.restore(prop.name)}
                className="flex h-7 items-center gap-1 rounded-md px-2 text-sm text-fg hover:bg-surface-hover"
                onClick={() => attempt(call('property.restore', { propertyId: prop.id }))}
              >
                <Undo2 size={14} strokeWidth={1.75} aria-hidden="true" />
                {d.property.restoreShort}
              </button>
            </div>
          ))}
        </>
      ) : null}
      {error !== null ? (
        <p role="alert" className="px-2 py-1 text-xs text-danger">
          {error}
        </p>
      ) : null}
    </Popover>
  );
}
