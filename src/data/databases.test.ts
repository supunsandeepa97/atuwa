// Databases through the commands the window calls: create (full page and inline), properties,
// rows and values, views with a sort and a filter, and how databases live with phase 1's pages,
// blocks, search and trash.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from './db.ts';
import { uuidv7 } from './ids.ts';
import { keyBetween } from './order.ts';
import { isDataError } from './errors.ts';
import { createCommands } from './commands.ts';
import type { Ctx } from './context.ts';
import type { Property } from './dbtypes.ts';

function setup() {
  let t = new Date('2026-11-30T08:00:00.000Z').getTime();
  const ctx: Ctx = { db: openDatabase(':memory:'), now: () => new Date(t), dataDir: null };
  return { ctx, cmd: createCommands(ctx), tick: (ms = 1000) => { t += ms; } };
}

const code = (fn: () => unknown): string | null => {
  try { fn(); return null; } catch (e) { return isDataError(e) ? e.code : 'other: ' + (e as Error).message; }
};

function byName(props: Property[], name: string): Property {
  const p = props.find((x) => x.name === name);
  if (!p) throw new Error(`no property ${name}`);
  return p;
}

test('a full-page database starts with a title property, tags, one table view and no rows', () => {
  const { cmd } = setup();
  const { bundle, changes } = cmd['database.create']({ parentId: null, inline: false, title: 'Tasks' });
  assert.equal(bundle.database.title, 'Tasks');
  assert.equal(bundle.database.isInline, false);
  assert.deepEqual(bundle.properties.map((p) => [p.name, p.type]), [['Name', 'title'], ['Tags', 'multi_select']]);
  assert.equal(bundle.views.length, 1);
  assert.equal(bundle.views[0]!.layout, 'table');
  assert.deepEqual(bundle.views[0]!.config.columns.map((c) => c.visible), [true, true]);
  assert.deepEqual(changes.databases, [bundle.database.id]);
  const page = cmd['page.get']({ pageId: bundle.database.id }).page;
  assert.equal(page.kind, 'database');
  // it is in the sidebar tree like any page, marked as a database
  const top = cmd['page.children']({ parentId: null });
  assert.deepEqual(top.map((p) => [p.title, p.kind]), [['Tasks', 'database']]);
  assert.equal(cmd['view.query']({ viewId: bundle.views[0]!.id }).total, 0);
});

test('an empty page can be turned into a full-page database; a page with content cannot', () => {
  const { cmd } = setup();
  const page = cmd['page.create']({ parentId: null, title: 'Groceries' }).page;
  const { bundle } = cmd['database.create']({ parentId: null, inline: false, fromPageId: page.id });
  assert.equal(bundle.database.id, page.id);
  assert.equal(bundle.database.title, 'Groceries');
  assert.equal(cmd['page.get']({ pageId: page.id }).page.kind, 'database');
  const busy = cmd['page.create']({ parentId: null, title: 'Busy' }).page;
  cmd['page.create']({ parentId: busy.id, title: 'Child' });
  assert.equal(code(() => cmd['database.create']({ parentId: null, inline: false, fromPageId: busy.id })), 'invalid');
  assert.equal(code(() => cmd['database.create']({ parentId: null, inline: false, fromPageId: page.id })), 'invalid', 'already a database');
});

test('rows: add, set every D0 value type, read back, empty values store nothing', () => {
  const { cmd, ctx } = setup();
  const { bundle } = cmd['database.create']({ parentId: null, inline: false, title: 'Trips' });
  const ds = bundle.dataSources[0]!.id;
  const view = bundle.views[0]!;
  const text = cmd['property.create']({ dataSourceId: ds, type: 'text', name: 'Notes', viewId: view.id }).property;
  const num = cmd['property.create']({ dataSourceId: ds, type: 'number', name: 'Cost' }).property;
  const sel = cmd['property.create']({ dataSourceId: ds, type: 'select', name: 'Place', config: { options: [{ name: 'Kandy', colour: 'green' }, { name: 'Galle', colour: 'blue' }] } }).property;
  const date = cmd['property.create']({ dataSourceId: ds, type: 'date', name: 'When' }).property;
  const done = cmd['property.create']({ dataSourceId: ds, type: 'checkbox', name: 'Booked' }).property;
  const tags = byName(bundle.properties, 'Tags');
  const tagCfg = cmd['property.update']({ propertyId: tags.id, config: { options: [{ name: 'train' }, { name: 'hotel' }] } }).property.config as { options: { id: string; name: string }[] };
  const kandy = (sel.config as { options: { id: string; name: string }[] }).options.find((o) => o.name === 'Kandy')!.id;

  const { row } = cmd['row.create']({ dataSourceId: ds, title: 'Hill country' });
  const title = byName(bundle.properties, 'Name');
  cmd['row.setValue']({ pageId: row.id, propertyId: text.id, value: 'tea estates' });
  cmd['row.setValue']({ pageId: row.id, propertyId: num.id, value: '12,500.50' });
  cmd['row.setValue']({ pageId: row.id, propertyId: sel.id, value: kandy });
  cmd['row.setValue']({ pageId: row.id, propertyId: tags.id, value: tagCfg.options.map((o) => o.id) });
  cmd['row.setValue']({ pageId: row.id, propertyId: date.id, value: { start: '2026-12-24', end: '2026-12-27' } });
  cmd['row.setValue']({ pageId: row.id, propertyId: done.id, value: true });
  const renamed = cmd['row.setValue']({ pageId: row.id, propertyId: title.id, value: 'Hill country trip' });
  assert.ok(renamed.changes.pages.includes(row.id), 'a title change refreshes tab titles');

  const got = cmd['row.get']({ pageId: row.id });
  assert.equal(got.row.title, 'Hill country trip');
  assert.deepEqual(got.row.values[text.id], [{ type: 'text', text: 'tea estates' }]);
  assert.equal(got.row.values[num.id], 12500.5);
  assert.equal(got.row.values[sel.id], kandy);
  assert.equal((got.row.values[tags.id] as string[]).length, 2);
  assert.deepEqual(got.row.values[date.id], { start: '2026-12-24', end: '2026-12-27' });
  assert.equal(got.row.values[done.id], true);
  assert.equal(got.databaseId, bundle.database.id);

  // clearing a value deletes its row on disk
  cmd['row.setValue']({ pageId: row.id, propertyId: done.id, value: false });
  cmd['row.setValue']({ pageId: row.id, propertyId: text.id, value: '' });
  const stored = ctx.db.prepare('select count(*) as c from property_values where page_id = ?').get<{ c: number }>(row.id)!.c;
  assert.equal(stored, 4);
  // refusals
  assert.equal(code(() => cmd['row.setValue']({ pageId: row.id, propertyId: sel.id, value: 'no-such-option' })), 'invalid');
  assert.equal(code(() => cmd['row.setValue']({ pageId: row.id, propertyId: num.id, value: 'twelve' })), 'invalid');
  assert.equal(code(() => cmd['row.setValue']({ pageId: row.id, propertyId: date.id, value: { start: '2026-12-27', end: '2026-12-24' } })), 'invalid');
});

test('a row is a page: its body saves like any page, it is found by search, and it stays out of the sidebar', () => {
  const { cmd } = setup();
  const { bundle } = cmd['database.create']({ parentId: null, inline: false, title: 'Reading list' });
  const { row } = cmd['row.create']({ dataSourceId: bundle.dataSources[0]!.id, title: 'Anil Gamage biography' });
  const page = cmd['page.get']({ pageId: row.id });
  assert.equal(page.page.dataSourceId, bundle.dataSources[0]!.id);
  assert.equal(page.page.parentId, bundle.database.id);
  cmd['blocks.save']({
    pageId: row.id,
    baseRevision: page.revision,
    upserts: [{ id: uuidv7(), parentBlockId: null, type: 'paragraph', props: {}, content: [{ type: 'text', text: 'Chapter on Peradeniya' }], position: keyBetween(null, null) }],
    deletes: [],
  });
  assert.deepEqual(cmd['search.query']({ text: 'Gamage' }).map((r) => r.pageId), [row.id]);
  assert.deepEqual(cmd['search.query']({ text: 'Peradeniya' }).map((r) => r.pageId), [row.id]);
  assert.deepEqual(cmd['page.children']({ parentId: bundle.database.id }), [], 'rows are not sub-pages');
  assert.equal(cmd['page.children']({ parentId: null })[0]!.hasChildren, false);
  assert.deepEqual(cmd['page.path']({ pageId: row.id }).map((p) => p.title), ['Reading list', 'Anil Gamage biography']);
  // a row cannot leave its database, and nothing else can be put in a database
  assert.equal(code(() => cmd['page.move']({ pageId: row.id, newParentId: null })), 'invalid');
  assert.equal(code(() => cmd['page.create']({ parentId: bundle.database.id })), 'invalid');
  const other = cmd['page.create']({ parentId: null, title: 'Loose page' }).page;
  assert.equal(code(() => cmd['page.move']({ pageId: other.id, newParentId: bundle.database.id })), 'invalid');
  assert.equal(code(() => cmd['page.duplicate']({ pageId: row.id })), 'invalid');
  assert.equal(code(() => cmd['page.duplicate']({ pageId: bundle.database.id })), 'invalid');
  // reordering inside the database is fine
  assert.equal(code(() => cmd['page.move']({ pageId: row.id, newParentId: bundle.database.id, position: keyBetween(row.position, null) })), null);
  // a page mention suggestion marks rows
  assert.equal(cmd['page.suggest']({ text: 'Anil' })[0]!.isRow, true);
});

test('an inline database sits in its page as a child_database block, and deleting the block trashes it', () => {
  const { cmd } = setup();
  const host = cmd['page.create']({ parentId: null, title: 'Weekly plan' }).page;
  const b1 = { id: uuidv7(), parentBlockId: null, type: 'paragraph' as const, props: {}, content: [{ type: 'text' as const, text: 'Before' }], position: keyBetween(null, null) };
  const b2 = { id: uuidv7(), parentBlockId: null, type: 'paragraph' as const, props: {}, content: [{ type: 'text' as const, text: 'After' }], position: keyBetween(b1.position, null) };
  const saved = cmd['blocks.save']({ pageId: host.id, baseRevision: host.revision, upserts: [b1, b2], deletes: [] });
  const created = cmd['database.create']({ parentId: host.id, inline: true, afterBlockId: b1.id, title: 'Chores' });
  const db = created.bundle.database;
  assert.equal(db.isInline, true);
  const body = created.changes.bodies.find((b) => b.pageId === host.id)!;
  assert.equal(body.revision, saved.revision + 1);
  const blocks = cmd['page.get']({ pageId: host.id }).blocks;
  assert.deepEqual(blocks.map((b) => b.type), ['paragraph', 'child_database', 'paragraph'], 'placed right after the first block');
  const dbBlock = blocks[1]!;
  assert.equal(dbBlock.refPageId, db.id);
  // the editor cannot make or retarget such a block itself
  assert.equal(code(() => cmd['blocks.save']({ pageId: host.id, baseRevision: body.revision, upserts: [{ ...dbBlock, id: uuidv7(), position: keyBetween(dbBlock.position, null) }], deletes: [] })), 'invalid');
  // deleting the block in the editor trashes the database (with its rows); undo brings it back
  const ds = created.bundle.dataSources[0]!.id;
  const { row } = cmd['row.create']({ dataSourceId: ds, title: 'Sweep the yard' });
  const del = cmd['blocks.save']({ pageId: host.id, baseRevision: body.revision, upserts: [], deletes: [dbBlock.id] });
  assert.notEqual(cmd['page.get']({ pageId: db.id }).page.trashedAt, null);
  assert.notEqual(cmd['page.get']({ pageId: row.id }).page.trashedAt, null, 'its rows go with it');
  assert.deepEqual(cmd['page.get']({ pageId: host.id }).blocks.map((b) => b.type), ['paragraph', 'paragraph'], 'hidden while trashed');
  assert.equal(code(() => cmd['row.create']({ dataSourceId: ds })), 'in_trash');
  const back = cmd['blocks.save']({ pageId: host.id, baseRevision: del.revision, upserts: [{ id: dbBlock.id, parentBlockId: null, type: 'child_database', props: {}, content: [], refPageId: db.id, position: dbBlock.position }], deletes: [] });
  assert.ok(back.revision > del.revision);
  assert.equal(cmd['page.get']({ pageId: db.id }).page.trashedAt, null);
  assert.equal(cmd['page.get']({ pageId: row.id }).page.trashedAt, null);
  assert.equal(cmd['view.query']({ viewId: created.bundle.views[0]!.id }).total, 1);
});

test('blocks cannot be moved into a database page (it has no body)', () => {
  const { cmd } = setup();
  const { bundle } = cmd['database.create']({ parentId: null, inline: false, title: 'Target' });
  const page = cmd['page.create']({ parentId: null, title: 'Source' }).page;
  const b = { id: uuidv7(), parentBlockId: null, type: 'paragraph' as const, props: {}, content: [{ type: 'text' as const, text: 'move me' }], position: keyBetween(null, null) };
  cmd['blocks.save']({ pageId: page.id, baseRevision: page.revision, upserts: [b], deletes: [] });
  assert.equal(code(() => cmd['blocks.moveToPage']({ blockIds: [b.id], targetPageId: bundle.database.id })), 'invalid');
  assert.equal(cmd['page.get']({ pageId: page.id }).blocks.length, 1, 'the block stays where it was');
});

test('trash: a row trashed alone is listed and restored; it cannot come back while its database is in the trash', () => {
  const { cmd } = setup();
  const { bundle } = cmd['database.create']({ parentId: null, inline: false, title: 'Bills' });
  const ds = bundle.dataSources[0]!.id;
  const view = bundle.views[0]!.id;
  const a = cmd['row.create']({ dataSourceId: ds, title: 'Electricity' }).row;
  cmd['row.create']({ dataSourceId: ds, title: 'Water' });
  const trashed = cmd['page.trash']({ pageId: a.id });
  assert.deepEqual(trashed.changes.databases, [bundle.database.id], 'open views reload');
  assert.equal(cmd['view.query']({ viewId: view }).total, 1);
  assert.deepEqual(cmd['trash.list']({}).map((p) => p.title), ['Electricity']);
  cmd['page.trash']({ pageId: bundle.database.id });
  assert.equal(code(() => cmd['page.restore']({ pageId: a.id })), 'target_trashed');
  cmd['page.restore']({ pageId: bundle.database.id });
  assert.equal(cmd['view.query']({ viewId: view }).total, 1, 'the row trashed on its own stays in the trash');
  cmd['page.restore']({ pageId: a.id });
  assert.equal(cmd['view.query']({ viewId: view }).total, 2);
  // deleting the database for good removes rows, values, properties and views
  cmd['page.trash']({ pageId: bundle.database.id });
  cmd['page.deleteForever']({ pageId: bundle.database.id });
  assert.equal(code(() => cmd['database.get']({ databaseId: bundle.database.id })), 'not_found');
  assert.equal(code(() => cmd['page.get']({ pageId: a.id })), 'not_found');
});

test('a property added from a view lands after the column it was added from, in a fresh view too', () => {
  const { cmd } = setup();
  const { bundle } = cmd['database.create']({ parentId: null, inline: false, title: 'Order' });
  const ds = bundle.dataSources[0]!.id;
  const view = bundle.views[0]!.id;
  const tags = byName(bundle.properties, 'Tags');
  const price = cmd['property.create']({ dataSourceId: ds, type: 'number', name: 'Price', viewId: view, afterPropertyId: tags.id }).property;
  const names = () => {
    const b = cmd['database.get']({ databaseId: bundle.database.id });
    return b.views[0]!.config.columns.map((c) => b.properties.find((p) => p.id === c.propertyId)!.name);
  };
  assert.deepEqual(names(), ['Name', 'Tags', 'Price']);
  const title = byName(bundle.properties, 'Name');
  cmd['property.create']({ dataSourceId: ds, type: 'text', name: 'Note', viewId: view, afterPropertyId: title.id });
  assert.deepEqual(names(), ['Name', 'Note', 'Tags', 'Price']);
  assert.ok(price);
});

test('properties: rename, unique names, delete to the bin and restore with values, title is protected', () => {
  const { cmd } = setup();
  const { bundle } = cmd['database.create']({ parentId: null, inline: false, title: 'Contacts' });
  const ds = bundle.dataSources[0]!.id;
  const phone = cmd['property.create']({ dataSourceId: ds, type: 'phone', name: 'Phone' }).property;
  const row = cmd['row.create']({ dataSourceId: ds, title: 'Nimal' }).row;
  cmd['row.setValue']({ pageId: row.id, propertyId: phone.id, value: '+94 77 123 4567' });
  assert.equal(code(() => cmd['property.update']({ propertyId: phone.id, name: 'tags' })), 'invalid', 'names are unique ignoring case');
  cmd['property.update']({ propertyId: phone.id, name: 'Mobile' });
  cmd['property.delete']({ propertyId: phone.id });
  assert.deepEqual(cmd['database.get']({ databaseId: bundle.database.id }).properties.map((p) => p.name), ['Name', 'Tags']);
  assert.deepEqual(cmd['property.listDeleted']({ databaseId: bundle.database.id }).map((p) => p.name), ['Mobile']);
  assert.equal(cmd['row.get']({ pageId: row.id }).row.values[phone.id], undefined, 'hidden while in the bin');
  cmd['property.create']({ dataSourceId: ds, type: 'text', name: 'Mobile' }); // takes the name meanwhile
  const restored = cmd['property.restore']({ propertyId: phone.id }).property;
  assert.equal(restored.name, 'Mobile 2');
  assert.equal(cmd['row.get']({ pageId: row.id }).row.values[phone.id], '+94 77 123 4567', 'values come back');
  const title = byName(bundle.properties, 'Name');
  assert.equal(code(() => cmd['property.delete']({ propertyId: title.id })), 'invalid');
  assert.equal(code(() => cmd['property.changeType']({ propertyId: title.id, type: 'text' })), 'invalid');
  assert.equal(code(() => cmd['property.create']({ dataSourceId: ds, type: 'title' })), 'invalid');
  cmd['property.delete']({ propertyId: phone.id });
  cmd['property.deleteForever']({ propertyId: phone.id });
  assert.deepEqual(cmd['property.listDeleted']({ databaseId: bundle.database.id }), []);
});

test('removing a select option empties the cells that used it', () => {
  const { cmd } = setup();
  const { bundle } = cmd['database.create']({ parentId: null, inline: false, title: 'Jobs' });
  const ds = bundle.dataSources[0]!.id;
  const tags = byName(bundle.properties, 'Tags');
  const cfg = cmd['property.update']({ propertyId: tags.id, config: { options: [{ name: 'red' }, { name: 'blue' }] } }).property.config as { options: { id: string }[] };
  const [red, blue] = cfg.options.map((o) => o.id);
  const r1 = cmd['row.create']({ dataSourceId: ds, values: { [tags.id]: [red, blue] } }).row;
  const r2 = cmd['row.create']({ dataSourceId: ds, values: { [tags.id]: [red] } }).row;
  cmd['property.update']({ propertyId: tags.id, config: { options: [cfg.options[1]] } });
  assert.deepEqual(cmd['row.get']({ pageId: r1.id }).row.values[tags.id], [blue]);
  assert.equal(cmd['row.get']({ pageId: r2.id }).row.values[tags.id], undefined);
});

test('views: a sort, a simple filter, a second saved view, search and new rows that fit the filter', () => {
  const { cmd, tick } = setup();
  const { bundle } = cmd['database.create']({ parentId: null, inline: false, title: 'Expenses' });
  const ds = bundle.dataSources[0]!.id;
  const table = bundle.views[0]!;
  const amount = cmd['property.create']({ dataSourceId: ds, type: 'number', name: 'Amount' }).property;
  const kind = cmd['property.create']({ dataSourceId: ds, type: 'select', name: 'Kind', config: { options: [{ name: 'Fuel' }, { name: 'Meals' }] } }).property;
  const [fuel, meals] = (kind.config as { options: { id: string }[] }).options.map((o) => o.id);
  const add = (title: string, a: number | null, k: string | null) => {
    tick();
    const values: Record<string, unknown> = {};
    if (a !== null) values[amount.id] = a;
    if (k !== null) values[kind.id] = k;
    return cmd['row.create']({ dataSourceId: ds, title, values }).row;
  };
  add('Diesel Colombo', 9000, fuel!);
  add('Lunch', 1500, meals!);
  add('Petrol Kandy', 12000, fuel!);
  add('Unsorted', null, null);

  const titles = (viewId: string, search?: string) => cmd['view.query']({ viewId, search }).rows.map((r) => r.title);
  assert.deepEqual(titles(table.id), ['Diesel Colombo', 'Lunch', 'Petrol Kandy', 'Unsorted'], 'no sort: the order rows were added');
  cmd['view.update']({ viewId: table.id, config: { sorts: [{ propertyId: amount.id, direction: 'descending' }] } });
  assert.deepEqual(titles(table.id), ['Petrol Kandy', 'Diesel Colombo', 'Lunch', 'Unsorted'], 'empty amounts last');

  const second = cmd['view.create']({ databaseId: bundle.database.id, layout: 'table', name: 'Fuel only', afterViewId: table.id }).view;
  cmd['view.update']({ viewId: second.id, config: { filter: { kind: 'group', id: 'root', op: 'and', items: [{ kind: 'rule', id: 'r1', propertyId: kind.id, condition: 'equals', value: [fuel] }] } } });
  assert.deepEqual(titles(second.id), ['Diesel Colombo', 'Petrol Kandy']);
  assert.deepEqual(titles(table.id), ['Petrol Kandy', 'Diesel Colombo', 'Lunch', 'Unsorted'], 'the first view keeps its own settings');
  assert.deepEqual(cmd['database.get']({ databaseId: bundle.database.id }).views.map((v) => v.name), ['Table', 'Fuel only']);

  // a row added from the filtered view gets the filter's value, so it shows there
  const fromView = cmd['row.create']({ dataSourceId: ds, title: 'Diesel Galle', viewId: second.id }).row;
  assert.equal(fromView.values[kind.id], fuel);
  assert.deepEqual(titles(second.id), ['Diesel Colombo', 'Petrol Kandy', 'Diesel Galle']);

  // search inside a view: titles and values, accents ignored
  assert.deepEqual(titles(table.id, 'kandy'), ['Petrol Kandy']);
  assert.deepEqual(titles(table.id, 'meals'), ['Lunch'], 'finds the select option name');

  // footer calculation and load limit
  cmd['view.update']({ viewId: table.id, config: { calculations: { [amount.id]: 'sum' }, loadLimit: 10 } });
  const q = cmd['view.query']({ viewId: table.id });
  assert.deepEqual(q.calculations[amount.id], { kind: 'number', value: 22500 });
  assert.equal(cmd['view.query']({ viewId: table.id, limit: 2 }).rows.length, 2);
  assert.equal(cmd['view.query']({ viewId: table.id, limit: 2 }).total, 5);

  // deleting a property drops it from sorts and filters; the last view cannot be deleted
  cmd['property.delete']({ propertyId: kind.id });
  assert.equal(cmd['view.query']({ viewId: second.id }).total, 5, 'the filter on a deleted property no longer applies');
  cmd['view.delete']({ viewId: second.id });
  assert.equal(code(() => cmd['view.delete']({ viewId: table.id })), 'invalid');
});

test('rows keep a manual order; unique ids are given once and never reused', () => {
  const { cmd } = setup();
  const { bundle } = cmd['database.create']({ parentId: null, inline: false, title: 'Tickets' });
  const ds = bundle.dataSources[0]!.id;
  const a = cmd['row.create']({ dataSourceId: ds, title: 'A' }).row;
  const b = cmd['row.create']({ dataSourceId: ds, title: 'B' }).row;
  const id = cmd['property.create']({ dataSourceId: ds, type: 'unique_id', name: 'No', config: { prefix: 'TK' } }).property;
  const c = cmd['row.create']({ dataSourceId: ds, title: 'C' }).row;
  assert.deepEqual([a, b, c].map((r) => cmd['row.get']({ pageId: r.id }).row.values[id.id]), [1, 2, 3]);
  cmd['page.trash']({ pageId: c.id });
  const d = cmd['row.create']({ dataSourceId: ds, title: 'D' }).row;
  assert.equal(d.values[id.id], 4);
  assert.equal(code(() => cmd['row.setValue']({ pageId: d.id, propertyId: id.id, value: 9 })), 'invalid');
  cmd['row.move']({ pageId: b.id, position: keyBetween(null, a.position) });
  assert.deepEqual(cmd['view.query']({ viewId: bundle.views[0]!.id }).rows.map((r) => r.title), ['B', 'A', 'D']);
});

test('changing a property type converts the values', () => {
  const { cmd } = setup();
  const { bundle } = cmd['database.create']({ parentId: null, inline: false, title: 'Stock' });
  const ds = bundle.dataSources[0]!.id;
  const t = cmd['property.create']({ dataSourceId: ds, type: 'text', name: 'Shelf' }).property;
  const r1 = cmd['row.create']({ dataSourceId: ds, values: { [t.id]: 'A1' } }).row;
  const r2 = cmd['row.create']({ dataSourceId: ds, values: { [t.id]: 'B2' } }).row;
  cmd['row.create']({ dataSourceId: ds, values: { [t.id]: 'A1' } });
  const asSelect = cmd['property.changeType']({ propertyId: t.id, type: 'select' }).property;
  const options = (asSelect.config as { options: { id: string; name: string }[] }).options;
  assert.deepEqual(options.map((o) => o.name), ['A1', 'B2']);
  assert.equal(cmd['row.get']({ pageId: r1.id }).row.values[t.id], options[0]!.id);
  cmd['property.changeType']({ propertyId: t.id, type: 'text' });
  assert.deepEqual(cmd['row.get']({ pageId: r2.id }).row.values[t.id], [{ type: 'text', text: 'B2' }]);
});
