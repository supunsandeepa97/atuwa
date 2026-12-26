// A database drawn in the window: its view tabs, toolbar, filter chips and the active view.
// Used by the full-page database (DatabasePage) and by the inline database block in a page body.
// The root carries data-db-root: the page's key guard leaves keys typed in here alone.
import { useCallback, useEffect, useId, useState } from 'react';
import { ArrowUpRight } from 'lucide-react';
import type { DatabaseBundle, View } from '../../../../data/dbtypes.ts';
import { call } from '../../lib/bridge.ts';
import { rememberView, rememberedView, useDatabase, useViewRows } from '../../lib/dbStore.ts';
import { openPage } from '../../state/app.ts';
import { t } from '../../strings/index.ts';
import { TableView } from './TableView.tsx';
import { FilterChips, Toolbar, ViewTabs } from './ViewBar.tsx';

const d = t.db;

export interface DatabaseViewProps {
  databaseId: string;
  mode: 'page' | 'inline';
  /** A trashed or locked page: draw, but no editing. */
  readOnly?: boolean;
}

export function DatabaseView({ databaseId, mode, readOnly = false }: DatabaseViewProps) {
  const { state, version } = useDatabase(databaseId);
  if (state.kind === 'loading') return <div className="h-24" aria-busy="true" data-testid="db-loading" />;
  if (state.kind === 'error') {
    return (
      <div role="alert" className="py-2 text-sm text-danger" data-testid="db-error">
        {d.loadFailed} {state.message}
      </div>
    );
  }
  return <LoadedDatabase bundle={state.value} version={version} mode={mode} readOnly={readOnly || state.value.database.trashedAt !== null} />;
}

function LoadedDatabase({ bundle, version, mode, readOnly }: { bundle: DatabaseBundle; version: number; mode: 'page' | 'inline'; readOnly: boolean }) {
  const db = bundle.database;
  const [viewId, setViewId] = useState<string>(() => {
    const remembered = rememberedView(db.id);
    return bundle.views.some((v) => v.id === remembered) ? remembered! : bundle.views[0]!.id;
  });
  const view: View = bundle.views.find((v) => v.id === viewId) ?? bundle.views[0]!;
  const [search, setSearch] = useState('');
  const [extra, setExtra] = useState(0);
  const limit = view.config.loadLimit + extra;
  const { result, error: queryError } = useViewRows(view.id, version, search, limit);
  const [failure, setFailure] = useState<string | null>(null);
  const panelId = useId();
  const [focusRow, setFocusRow] = useState<string | null>(null);
  const [pinnedRow, setPinnedRow] = useState<string | null>(null);
  const [filterRequest, setFilterRequest] = useState<{ propertyId: string; seq: number } | null>(null);
  const properties = bundle.properties.filter((p) => p.dataSourceId === view.dataSourceId);
  const title = db.title === '' ? d.untitledDatabase : db.title;

  useEffect(() => {
    if (view.id !== viewId) setViewId(view.id); // the active view was deleted elsewhere
    rememberView(db.id, view.id);
  }, [db.id, view.id, viewId]);

  const pick = (id: string): void => {
    setViewId(id);
    setExtra(0);
    setSearch('');
  };

  const newRow = async (): Promise<void> => {
    let row;
    try {
      ({ row } = await call('row.create', { dataSourceId: view.dataSourceId, viewId: view.id }));
      setFailure(null);
    } catch (err) {
      setFailure(err instanceof Error ? err.message : String(err));
      return;
    }
    setPinnedRow(row.id);
    setFocusRow(row.id);
    // a row added past the load limit must still be on screen
    if (result && result.rows.length >= limit) setExtra((x) => x + 1);
  };
  const onFocused = useCallback(() => setFocusRow(null), []);

  return (
    <section
      aria-label={d.landmark(title)}
      data-db-root=""
      data-testid={mode === 'inline' ? 'inline-database' : 'database-view'}
      data-database-id={db.id}
      data-view-id={view.id}
      className="flex min-w-0 flex-col"
      contentEditable={false}
      suppressContentEditableWarning
    >
      {mode === 'inline' ? (
        <div className="flex items-center gap-2 pb-1">
          <button
            type="button"
            data-testid="inline-db-title"
            className="min-w-0 truncate rounded-md px-1 text-left text-xl font-semibold text-fg hover:bg-surface-hover"
            title={d.openFull}
            onClick={() => void openPage(db.id)}
          >
            {title}
          </button>
          <button
            type="button"
            aria-label={d.openFull}
            title={d.openFull}
            data-testid="inline-db-open"
            className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-muted hover:bg-surface-hover"
            onClick={() => void openPage(db.id)}
          >
            <ArrowUpRight size={14} strokeWidth={1.75} aria-hidden="true" />
          </button>
        </div>
      ) : null}
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2 border-b border-border pb-1">
        <ViewTabs views={bundle.views} activeId={view.id} databaseId={db.id} panelId={panelId} readOnly={readOnly} onPick={pick} />
        {readOnly ? null : (
          <Toolbar view={view} properties={properties} search={search} onSearch={setSearch} onNew={() => void newRow()} filterRequest={filterRequest} onError={setFailure} />
        )}
      </div>
      <FilterChips view={view} properties={properties} readOnly={readOnly} />
      {(failure ?? queryError) !== null ? (
        <p role="alert" data-testid="db-failure" className="my-1 rounded-md border border-danger bg-danger-soft px-2 py-1 text-sm text-fg">
          {d.errors.generic} {failure ?? queryError}
        </p>
      ) : null}
      <div id={panelId} role="tabpanel" aria-label={view.name === '' ? d.tabs.untitled : view.name}>
      <TableView
        view={view}
        properties={properties}
        result={result}
        title={title}
        readOnly={readOnly}
        onShowMore={() => setExtra((x) => x + view.config.loadLimit)}
        onNewRow={newRow}
        onFilterBy={(propertyId) => setFilterRequest((r) => ({ propertyId, seq: (r?.seq ?? 0) + 1 }))}
        onClearFilter={() => {
          call('view.update', { viewId: view.id, config: { filter: null } }).then(
            () => setFailure(null),
            (err: unknown) => setFailure(err instanceof Error ? err.message : String(err)),
          );
        }}
        focusRow={focusRow}
        onFocused={onFocused}
        pinnedRow={pinnedRow}
        onUnpin={() => setPinnedRow(null)}
      />
      </div>
      {result ? (
        <div role="status" className="px-1 pt-1 text-xs text-faint" data-testid="db-count">
          {d.rowsCount(result.rows.length, result.total)}
        </div>
      ) : null}
    </section>
  );
}
