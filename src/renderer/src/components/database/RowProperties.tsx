// A row's properties, shown under its title on its own page (S22): one line per property with the
// same cell editors as the table. The title is edited by the page's own title box, so it is left out.
import { useEffect, useState } from 'react';
import { Plus } from 'lucide-react';
import type { DatabaseBundle, Property, RowData, View } from '../../../../data/dbtypes.ts';
import { call } from '../../lib/bridge.ts';
import { useDatabaseVersion } from '../../lib/dbStore.ts';
import { t } from '../../strings/index.ts';
import { Cell } from './cells.tsx';
import { AddPropertyPanel, TypeIcon } from './PropertyMenu.tsx';

const d = t.db;

interface Loaded {
  row: RowData;
  databaseId: string;
  dataSourceId: string;
  properties: Property[];
  databaseTitle: string;
}

export function RowProperties({ pageId, databaseId, readOnly }: { pageId: string; databaseId: string; readOnly: boolean }) {
  const version = useDatabaseVersion(databaseId);
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [view, setView] = useState<View | null>(null);
  const [addAnchor, setAddAnchor] = useState<HTMLElement | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    const failed = (err: unknown): void => {
      if (alive) setError(err instanceof Error ? err.message : String(err));
    };
    void call('row.get', { pageId })
      .then((r) => {
        if (!alive) return;
        setLoaded(r);
        setError(null);
      })
      .catch(failed);
    void call('database.get', { databaseId })
      .then((b: DatabaseBundle) => {
        if (alive) setView(b.views[0] ?? null);
      })
      .catch(failed);
    return () => {
      alive = false;
    };
  }, [pageId, databaseId, version]);

  const problem =
    error === null ? null : (
      <p role="alert" data-testid="row-properties-error" className="py-1 text-sm text-danger">
        {d.rowPage.loadFailed} {error}
      </p>
    );
  if (loaded === null && problem !== null) return problem;
  if (loaded === null) return <div className="min-h-8" aria-busy="true" />;
  const props = loaded.properties.filter((p) => p.type !== 'title');
  return (
    <div role="group" aria-label={d.rowPage.label} data-testid="row-properties" data-db-root="" className="mb-4 flex flex-col">
      {problem}
      {props.map((p) => (
        <div key={p.id} className="flex min-h-(--tk-control-md) items-start gap-1" data-testid="row-property" data-prop-id={p.id}>
          <span className="flex h-(--tk-control-md) w-40 shrink-0 items-center gap-1.5 px-1 text-sm text-muted">
            <TypeIcon type={p.type} />
            <span className="truncate">{p.name}</span>
          </span>
          <Cell
            prop={p}
            row={loaded.row}
            layout="page"
            tabIndex={0}
            readOnly={readOnly}
            className="min-w-0 flex-1 text-sm"
            testId="row-cell"
            onSave={async (value) => {
              const { row } = await call('row.setValue', { pageId, propertyId: p.id, value });
              setLoaded((l) => (l ? { ...l, row } : l));
            }}
          />
        </div>
      ))}
      {readOnly || view === null ? null : (
        <button
          type="button"
          data-testid="row-add-property"
          className="mt-1 flex h-(--tk-control-sm) w-fit items-center gap-1 rounded-md px-1 text-sm text-faint hover:bg-surface-hover"
          onClick={(e) => setAddAnchor(e.currentTarget)}
        >
          <Plus size={14} strokeWidth={1.75} aria-hidden="true" />
          {d.rowPage.addProperty}
        </button>
      )}
      {addAnchor !== null && view !== null ? <AddPropertyPanel anchor={addAnchor} view={view} afterPropertyId={null} onClose={() => setAddAnchor(null)} /> : null}
      <div className="mt-2 border-b border-border" />
    </div>
  );
}
