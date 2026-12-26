// Views of a database: saved layouts with their own columns, filter, sorts and calculations.
// A view belongs to a database and shows one of its data sources. Its settings are one JSON
// object (views.config), always read through query.viewConfig, which fills defaults and drops
// anything that points at a property that is gone.
import type { Ctx } from './context.ts';
import { iso } from './context.ts';
import { tx } from './db.ts';
import { fail } from './errors.ts';
import { uuidv7 } from './ids.ts';
import { isOrderKey, keyBetween } from './order.ts';
import type { Changes } from './types.ts';
import { VIEW_LAYOUTS } from './dbtypes.ts';
import type { Property, QueryResult, View, ViewConfig, ViewLayout } from './dbtypes.ts';
import { getSource, listDeletedProperties, listProperties, loadRows } from './databases.ts';
import { runQuery, viewConfig } from './query.ts';

type Row = Record<string, any>;

function changesFor(databaseId: string): Changes {
  return { pages: [], bodies: [], trash: false, databases: [databaseId] };
}

function isLayout(value: unknown): value is ViewLayout {
  return typeof value === 'string' && (VIEW_LAYOUTS as readonly string[]).includes(value);
}

export function getViewRow(ctx: Ctx, viewId: string): Row {
  const r = ctx.db.prepare('select * from views where id = ?').get<Row>(viewId);
  if (!r) fail('not_found', 'That view does not exist.', { viewId });
  return r;
}

export function rowToView(r: Row, properties: Property[]): View {
  const own = properties.filter((p) => p.dataSourceId === r.data_source_id);
  return {
    id: r.id,
    databaseId: r.database_id,
    dataSourceId: r.data_source_id,
    name: r.name,
    layout: r.layout,
    position: r.position,
    config: viewConfig(JSON.parse(r.config), r.layout, own),
  };
}

export function listViews(ctx: Ctx, databaseId: string, properties: Property[]): View[] {
  return ctx.db
    .prepare('select * from views where database_id = ? order by position, id')
    .all<Row>(databaseId)
    .map((r) => rowToView(r, properties));
}

export function getView(ctx: Ctx, viewId: string): View {
  const r = getViewRow(ctx, viewId);
  return rowToView(r, listProperties(ctx, r.data_source_id));
}

function databaseOpen(ctx: Ctx, databaseId: string): void {
  const p = ctx.db.prepare('select trashed_at, kind from pages where id = ?').get<Row>(databaseId);
  if (!p || p.kind !== 'database') fail('not_found', 'That database does not exist.', { databaseId });
  if (p.trashed_at !== null) fail('in_trash', 'That database is in the trash.', { databaseId });
}

/** Inserts a view row. Used by createDatabase (inside its transaction) and by createView. */
export function createViewRow(
  ctx: Ctx,
  input: { databaseId: string; dataSourceId: string; layout: ViewLayout; name: string; position: string; config: Record<string, unknown> },
): string {
  const id = uuidv7();
  const now = iso(ctx);
  ctx.db
    .prepare('insert into views (id, database_id, data_source_id, name, layout, position, config, created_at, updated_at) values (?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(id, input.databaseId, input.dataSourceId, input.name, input.layout, input.position, JSON.stringify(input.config), now, now);
  return id;
}

function checkName(name: unknown): string {
  if (typeof name !== 'string') fail('invalid', 'A view name must be text.');
  const trimmed = name.trim();
  if (trimmed.length > 200) fail('invalid', 'A view name can be up to 200 characters.');
  return trimmed;
}

/**
 * A new view after `afterViewId` (or at the end). With copyFromViewId it starts as a copy of
 * that view's settings (duplicate view); otherwise with the defaults for its layout.
 */
export function createView(
  ctx: Ctx,
  input: { databaseId: string; layout: ViewLayout; name?: string; dataSourceId?: string; afterViewId?: string | null; copyFromViewId?: string | null },
): { view: View; changes: Changes } {
  return tx(ctx.db, () => {
    databaseOpen(ctx, input.databaseId);
    if (!isLayout(input.layout)) fail('invalid', 'That is not a view layout.', { layout: String(input.layout) });
    let dataSourceId = input.dataSourceId;
    let config: Record<string, unknown> = {};
    if (input.copyFromViewId) {
      const src = getViewRow(ctx, input.copyFromViewId);
      if (src.database_id !== input.databaseId) fail('invalid', 'That view belongs to another database.');
      config = JSON.parse(src.config);
      dataSourceId ??= src.data_source_id;
    }
    if (!dataSourceId) {
      const first = ctx.db.prepare('select id from data_sources where database_id = ? order by position, id limit 1').get<Row>(input.databaseId);
      if (!first) fail('not_found', 'That database has no data source.');
      dataSourceId = first.id as string;
    }
    const source = getSource(ctx, dataSourceId);
    // D0/D1: a view shows a data source of its own database (linked views of other databases come later)
    if (source.database_id !== input.databaseId) fail('invalid', 'That data source belongs to another database.');
    let position: string;
    if (input.afterViewId) {
      const after = getViewRow(ctx, input.afterViewId);
      const next = ctx.db.prepare('select position from views where database_id = ? and position > ? order by position, id limit 1').get<Row>(input.databaseId, after.position);
      position = keyBetween(after.position, next ? next.position : null);
    } else {
      const last = ctx.db.prepare('select position from views where database_id = ? order by position desc, id desc limit 1').get<Row>(input.databaseId);
      position = keyBetween(last ? last.position : null, null);
    }
    const name = checkName(input.name ?? '');
    const id = createViewRow(ctx, { databaseId: input.databaseId, dataSourceId, layout: input.layout, name, position, config });
    return { view: getView(ctx, id), changes: changesFor(input.databaseId) };
  });
}

/**
 * Changes a view. `config` is a PATCH: only the fields given replace the stored ones (columns,
 * filter, sorts ... each as a whole). The result is cleaned by viewConfig before it is stored.
 */
export function updateView(
  ctx: Ctx,
  input: { viewId: string; name?: string; layout?: ViewLayout; config?: Partial<ViewConfig> },
): { view: View; changes: Changes } {
  return tx(ctx.db, () => {
    const r = getViewRow(ctx, input.viewId);
    databaseOpen(ctx, r.database_id);
    const now = iso(ctx);
    if (input.name !== undefined) ctx.db.prepare('update views set name = ?, updated_at = ? where id = ?').run(checkName(input.name), now, r.id);
    let layout: ViewLayout = r.layout;
    if (input.layout !== undefined) {
      if (!isLayout(input.layout)) fail('invalid', 'That is not a view layout.', { layout: String(input.layout) });
      layout = input.layout;
      ctx.db.prepare('update views set layout = ?, updated_at = ? where id = ?').run(layout, now, r.id);
    }
    if (input.config !== undefined) {
      if (typeof input.config !== 'object' || input.config === null || Array.isArray(input.config)) fail('invalid', 'View settings must be an object.');
      const stored = JSON.parse(r.config) as Record<string, unknown>;
      const merged: Record<string, unknown> = { ...stored, ...input.config };
      // Properties in the bin keep their place in the view (width, sort, filter, total) until they
      // are back or gone for good. The window does not know them, so a column list from it lacks them.
      const binned = listDeletedProperties(ctx, { databaseId: r.database_id }).filter((p) => p.dataSourceId === r.data_source_id);
      const inBin = new Set(binned.map((p) => p.id));
      if (Array.isArray(input.config.columns) && Array.isArray(stored.columns)) {
        merged.columns = [...input.config.columns, ...(stored.columns as { propertyId?: string }[]).filter((c) => inBin.has(c?.propertyId ?? ''))];
      }
      const clean = viewConfig(merged, layout, [...listProperties(ctx, r.data_source_id), ...binned]);
      ctx.db.prepare('update views set config = ?, updated_at = ? where id = ?').run(JSON.stringify(clean), now, r.id);
    }
    return { view: getView(ctx, r.id), changes: changesFor(r.database_id) };
  });
}

/** Deletes a view. The last view of a database cannot be deleted. */
export function deleteView(ctx: Ctx, input: { viewId: string }): { changes: Changes } {
  return tx(ctx.db, () => {
    const r = getViewRow(ctx, input.viewId);
    databaseOpen(ctx, r.database_id);
    const count = ctx.db.prepare('select count(*) as c from views where database_id = ?').get<{ c: number }>(r.database_id)!.c;
    if (count <= 1) fail('invalid', 'A database needs at least one view.');
    ctx.db.prepare('delete from views where id = ?').run(r.id);
    return { changes: changesFor(r.database_id) };
  });
}

export function moveView(ctx: Ctx, input: { viewId: string; position: string }): { view: View; changes: Changes } {
  return tx(ctx.db, () => {
    const r = getViewRow(ctx, input.viewId);
    databaseOpen(ctx, r.database_id);
    if (!isOrderKey(input.position)) fail('invalid', 'That is not a valid position.');
    ctx.db.prepare('update views set position = ?, updated_at = ? where id = ?').run(input.position, iso(ctx), r.id);
    return { view: getView(ctx, r.id), changes: changesFor(r.database_id) };
  });
}

/**
 * The rows a view shows: filtered, searched (title and values, case and accents ignored), sorted,
 * cut to `limit` (default: the view's load limit; 0 = all), with the footer calculations over every
 * matching row. Works on a trashed database too (read-only display).
 */
export function queryView(ctx: Ctx, input: { viewId: string; search?: string; limit?: number }): QueryResult {
  const r = getViewRow(ctx, input.viewId);
  const props = listProperties(ctx, r.data_source_id);
  const config = viewConfig(JSON.parse(r.config), r.layout, props);
  const limit = input.limit === undefined ? undefined : Math.max(0, Math.floor(Number(input.limit) || 0));
  return runQuery(loadRows(ctx, r.data_source_id), props, config, { search: input.search ?? '', now: ctx.now(), limit });
}
