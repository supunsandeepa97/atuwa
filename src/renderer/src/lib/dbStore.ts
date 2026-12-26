// The window's side of databases: hooks that load a database and a view's rows, and reload them
// when the main process says something changed (database.changed, tree.changed for titles).
import { useCallback, useEffect, useRef, useState } from 'react';
import type { DatabaseBundle, QueryResult } from '../../../data/dbtypes.ts';
import { call, onEvent } from './bridge.ts';

/** Which view each database showed last in this window session (tab switches, restarts of the view). */
const activeViews = new Map<string, string>();
export function rememberView(databaseId: string, viewId: string): void {
  activeViews.set(databaseId, viewId);
}
export function rememberedView(databaseId: string): string | undefined {
  return activeViews.get(databaseId);
}

export type Loadable<T> = { kind: 'loading' } | { kind: 'error'; message: string } | { kind: 'ready'; value: T };

/** Increments whenever the database's rows, values, properties or views change anywhere. */
export function useDatabaseVersion(databaseId: string): number {
  const [version, setVersion] = useState(0);
  useEffect(() => {
    const offDb = onEvent('database.changed', (e) => {
      if (e.databaseIds.includes(databaseId)) setVersion((v) => v + 1);
    });
    const offTree = onEvent('tree.changed', (e) => {
      if (e.pageIds.includes(databaseId)) setVersion((v) => v + 1);
    });
    return () => {
      offDb();
      offTree();
    };
  }, [databaseId]);
  return version;
}

export function useDatabase(databaseId: string): { state: Loadable<DatabaseBundle>; version: number; reload: () => void } {
  const version = useDatabaseVersion(databaseId);
  const [nudge, setNudge] = useState(0);
  const [state, setState] = useState<Loadable<DatabaseBundle>>({ kind: 'loading' });
  useEffect(() => {
    let alive = true;
    call('database.get', { databaseId })
      .then((value) => {
        if (alive) setState({ kind: 'ready', value });
      })
      .catch((err: unknown) => {
        if (alive) setState({ kind: 'error', message: err instanceof Error ? err.message : String(err) });
      });
    return () => {
      alive = false;
    };
  }, [databaseId, version, nudge]);
  const reload = useCallback(() => setNudge((n) => n + 1), []);
  return { state, version: version + nudge, reload };
}

/** A view's rows. Keeps showing the last answer while a new one loads (no flicker after each edit). */
export function useViewRows(viewId: string | null, version: number, search: string, limit: number): { result: QueryResult | null; error: string | null; refresh: () => void } {
  const [result, setResult] = useState<QueryResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [nudge, setNudge] = useState(0);
  const seq = useRef(0);
  useEffect(() => {
    if (viewId === null) return undefined;
    const mine = ++seq.current;
    let alive = true;
    call('view.query', { viewId, search, limit })
      .then((r) => {
        if (alive && mine === seq.current) {
          setResult(r);
          setError(null);
        }
      })
      .catch((err: unknown) => {
        if (alive && mine === seq.current) setError(err instanceof Error ? err.message : String(err));
      });
    return () => {
      alive = false;
    };
  }, [viewId, version, search, limit, nudge]);
  const refresh = useCallback(() => setNudge((n) => n + 1), []);
  return { result, error, refresh };
}
