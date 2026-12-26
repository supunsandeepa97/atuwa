// Databases: create a database (full page or inline), its properties, its rows and their values.
// A database is a page (kind 'database'); a row is a page under it with data_source_id set.
// Views live in views.ts. The pure rules (value shapes, filters, sorts) live in propertyTypes.ts
// and query.ts; this module is the SQL around them.
import type { Ctx } from './context.ts';
import { iso } from './context.ts';
import { tx } from './db.ts';
import { fail } from './errors.ts';
import { uuidv7 } from './ids.ts';
import { isOrderKey, keyBetween, keysBetween } from './order.ts';
import { bumpRevision, getRow as getPageRow } from './pages.ts';
import type { Changes } from './types.ts';
import { COMPUTED_TYPES, PROPERTY_TYPES } from './dbtypes.ts';
import type { Database, DatabaseBundle, DataSource, Property, PropertyType, RowData, View, ViewLayout } from './dbtypes.ts';
import { convertValues, countLost, nextColour, defaultConfig, normaliseConfig, normaliseValue } from './propertyTypes.ts';
import { defaultsFromFilter, viewConfig } from './query.ts';
import { createViewRow, listViews, getViewRow } from './views.ts';

type Row = Record<string, any>;

export function emptyChanges(): Changes {
  return { pages: [], bodies: [], trash: false, databases: [] };
}

function touchDb(changes: Changes, databaseId: string): void {
  const list = changes.databases ?? (changes.databases = []);
  if (!list.includes(databaseId)) list.push(databaseId);
}

function checkPosition(position: unknown): string {
  if (!isOrderKey(position)) fail('invalid', 'That is not a valid position.', { position: String(position) });
  return position;
}

function isPropertyType(value: unknown): value is PropertyType {
  return typeof value === 'string' && (PROPERTY_TYPES as readonly string[]).includes(value);
}

// ---------- reading ----------

export function rowToProperty(r: Row): Property {
  return {
    id: r.id,
    dataSourceId: r.data_source_id,
    name: r.name,
    type: r.type,
    config: JSON.parse(r.config),
    description: r.description,
    position: r.position,
    deletedAt: r.deleted_at ?? null,
  };
}

function rowToSource(r: Row): DataSource {
  return { id: r.id, databaseId: r.database_id, title: r.title, position: r.position };
}

/** The database row joined with its page. Throws not_found for a page that is not a database. */
function loadDatabase(ctx: Ctx, databaseId: string): Row {
  const r = ctx.db
    .prepare(
      `select p.id, p.title, p.icon_emoji, p.parent_id, p.trashed_at, d.is_inline, d.description, d.is_locked
       from databases d join pages p on p.id = d.page_id where d.page_id = ?`,
    )
    .get<Row>(databaseId);
  if (!r) fail('not_found', 'That database does not exist.', { databaseId });
  return r;
}

function toDatabase(r: Row): Database {
  return {
    id: r.id,
    title: r.title,
    iconEmoji: r.icon_emoji ?? null,
    parentId: r.parent_id ?? null,
    isInline: r.is_inline === 1,
    description: r.description,
    isLocked: r.is_locked === 1,
    trashedAt: r.trashed_at ?? null,
  };
}

export function getSource(ctx: Ctx, dataSourceId: string): Row {
  const r = ctx.db.prepare('select * from data_sources where id = ?').get<Row>(dataSourceId);
  if (!r) fail('not_found', 'That data source does not exist.', { dataSourceId });
  return r;
}

export function getProperty(ctx: Ctx, propertyId: string): Property {
  const r = ctx.db.prepare('select * from properties where id = ?').get<Row>(propertyId);
  if (!r) fail('not_found', 'That property does not exist.', { propertyId });
  return rowToProperty(r);
}

/** Live properties of a data source (not in the bin), in position order. */
export function listProperties(ctx: Ctx, dataSourceId: string): Property[] {
  return ctx.db
    .prepare('select * from properties where data_source_id = ? and deleted_at is null order by position, id')
    .all<Row>(dataSourceId)
    .map(rowToProperty);
}

export function getBundle(ctx: Ctx, databaseId: string): DatabaseBundle {
  const database = toDatabase(loadDatabase(ctx, databaseId));
  const dataSources = ctx.db
    .prepare('select * from data_sources where database_id = ? order by position, id')
    .all<Row>(databaseId)
    .map(rowToSource);
  const properties: Property[] = [];
  for (const s of dataSources) properties.push(...listProperties(ctx, s.id));
  const views: View[] = listViews(ctx, databaseId, properties);
  return { database, dataSources, properties, views };
}

/** The database a data source belongs to, refusing a trashed one (no writes into the trash). */
function writableSource(ctx: Ctx, dataSourceId: string): { source: Row; databaseId: string } {
  const source = getSource(ctx, dataSourceId);
  const db = loadDatabase(ctx, source.database_id);
  if (db.trashed_at !== null) fail('in_trash', 'That database is in the trash.', { databaseId: db.id });
  return { source, databaseId: db.id };
}

// ---------- create a database ----------

export interface CreateDatabaseInput {
  /** The page it sits in, or null for the top level. */
  parentId: string | null;
  /** Inline: shown inside the parent's body by a child_database block. Full page: a page of its own. */
  inline: boolean;
  /**
   * Inline only: the block to put it after (same parent block). Absent, or not stored on that page
   * (the editor's last empty line is never saved): the end of the page.
   */
  afterBlockId?: string | null;
  title?: string;
  /**
   * Turn this existing page into a full-page database instead of making a new page (the "Database"
   * choice on an empty new page). Only an empty page can be turned: no blocks, nothing under it.
   * parentId and inline are then ignored; the page keeps its place, title and icon.
   */
  fromPageId?: string | null;
  /** Names for the starting properties and view, from the window's strings. */
  names?: { title?: string; tags?: string; view?: string };
}

export function createDatabase(ctx: Ctx, input: CreateDatabaseInput): { bundle: DatabaseBundle; changes: Changes } {
  return tx(ctx.db, () => {
    if (input.fromPageId) return turnIntoDatabase(ctx, input.fromPageId, input.names);
    const parentId = input.parentId ?? null;
    const inline = input.inline === true;
    if (inline && parentId === null) fail('invalid', 'An inline database needs a page to sit in.');
    if (input.title !== undefined && typeof input.title !== 'string') fail('invalid', 'The title must be text.');
    if (parentId !== null) {
      const parent = getPageRow(ctx, parentId);
      if (parent.trashed_at !== null) fail('target_trashed', 'That page is in the trash.', { pageId: parentId });
      if (parent.kind === 'database') fail('invalid', 'A database cannot sit inside another database.', { pageId: parentId });
      if (parent.data_source_id !== null && inline) {
        // allowed: a row's own body may hold an inline database (it is a page like any other)
      }
    }
    const now = iso(ctx);
    const id = uuidv7();
    const last = ctx.db
      .prepare('select position from pages where parent_id is ? and data_source_id is null order by position desc, id desc limit 1')
      .get<{ position: string }>(parentId);
    ctx.db
      .prepare('insert into pages (id, parent_id, title, position, created_at, updated_at) values (?, ?, ?, ?, ?, ?)')
      .run(id, parentId, input.title ?? '', keyBetween(last ? last.position : null, null), now, now);
    ctx.db.prepare('insert into databases (page_id, is_inline, created_at, updated_at) values (?, ?, ?, ?)').run(id, inline ? 1 : 0, now, now);

    const sourceId = uuidv7();
    ctx.db
      .prepare('insert into data_sources (id, database_id, title, position, created_at, updated_at) values (?, ?, ?, ?, ?, ?)')
      .run(sourceId, id, '', keyBetween(null, null), now, now);
    const titleKey = keyBetween(null, null);
    insertProperty(ctx, sourceId, input.names?.title || 'Name', 'title', {}, titleKey, now);
    insertProperty(ctx, sourceId, input.names?.tags || 'Tags', 'multi_select', defaultConfig('multi_select'), keyBetween(titleKey, null), now);
    createViewRow(ctx, { databaseId: id, dataSourceId: sourceId, layout: 'table', name: input.names?.view || 'Table', position: keyBetween(null, null), config: {} });

    const changes = emptyChanges();
    changes.pages.push(id);
    touchDb(changes, id);
    if (parentId !== null) {
      const blockId = uuidv7();
      const type = inline ? 'child_database' : 'child_page';
      let parentBlock: string | null = null;
      let position: string;
      const after = input.afterBlockId ? ctx.db.prepare('select id, parent_block_id, position, type from blocks where id = ? and page_id = ?').get<Row>(input.afterBlockId, parentId) : undefined;
      if (after) {
        parentBlock = after.parent_block_id ?? null;
        const next = ctx.db
          .prepare('select position from blocks where page_id = ? and parent_block_id is ? and position > ? order by position, id limit 1')
          .get<{ position: string }>(parentId, parentBlock, after.position);
        position = keyBetween(after.position, next ? next.position : null);
      } else {
        const lastBlock = ctx.db
          .prepare('select position from blocks where page_id = ? and parent_block_id is null order by position desc, id desc limit 1')
          .get<{ position: string }>(parentId);
        position = keyBetween(lastBlock ? lastBlock.position : null, null);
      }
      ctx.db
        .prepare(
          `insert into blocks (id, page_id, parent_block_id, type, props, content, plain_text, ref_page_id, position, created_at, updated_at)
           values (?, ?, ?, ?, '{}', '[]', '', ?, ?, ?, ?)`,
        )
        .run(blockId, parentId, parentBlock, type, id, position, now, now);
      changes.bodies.push({ pageId: parentId, revision: bumpRevision(ctx, parentId), blockIds: [blockId] });
    }
    return { bundle: getBundle(ctx, id), changes };
  });
}

function turnIntoDatabase(ctx: Ctx, pageId: string, names: CreateDatabaseInput['names']): { bundle: DatabaseBundle; changes: Changes } {
  const page = getPageRow(ctx, pageId);
  if (page.trashed_at !== null) fail('in_trash', 'That page is in the trash.', { pageId });
  if (page.kind === 'database' || page.data_source_id !== null) fail('invalid', 'That page is already part of a database.', { pageId });
  const busy = ctx.db
    .prepare(`select (select count(*) from blocks where page_id = ? and not (type = 'paragraph' and content = '[]')) + (select count(*) from pages where parent_id = ?) as n`)
    .get<{ n: number }>(pageId, pageId)!.n;
  if (busy > 0) fail('invalid', 'Only an empty page can become a database.', { pageId });
  ctx.db.prepare('delete from blocks where page_id = ?').run(pageId); // empty lines only
  const now = iso(ctx);
  ctx.db.prepare('insert into databases (page_id, is_inline, created_at, updated_at) values (?, 0, ?, ?)').run(pageId, now, now);
  const sourceId = uuidv7();
  ctx.db
    .prepare('insert into data_sources (id, database_id, title, position, created_at, updated_at) values (?, ?, ?, ?, ?, ?)')
    .run(sourceId, pageId, '', keyBetween(null, null), now, now);
  const titleKey = keyBetween(null, null);
  insertProperty(ctx, sourceId, names?.title || 'Name', 'title', {}, titleKey, now);
  insertProperty(ctx, sourceId, names?.tags || 'Tags', 'multi_select', defaultConfig('multi_select'), keyBetween(titleKey, null), now);
  createViewRow(ctx, { databaseId: pageId, dataSourceId: sourceId, layout: 'table', name: names?.view || 'Table', position: keyBetween(null, null), config: {} });
  ctx.db.prepare('update pages set updated_at = ? where id = ?').run(now, pageId);
  const changes = emptyChanges();
  changes.pages.push(pageId);
  touchDb(changes, pageId);
  return { bundle: getBundle(ctx, pageId), changes };
}

export function updateDatabase(ctx: Ctx, input: { databaseId: string; description?: string; isLocked?: boolean }): { bundle: DatabaseBundle; changes: Changes } {
  return tx(ctx.db, () => {
    const db = loadDatabase(ctx, input.databaseId);
    if (db.trashed_at !== null) fail('in_trash', 'That database is in the trash.', { databaseId: db.id });
    const now = iso(ctx);
    if (input.description !== undefined) {
      if (typeof input.description !== 'string' || input.description.length > 2000) fail('invalid', 'The description must be text of up to 2,000 characters.');
      ctx.db.prepare('update databases set description = ?, updated_at = ? where page_id = ?').run(input.description, now, db.id);
    }
    if (input.isLocked !== undefined) {
      ctx.db.prepare('update databases set is_locked = ?, updated_at = ? where page_id = ?').run(input.isLocked ? 1 : 0, now, db.id);
    }
    const changes = emptyChanges();
    touchDb(changes, db.id);
    return { bundle: getBundle(ctx, db.id), changes };
  });
}

// ---------- properties ----------

function insertProperty(ctx: Ctx, sourceId: string, name: string, type: PropertyType, config: Record<string, unknown>, position: string, now: string): string {
  const id = uuidv7();
  ctx.db
    .prepare('insert into properties (id, data_source_id, name, type, config, position, created_at, updated_at) values (?, ?, ?, ?, ?, ?, ?, ?)')
    .run(id, sourceId, name, type, JSON.stringify(config), position, now, now);
  return id;
}

function checkName(ctx: Ctx, sourceId: string, name: unknown, exceptId: string | null): string {
  if (typeof name !== 'string') fail('invalid', 'A property name must be text.');
  const trimmed = name.trim();
  if (trimmed === '') fail('invalid', 'A property needs a name.');
  if (trimmed.length > 200) fail('invalid', 'A property name can be up to 200 characters.');
  const taken = ctx.db
    .prepare('select name from properties where data_source_id = ? and deleted_at is null and id <> ?')
    .all<{ name: string }>(sourceId, exceptId ?? '')
    .some((r) => r.name.toLowerCase() === trimmed.toLowerCase()); // not "collate nocase": that only knows A to Z
  if (taken) fail('invalid', `There is already a property called "${trimmed}".`, { name: trimmed });
  return trimmed;
}

/** A name not used yet: base, then "base 2", "base 3" ... */
export function freeName(ctx: Ctx, sourceId: string, base: string): string {
  const used = new Set(
    ctx.db
      .prepare('select name as n from properties where data_source_id = ? and deleted_at is null')
      .all<{ n: string }>(sourceId)
      .map((r) => r.n.toLowerCase()), // not SQL lower(): that only knows A to Z
  );
  if (!used.has(base.toLowerCase())) return base;
  for (let i = 2; ; i += 1) if (!used.has(`${base} ${i}`.toLowerCase())) return `${base} ${i}`;
}

export function createProperty(
  ctx: Ctx,
  input: { dataSourceId: string; type: PropertyType; name?: string; config?: unknown; afterPropertyId?: string | null; viewId?: string | null },
): { property: Property; changes: Changes } {
  return tx(ctx.db, () => {
    const { source, databaseId } = writableSource(ctx, input.dataSourceId);
    if (!isPropertyType(input.type) || input.type === 'title') fail('invalid', 'That is not a property type that can be added.', { type: String(input.type) });
    const name = checkName(ctx, source.id, input.name ?? freeName(ctx, source.id, defaultName(input.type)), null);
    const config = normaliseConfig(input.type, input.config ?? defaultConfig(input.type));
    let position: string;
    if (input.afterPropertyId) {
      const after = getProperty(ctx, input.afterPropertyId);
      if (after.dataSourceId !== source.id) fail('invalid', 'That property belongs to another database.');
      const next = ctx.db
        .prepare('select position from properties where data_source_id = ? and position > ? order by position, id limit 1')
        .get<{ position: string }>(source.id, after.position);
      position = keyBetween(after.position, next ? next.position : null);
    } else {
      const last = ctx.db.prepare('select position from properties where data_source_id = ? order by position desc, id desc limit 1').get<{ position: string }>(source.id);
      position = keyBetween(last ? last.position : null, null);
    }
    const now = iso(ctx);
    const id = insertProperty(ctx, source.id, name, input.type, config, position, now);
    if (input.type === 'unique_id') assignUniqueIds(ctx, id);
    if (input.viewId) showInView(ctx, input.viewId, id, input.afterPropertyId ?? null);
    const changes = emptyChanges();
    touchDb(changes, databaseId);
    return { property: getProperty(ctx, id), changes };
  });
}

/** English fallback names; the window normally passes its own. */
function defaultName(type: PropertyType): string {
  const names: Record<string, string> = {
    text: 'Text', number: 'Number', select: 'Select', multi_select: 'Tags', status: 'Status', date: 'Date', checkbox: 'Checkbox',
    url: 'URL', email: 'Email', phone: 'Phone', files: 'Files', created_time: 'Created time', last_edited_time: 'Last edited time', unique_id: 'ID',
  };
  return names[type] ?? 'Property';
}

/** Puts a property in a view's column list (visible), right after another column if given. */
function showInView(ctx: Ctx, viewId: string, propertyId: string, afterPropertyId: string | null): void {
  const v = getViewRow(ctx, viewId);
  const config = JSON.parse(v.config) as Record<string, unknown>;
  // the whole column list as the view shows it now (a new view stores none), without the new property
  const columns: { propertyId: string; visible: boolean }[] = viewConfig(config, v.layout, listProperties(ctx, v.data_source_id)).columns.filter(
    (c) => c.propertyId !== propertyId,
  );
  const at = afterPropertyId ? columns.findIndex((c) => c.propertyId === afterPropertyId) : -1;
  const entry = { propertyId, visible: true };
  if (at >= 0) columns.splice(at + 1, 0, entry);
  else columns.push(entry);
  ctx.db.prepare('update views set config = ?, updated_at = ? where id = ?').run(JSON.stringify({ ...config, columns }), iso(ctx), viewId);
}

/** Gives every row without a number one, in the order rows were created, and moves the counter on. */
function assignUniqueIds(ctx: Ctx, propertyId: string): void {
  const prop = getProperty(ctx, propertyId);
  let next = Number((prop.config as { next?: number }).next ?? 1);
  const rows = ctx.db
    .prepare(
      `select p.id from pages p where p.data_source_id = ?
         and not exists (select 1 from property_values v where v.page_id = p.id and v.property_id = ?)
       order by p.created_at, p.seq`,
    )
    .all<{ id: string }>(prop.dataSourceId, propertyId);
  const now = iso(ctx);
  const ins = ctx.db.prepare('insert into property_values (page_id, property_id, value, updated_at) values (?, ?, ?, ?)');
  for (const r of rows) {
    ins.run(r.id, propertyId, JSON.stringify(next), now);
    next += 1;
  }
  ctx.db.prepare('update properties set config = ?, updated_at = ? where id = ?').run(JSON.stringify({ ...prop.config, next }), now, propertyId);
}

export function updateProperty(
  ctx: Ctx,
  input: { propertyId: string; name?: string; config?: unknown; description?: string },
): { property: Property; changes: Changes } {
  return tx(ctx.db, () => {
    const prop = getProperty(ctx, input.propertyId);
    if (prop.deletedAt !== null) fail('invalid', 'That property is in the deleted properties.', { propertyId: prop.id });
    const { databaseId } = writableSource(ctx, prop.dataSourceId);
    const now = iso(ctx);
    if (input.name !== undefined) {
      const name = checkName(ctx, prop.dataSourceId, input.name, prop.id);
      ctx.db.prepare('update properties set name = ?, updated_at = ? where id = ?').run(name, now, prop.id);
    }
    if (input.description !== undefined) {
      if (typeof input.description !== 'string' || input.description.length > 2000) fail('invalid', 'The description must be text of up to 2,000 characters.');
      ctx.db.prepare('update properties set description = ?, updated_at = ? where id = ?').run(input.description, now, prop.id);
    }
    if (input.config !== undefined) {
      const config = normaliseConfig(prop.type, input.config);
      // values that pointed at options which are gone become empty (a removed option empties its cells)
      if (prop.type === 'select' || prop.type === 'status' || prop.type === 'multi_select') {
        const keep = new Set(((config as { options: { id: string }[] }).options ?? []).map((o) => o.id));
        for (const v of ctx.db.prepare('select page_id, value from property_values where property_id = ?').all<Row>(prop.id)) {
          const value = JSON.parse(v.value);
          if (prop.type === 'multi_select') {
            const kept = (value as string[]).filter((id) => keep.has(id));
            if (kept.length === 0) ctx.db.prepare('delete from property_values where page_id = ? and property_id = ?').run(v.page_id, prop.id);
            else if (kept.length !== (value as string[]).length) {
              ctx.db.prepare('update property_values set value = ?, updated_at = ? where page_id = ? and property_id = ?').run(JSON.stringify(kept), now, v.page_id, prop.id);
            }
          } else if (!keep.has(value as string)) {
            ctx.db.prepare('delete from property_values where page_id = ? and property_id = ?').run(v.page_id, prop.id);
          }
        }
      }
      ctx.db.prepare('update properties set config = ?, updated_at = ? where id = ?').run(JSON.stringify(config), now, prop.id);
    }
    const changes = emptyChanges();
    touchDb(changes, databaseId);
    return { property: getProperty(ctx, prop.id), changes };
  });
}

function columnValues(ctx: Ctx, prop: Property): Map<string, unknown> {
  const values = new Map<string, unknown>();
  if (prop.type === 'created_time' || prop.type === 'last_edited_time') {
    const col = prop.type === 'created_time' ? 'created_at' : 'updated_at';
    for (const r of ctx.db.prepare(`select id, ${col} as t from pages where data_source_id = ?`).all<Row>(prop.dataSourceId)) values.set(r.id, r.t);
  } else {
    for (const r of ctx.db.prepare('select page_id, value from property_values where property_id = ?').all<Row>(prop.id)) values.set(r.page_id, JSON.parse(r.value));
  }
  return values;
}

/** What a change of type would lose, asked before it is made. */
export function typeChangeLoss(ctx: Ctx, input: { propertyId: string; type: PropertyType }): { filled: number; lost: number } {
  const prop = getProperty(ctx, input.propertyId);
  if (!isPropertyType(input.type) || input.type === 'title') fail('invalid', 'That is not a type a property can change to.', { type: String(input.type) });
  return countLost({ type: prop.type, config: prop.config }, input.type, columnValues(ctx, prop));
}

/**
 * Adds one option to a select or multi-select, or gives the one that already has that name.
 * It works on the stored list, so two windows adding options never drop each other's.
 */
export function addOption(ctx: Ctx, input: { propertyId: string; name: string }): { property: Property; optionId: string; changes: Changes } {
  return tx(ctx.db, () => {
    const prop = getProperty(ctx, input.propertyId);
    if (prop.type !== 'select' && prop.type !== 'multi_select' && prop.type !== 'status') fail('invalid', 'That property has no options.');
    const have = (prop.config as { options: { id: string; name: string; colour: string }[] }).options;
    const name = String(input.name ?? '').trim();
    const same = have.find((o) => o.name.toLowerCase() === name.toLowerCase());
    if (same) return { property: prop, optionId: same.id, changes: emptyChanges() };
    const id = uuidv7();
    const res = updateProperty(ctx, { propertyId: prop.id, config: { ...prop.config, options: [...have, { id, name, colour: nextColour(have) }] } });
    return { ...res, optionId: id };
  });
}

/** Renames or recolours one option, working on the stored list (see addOption). */
export function updateOption(ctx: Ctx, input: { propertyId: string; optionId: string; name?: string; colour?: string }): { property: Property; changes: Changes } {
  return tx(ctx.db, () => {
    const prop = getProperty(ctx, input.propertyId);
    const have = ((prop.config as { options?: { id: string; name: string; colour: string }[] }).options ?? []);
    if (!have.some((o) => o.id === input.optionId)) fail('not_found', 'That option does not exist any more.', { optionId: String(input.optionId) });
    const options = have.map((o) => (o.id === input.optionId ? { ...o, name: input.name ?? o.name, colour: input.colour ?? o.colour } : o));
    return updateProperty(ctx, { propertyId: prop.id, config: { ...prop.config, options } });
  });
}

/** Rows that use an option: asked before it is deleted. */
export function optionUse(ctx: Ctx, input: { propertyId: string; optionId: string }): { rows: number } {
  const prop = getProperty(ctx, input.propertyId);
  let rows = 0;
  for (const value of columnValues(ctx, prop).values()) if (Array.isArray(value) ? value.includes(input.optionId) : value === input.optionId) rows += 1;
  return { rows };
}

/** Deletes one option; the cells that held it lose it. */
export function deleteOption(ctx: Ctx, input: { propertyId: string; optionId: string }): { property: Property; changes: Changes } {
  return tx(ctx.db, () => {
    const prop = getProperty(ctx, input.propertyId);
    const have = ((prop.config as { options?: { id: string }[] }).options ?? []);
    if (!have.some((o) => o.id === input.optionId)) return { property: prop, changes: emptyChanges() };
    return updateProperty(ctx, { propertyId: prop.id, config: { ...prop.config, options: have.filter((o) => o.id !== input.optionId) } });
  });
}

/**
 * Changes a property's type and converts every value (propertyTypes.convertValues). The title
 * property cannot change type, and no property can become a title.
 */
export function changePropertyType(ctx: Ctx, input: { propertyId: string; type: PropertyType }): { property: Property; changes: Changes } {
  return tx(ctx.db, () => {
    const prop = getProperty(ctx, input.propertyId);
    if (prop.deletedAt !== null) fail('invalid', 'That property is in the deleted properties.', { propertyId: prop.id });
    if (prop.type === 'title') fail('invalid', 'The title property cannot change type.');
    if (!isPropertyType(input.type) || input.type === 'title') fail('invalid', 'That is not a type a property can change to.', { type: String(input.type) });
    const { databaseId } = writableSource(ctx, prop.dataSourceId);
    if (input.type === prop.type) return { property: prop, changes: emptyChanges() };
    const now = iso(ctx);
    const values = columnValues(ctx, prop);
    const converted = convertValues({ type: prop.type, config: prop.config }, input.type, values);
    ctx.db.prepare('delete from property_values where property_id = ?').run(prop.id);
    const ins = ctx.db.prepare('insert into property_values (page_id, property_id, value, updated_at) values (?, ?, ?, ?)');
    if (!(COMPUTED_TYPES as readonly string[]).includes(input.type)) {
      for (const [pageId, value] of converted.values) if (value !== null && value !== undefined) ins.run(pageId, prop.id, JSON.stringify(value), now);
    }
    ctx.db.prepare('update properties set type = ?, config = ?, updated_at = ? where id = ?').run(input.type, JSON.stringify(converted.config), now, prop.id);
    if (input.type === 'unique_id') assignUniqueIds(ctx, prop.id);
    const changes = emptyChanges();
    touchDb(changes, databaseId);
    return { property: getProperty(ctx, prop.id), changes };
  });
}

export function moveProperty(ctx: Ctx, input: { propertyId: string; position: string }): { property: Property; changes: Changes } {
  return tx(ctx.db, () => {
    const prop = getProperty(ctx, input.propertyId);
    const { databaseId } = writableSource(ctx, prop.dataSourceId);
    ctx.db.prepare('update properties set position = ?, updated_at = ? where id = ?').run(checkPosition(input.position), iso(ctx), prop.id);
    const changes = emptyChanges();
    touchDb(changes, databaseId);
    return { property: getProperty(ctx, prop.id), changes };
  });
}

/** Puts a property in the bin. Its values stay, so restoring brings them back. The title property cannot be deleted. */
export function deleteProperty(ctx: Ctx, input: { propertyId: string }): { property: Property; changes: Changes } {
  return tx(ctx.db, () => {
    const prop = getProperty(ctx, input.propertyId);
    if (prop.type === 'title') fail('invalid', 'The title property cannot be deleted.');
    const { databaseId } = writableSource(ctx, prop.dataSourceId);
    if (prop.deletedAt === null) ctx.db.prepare('update properties set deleted_at = ?, updated_at = ? where id = ?').run(iso(ctx), iso(ctx), prop.id);
    const changes = emptyChanges();
    touchDb(changes, databaseId);
    return { property: getProperty(ctx, prop.id), changes };
  });
}

/** Brings a property back from the bin. If its name was taken meanwhile, it gets "name 2". */
export function restoreProperty(ctx: Ctx, input: { propertyId: string }): { property: Property; changes: Changes } {
  return tx(ctx.db, () => {
    const prop = getProperty(ctx, input.propertyId);
    const { databaseId } = writableSource(ctx, prop.dataSourceId);
    if (prop.deletedAt !== null) {
      const name = freeName(ctx, prop.dataSourceId, prop.name);
      ctx.db.prepare('update properties set deleted_at = null, name = ?, updated_at = ? where id = ?').run(name, iso(ctx), prop.id);
      if (prop.type === 'unique_id') assignUniqueIds(ctx, prop.id); // rows added while it was in the bin
    }
    const changes = emptyChanges();
    touchDb(changes, databaseId);
    return { property: getProperty(ctx, prop.id), changes };
  });
}

export function listDeletedProperties(ctx: Ctx, input: { databaseId: string }): Property[] {
  return ctx.db
    .prepare(
      `select pr.* from properties pr join data_sources s on s.id = pr.data_source_id
       where s.database_id = ? and pr.deleted_at is not null order by pr.deleted_at desc, pr.id`,
    )
    .all<Row>(input.databaseId)
    .map(rowToProperty);
}

/** Deletes a property in the bin for good, with all its values. */
export function deletePropertyForever(ctx: Ctx, input: { propertyId: string }): { changes: Changes } {
  return tx(ctx.db, () => {
    const prop = getProperty(ctx, input.propertyId);
    if (prop.deletedAt === null) fail('invalid', 'Only a property in the deleted properties can be removed for good.');
    const source = getSource(ctx, prop.dataSourceId);
    ctx.db.prepare('delete from properties where id = ?').run(prop.id); // values go by cascade
    const changes = emptyChanges();
    touchDb(changes, source.database_id);
    return { changes };
  });
}

// ---------- rows ----------

function rowById(ctx: Ctx, pageId: string): Row {
  const r = ctx.db.prepare('select * from pages where id = ?').get<Row>(pageId);
  if (!r) fail('not_found', 'That page does not exist.', { pageId });
  if (r.data_source_id === null) fail('invalid', 'That page is not a database row.', { pageId });
  return r;
}

/** Rows of a data source that are not in the trash, with their values (live properties only). */
export function loadRows(ctx: Ctx, dataSourceId: string): RowData[] {
  const rows = ctx.db
    .prepare('select id, title, icon_emoji, position, created_at, updated_at from pages where data_source_id = ? and trashed_at is null')
    .all<Row>(dataSourceId);
  const byId = new Map<string, RowData>();
  const out: RowData[] = rows.map((r) => {
    const row: RowData = { id: r.id, title: r.title, iconEmoji: r.icon_emoji ?? null, position: r.position, createdAt: r.created_at, updatedAt: r.updated_at, values: {} };
    byId.set(r.id, row);
    return row;
  });
  const values = ctx.db
    .prepare(
      `select v.page_id, v.property_id, v.value from property_values v
       join properties pr on pr.id = v.property_id and pr.deleted_at is null
       where pr.data_source_id = ?`,
    )
    .all<Row>(dataSourceId);
  for (const v of values) {
    const row = byId.get(v.page_id);
    if (row) row.values[v.property_id] = JSON.parse(v.value);
  }
  return out;
}

export function loadRow(ctx: Ctx, pageId: string): RowData {
  const r = rowById(ctx, pageId);
  const row: RowData = { id: r.id, title: r.title, iconEmoji: r.icon_emoji ?? null, position: r.position, createdAt: r.created_at, updatedAt: r.updated_at, values: {} };
  for (const v of ctx.db
    .prepare(
      `select v.property_id, v.value from property_values v join properties pr on pr.id = v.property_id and pr.deleted_at is null where v.page_id = ?`,
    )
    .all<Row>(pageId)) {
    row.values[v.property_id] = JSON.parse(v.value);
  }
  return row;
}

/** For a row's own page: the row, its database, its data source and the live properties. */
export function getRowBundle(ctx: Ctx, pageId: string): { row: RowData; databaseId: string; dataSourceId: string; properties: Property[]; databaseTitle: string } {
  const r = rowById(ctx, pageId);
  const db = loadDatabase(ctx, r.parent_id);
  return { row: loadRow(ctx, pageId), databaseId: db.id, dataSourceId: r.data_source_id, properties: listProperties(ctx, r.data_source_id), databaseTitle: db.title };
}

function writeValue(ctx: Ctx, pageId: string, prop: Property, raw: unknown, now: string): void {
  if (prop.type === 'title') {
    const title = normaliseValue('title', prop.config, raw ?? '') as string;
    ctx.db.prepare('update pages set title = ?, updated_at = ? where id = ?').run(title ?? '', now, pageId);
    return;
  }
  if ((COMPUTED_TYPES as readonly string[]).includes(prop.type)) fail('invalid', `"${prop.name}" is worked out by the app and cannot be typed into.`);
  const value = normaliseValue(prop.type, prop.config, raw);
  if (value === null || value === undefined) {
    ctx.db.prepare('delete from property_values where page_id = ? and property_id = ?').run(pageId, prop.id);
  } else {
    ctx.db
      .prepare(
        `insert into property_values (page_id, property_id, value, updated_at) values (?, ?, ?, ?)
         on conflict (page_id, property_id) do update set value = excluded.value, updated_at = excluded.updated_at`,
      )
      .run(pageId, prop.id, JSON.stringify(value), now);
  }
  ctx.db.prepare('update pages set updated_at = ? where id = ?').run(now, pageId);
}

export interface CreateRowInput {
  dataSourceId: string;
  title?: string;
  /** Values by property id, in the shapes normaliseValue accepts. */
  values?: Record<string, unknown>;
  /** Where the row goes in the data source's own order. Absent: at the end. */
  position?: string;
  /** The view it was added from: its simple filter's values are filled in so the row shows there. */
  viewId?: string | null;
}

export function createRow(ctx: Ctx, input: CreateRowInput): { row: RowData; changes: Changes } {
  return tx(ctx.db, () => {
    const { source, databaseId } = writableSource(ctx, input.dataSourceId);
    const props = listProperties(ctx, source.id);
    const byId = new Map(props.map((p) => [p.id, p]));
    let title = input.title;
    const values: Record<string, unknown> = {};
    if (input.viewId) {
      const v = getViewRow(ctx, input.viewId);
      if (v.data_source_id !== source.id) fail('invalid', 'That view shows another database.');
      const config = JSON.parse(v.config) as { filter?: unknown };
      const d = defaultsFromFilter((config.filter ?? null) as never, byId);
      if (title === undefined && d.title !== undefined) title = d.title;
      Object.assign(values, d.values);
    }
    Object.assign(values, input.values ?? {});

    const now = iso(ctx);
    const id = uuidv7();
    let position: string;
    if (input.position !== undefined) position = checkPosition(input.position);
    else {
      const last = ctx.db.prepare('select position from pages where data_source_id = ? order by position desc, id desc limit 1').get<{ position: string }>(source.id);
      position = keyBetween(last ? last.position : null, null);
    }
    const titleText = title === undefined ? '' : (normaliseValue('title', {}, title) as string);
    ctx.db
      .prepare('insert into pages (id, parent_id, data_source_id, title, position, created_at, updated_at) values (?, ?, ?, ?, ?, ?, ?)')
      .run(id, databaseId, source.id, titleText, position, now, now);
    for (const [propertyId, raw] of Object.entries(values)) {
      const prop = byId.get(propertyId);
      if (!prop) fail('invalid', 'That property does not belong to this database.', { propertyId });
      if (prop.type === 'title' || (COMPUTED_TYPES as readonly string[]).includes(prop.type)) continue;
      writeValue(ctx, id, prop, raw, now);
    }
    for (const prop of props) {
      if (prop.type !== 'unique_id') continue;
      const next = Number((prop.config as { next?: number }).next ?? 1);
      ctx.db.prepare('insert into property_values (page_id, property_id, value, updated_at) values (?, ?, ?, ?)').run(id, prop.id, JSON.stringify(next), now);
      ctx.db.prepare('update properties set config = ?, updated_at = ? where id = ?').run(JSON.stringify({ ...prop.config, next: next + 1 }), now, prop.id);
    }
    const changes = emptyChanges();
    touchDb(changes, databaseId);
    return { row: loadRow(ctx, id), changes };
  });
}

/** Sets one value of a row (the title too). Empty values remove the stored value. */
export function setValue(ctx: Ctx, input: { pageId: string; propertyId: string; value: unknown }): { row: RowData; changes: Changes } {
  return tx(ctx.db, () => {
    const r = rowById(ctx, input.pageId);
    if (r.trashed_at !== null) fail('in_trash', 'That row is in the trash.', { pageId: r.id });
    const prop = getProperty(ctx, input.propertyId);
    if (prop.dataSourceId !== r.data_source_id) fail('invalid', 'That property belongs to another database.', { propertyId: prop.id });
    if (prop.deletedAt !== null) fail('invalid', 'That property is in the deleted properties.', { propertyId: prop.id });
    const { databaseId } = writableSource(ctx, r.data_source_id);
    writeValue(ctx, r.id, prop, input.value, iso(ctx));
    const changes = emptyChanges();
    touchDb(changes, databaseId);
    if (prop.type === 'title') changes.pages.push(r.id); // tab titles, breadcrumb, sidebar recents
    return { row: loadRow(ctx, r.id), changes };
  });
}

/** Moves a row in its data source's own order (the order a view shows without sorts). */
export function moveRow(ctx: Ctx, input: { pageId: string; position: string }): { row: RowData; changes: Changes } {
  return tx(ctx.db, () => {
    const r = rowById(ctx, input.pageId);
    const { databaseId } = writableSource(ctx, r.data_source_id);
    ctx.db.prepare('update pages set position = ? where id = ?').run(checkPosition(input.position), r.id);
    const changes = emptyChanges();
    touchDb(changes, databaseId);
    return { row: loadRow(ctx, r.id), changes };
  });
}

/**
 * Puts a row right before or after another one. The place is worked out from the stored rows, so it
 * is right also when the window has not loaded the row next to it.
 */
export function moveRowNextTo(ctx: Ctx, input: { pageId: string; targetId: string; after: boolean }): { row: RowData; changes: Changes } {
  return tx(ctx.db, () => {
    const r = rowById(ctx, input.pageId);
    const target = rowById(ctx, input.targetId);
    if (target.data_source_id !== r.data_source_id) fail('invalid', 'Those rows are in different databases.');
    writableSource(ctx, r.data_source_id);
    if (target.id === r.id) return { row: loadRow(ctx, r.id), changes: emptyChanges() };
    const rows = ctx.db
      .prepare('select id, position from pages where data_source_id = ? and id <> ? order by position, id')
      .all<{ id: string; position: string }>(r.data_source_id, r.id);
    const at = rows.findIndex((x) => x.id === target.id) + (input.after ? 1 : 0);
    const before = rows[at - 1]?.position ?? null;
    const next = rows[at]?.position ?? null;
    if (before !== null && next !== null && before >= next) {
      // two rows share a place (an earlier version could do that): give every row its own again
      const ids = rows.map((x) => x.id);
      ids.splice(at, 0, r.id);
      const keys = keysBetween(null, null, ids.length);
      const put = ctx.db.prepare('update pages set position = ? where id = ?');
      ids.forEach((id, i) => put.run(keys[i]!, id));
      const changes = emptyChanges();
      touchDb(changes, getSource(ctx, r.data_source_id).database_id);
      return { row: loadRow(ctx, r.id), changes };
    }
    return moveRow(ctx, { pageId: r.id, position: keyBetween(before, next) });
  });
}

/** Database page ids of the given pages that are rows (for events after page.update, trash, restore). */
export function databasesOfRows(ctx: Ctx, pageIds: string[]): string[] {
  const out = new Set<string>();
  const sel = ctx.db.prepare('select parent_id from pages where id = ? and data_source_id is not null');
  for (const id of pageIds) {
    const r = sel.get<{ parent_id: string }>(id);
    if (r) out.add(r.parent_id);
  }
  return [...out];
}

export type { ViewLayout };
