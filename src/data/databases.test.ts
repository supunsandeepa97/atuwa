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
  // an empty line that was stored (typed in, then deleted) does not count as content; words do
  const line = (id: string, text: string) => ({ id, parentBlockId: null, type: 'paragraph' as const, props: {}, content: text === '' ? [] : [{ type: 'text' as const, text }], position: 'a0' });
  const typed = cmd['page.create']({ parentId: null, title: 'Typed' }).page;
  const blockId = uuidv7();
  const first = cmd['blocks.save']({ pageId: typed.id, baseRevision: typed.revision, upserts: [line(blockId, 'word')], deletes: [] } as never) as { revision: number };
  assert.equal(code(() => cmd['database.create']({ parentId: null, inline: false, fromPageId: typed.id })), 'invalid');
  cmd['blocks.save']({ pageId: typed.id, baseRevision: first.revision, upserts: [line(blockId, '')], deletes: [] } as never);
  assert.equal(cmd['database.create']({ parentId: null, inline: false, fromPageId: typed.id }).bundle.database.id, typed.id);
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

test('duplicating a database copies its properties, options, values, views and row pages, with ids of their own', () => {
  const { cmd } = setup();
  const { bundle } = cmd['database.create']({ parentId: null, inline: false, title: 'Stock' });
  const source = bundle.dataSources[0]!.id;
  const qty = cmd['property.create']({ dataSourceId: source, name: 'Qty', type: 'number' }).property;
  const kind = cmd['property.create']({ dataSourceId: source, name: 'Kind', type: 'select', config: { options: [{ name: 'Dry', colour: 'blue' }] } }).property;
  const no = cmd['property.create']({ dataSourceId: source, name: 'No', type: 'unique_id' }).property;
  const gone = cmd['property.create']({ dataSourceId: source, name: 'Old', type: 'text' }).property;
  const dry = (kind.config as { options: { id: string }[] }).options[0]!.id;
  const rice = cmd['row.create']({ dataSourceId: source, title: 'Rice', values: { [qty.id]: 12, [kind.id]: dry } }).row;
  const dhal = cmd['row.create']({ dataSourceId: source, title: 'Dhal', values: { [qty.id]: 3 } }).row;
  cmd['property.delete']({ propertyId: gone.id });
  const viewId = bundle.views[0]!.id;
  cmd['view.update']({ viewId, config: { sorts: [{ propertyId: qty.id, direction: 'ascending' }], filter: { kind: 'group', id: 'g', op: 'and', items: [{ kind: 'rule', id: 'r', propertyId: qty.id, condition: 'gt', value: 5 }] } } });
  const body = cmd['page.get']({ pageId: rice.id });
  cmd['blocks.save']({ pageId: rice.id, baseRevision: body.revision, upserts: [{ id: uuidv7(), parentBlockId: null, type: 'paragraph', props: {}, content: [{ type: 'text', text: 'Keeps for a year' }], position: keyBetween(null, null) }], deletes: [] });
  cmd['page.trash']({ pageId: cmd['row.create']({ dataSourceId: source, title: 'Binned' }).row.id });

  const out = cmd['page.duplicate']({ pageId: bundle.database.id });
  assert.equal(out.page.title, 'Stock (copy)');
  assert.equal(out.page.kind, 'database');
  const copy = cmd['database.get']({ databaseId: out.page.id });
  const names = (b: typeof copy) => b.properties.map((p) => [p.name, p.type]);
  assert.deepEqual(names(copy), names(cmd['database.get']({ databaseId: bundle.database.id })));
  const old = new Set([source, qty.id, kind.id, no.id, viewId]);
  for (const id of [copy.dataSources[0]!.id, ...copy.properties.map((p) => p.id), ...copy.views.map((v) => v.id)]) assert.ok(!old.has(id));
  const q2 = copy.properties.find((p) => p.name === 'Qty')!.id;
  const k2 = copy.properties.find((p) => p.name === 'Kind')!.id;
  const n2 = copy.properties.find((p) => p.name === 'No')!.id;
  // the copied view filters and sorts on the copy's own property
  assert.equal(copy.views[0]!.config.sorts[0]!.propertyId, q2);
  const shown = cmd['view.query']({ viewId: copy.views[0]!.id });
  assert.deepEqual(shown.rows.map((r) => r.title), ['Rice']);
  assert.equal(shown.all, 2, 'the trashed row is not copied');
  const r2 = shown.rows[0]!;
  assert.notEqual(r2.id, rice.id);
  assert.equal(r2.values[q2], 12);
  assert.equal(r2.values[k2], dry);
  assert.equal(r2.values[n2], 1);
  assert.deepEqual(cmd['page.get']({ pageId: r2.id }).blocks.map((b) => b.content), [[{ type: 'text', text: 'Keeps for a year' }]]);
  assert.deepEqual(cmd['property.listDeleted']({ databaseId: out.page.id }).map((p) => p.name), ['Old']);
  // the two are separate: a change in the copy leaves the original alone
  cmd['row.setValue']({ pageId: r2.id, propertyId: q2, value: 99 });
  assert.equal(cmd['row.get']({ pageId: rice.id }).row.values[qty.id], 12);
  assert.equal(cmd['row.get']({ pageId: dhal.id }).row.values[qty.id], 3);
  assert.equal(cmd['row.create']({ dataSourceId: copy.dataSources[0]!.id, title: 'Next' }).row.values[n2], 4, 'the ID counter goes on');
});

test('duplicating a row puts a copy after it, with its values, its page and a new ID', () => {
  const { cmd } = setup();
  const { bundle } = cmd['database.create']({ parentId: null, inline: false, title: 'Jobs' });
  const source = bundle.dataSources[0]!.id;
  const no = cmd['property.create']({ dataSourceId: source, name: 'No', type: 'unique_id' }).property;
  const qty = cmd['property.create']({ dataSourceId: source, name: 'Qty', type: 'number' }).property;
  const a = cmd['row.create']({ dataSourceId: source, title: 'First', values: { [qty.id]: 5 } }).row;
  cmd['row.create']({ dataSourceId: source, title: 'Second' });
  cmd['page.create']({ parentId: a.id, title: 'Under the row' });
  const out = cmd['page.duplicate']({ pageId: a.id });
  assert.ok(out.changes.databases?.includes(bundle.database.id));
  const rows = cmd['view.query']({ viewId: bundle.views[0]!.id }).rows;
  assert.deepEqual(rows.map((r) => [r.title, r.values[no.id], r.values[qty.id]]), [['First', 1, 5], ['First (copy)', 3, 5], ['Second', 2, undefined]]);
  assert.deepEqual(cmd['page.children']({ parentId: out.page.id }).map((p) => p.title), ['Under the row']);
});

test('duplicating a page copies the inline database in it, and an inline database copies next to itself', () => {
  const { cmd } = setup();
  const host = cmd['page.create']({ parentId: null, title: 'Plan' }).page;
  const { bundle } = cmd['database.create']({ parentId: host.id, inline: true, title: 'Tasks' });
  cmd['row.create']({ dataSourceId: bundle.dataSources[0]!.id, title: 'One' });
  const copy = cmd['page.duplicate']({ pageId: host.id }).page;
  const line = cmd['page.get']({ pageId: copy.id }).blocks;
  assert.deepEqual(line.map((b) => b.type), ['child_database']);
  assert.notEqual(line[0]!.refPageId, bundle.database.id);
  const inner = cmd['database.get']({ databaseId: line[0]!.refPageId! });
  assert.equal(inner.database.isInline, true);
  assert.equal(inner.database.parentId, copy.id);
  assert.deepEqual(cmd['view.query']({ viewId: inner.views[0]!.id }).rows.map((r) => r.title), ['One']);
  cmd['page.duplicate']({ pageId: bundle.database.id });
  const after = cmd['page.get']({ pageId: host.id }).blocks;
  assert.deepEqual(after.map((b) => b.type), ['child_database', 'child_database']);
});

test('a page made after a line gets its line right there, also inside a folded line', () => {
  const { cmd } = setup();
  const host = cmd['page.create']({ parentId: null, title: 'Host' }).page;
  const [one, two, inner] = [uuidv7(), uuidv7(), uuidv7()];
  const k1 = keyBetween(null, null);
  const line = (id: string, parentBlockId: string | null, text: string, position: string) => ({ id, parentBlockId, type: 'paragraph' as const, props: {}, content: [{ type: 'text' as const, text }], position });
  cmd['blocks.save']({ pageId: host.id, baseRevision: 0, upserts: [line(one!, null, 'one', k1), line(two!, null, 'two', keyBetween(k1, null)), line(inner!, one!, 'inner', k1)], deletes: [] });
  const a = cmd['page.create']({ parentId: host.id, afterBlockId: one! }).page;
  const b = cmd['page.create']({ parentId: host.id, afterBlockId: inner! }).page;
  const blocks = cmd['page.get']({ pageId: host.id }).blocks;
  const top = blocks.filter((x) => x.parentBlockId === null).sort((x, y) => (x.position < y.position ? -1 : 1));
  assert.deepEqual(top.map((x) => x.refPageId ?? x.id), [one, a.id, two]);
  assert.equal(blocks.find((x) => x.refPageId === b.id)!.parentBlockId, one);
});

test('options: rename, recolour, count and delete work on the stored list', () => {
  const { cmd } = setup();
  const { bundle } = cmd['database.create']({ parentId: null, inline: false, title: 'Opts' });
  const ds = bundle.dataSources[0]!.id;
  const prop = cmd['property.create']({ dataSourceId: ds, type: 'select', name: 'Kind' }).property;
  const fuel = cmd['property.addOption']({ propertyId: prop.id, name: 'Fuel' }).optionId;
  const food = cmd['property.addOption']({ propertyId: prop.id, name: 'Food' }).optionId;
  assert.equal(cmd['property.addOption']({ propertyId: prop.id, name: ' fuel ' }).optionId, fuel, 'the same name is the same option');
  const { row } = cmd['row.create']({ dataSourceId: ds, title: 'A' });
  cmd['row.setValue']({ pageId: row.id, propertyId: prop.id, value: fuel });
  assert.equal(cmd['property.optionUse']({ propertyId: prop.id, optionId: fuel }).rows, 1);
  assert.equal(cmd['property.optionUse']({ propertyId: prop.id, optionId: food }).rows, 0);
  const { property } = cmd['property.updateOption']({ propertyId: prop.id, optionId: fuel, name: 'Diesel', colour: 'red' });
  assert.deepEqual((property.config as { options: { id: string; name: string; colour: string }[] }).options[0], { id: fuel, name: 'Diesel', colour: 'red' });
  assert.equal(code(() => cmd['property.updateOption']({ propertyId: prop.id, optionId: food, name: 'diesel' })), 'invalid', 'two options with one name');
  cmd['property.deleteOption']({ propertyId: prop.id, optionId: fuel });
  assert.equal(cmd['row.get']({ pageId: row.id }).row.values[prop.id], undefined);
});

test('a row moves next to another also when two rows share a place', () => {
  const { cmd, ctx } = setup();
  const { bundle } = cmd['database.create']({ parentId: null, inline: false, title: 'Order' });
  const ds = bundle.dataSources[0]!.id;
  const view = bundle.views[0]!.id;
  const add = (title: string) => cmd['row.create']({ dataSourceId: ds, title }).row.id;
  const [a, b, c, e] = [add('a'), add('b'), add('c'), add('d')] as [string, string, string, string];
  const order = (): string => cmd['view.query']({ viewId: view }).rows.map((r) => r.title).join('');
  cmd['row.moveNextTo']({ pageId: a, targetId: c, after: true });
  assert.equal(order(), 'bcad');
  cmd['row.moveNextTo']({ pageId: e, targetId: b, after: false });
  assert.equal(order(), 'dbca');
  const pos = (id: string) => ctx.db.prepare('select position from pages where id = ?').get<{ position: string }>(id)!.position;
  ctx.db.prepare('update pages set position = ? where id = ?').run(pos(b), c); // what an earlier version could leave
  const first = order().replace('a', '').replace('d', '')[0]!;
  cmd['row.moveNextTo']({ pageId: a, targetId: first === 'b' ? b : c, after: true });
  assert.equal(order(), first === 'b' ? 'dbac' : 'dcab');
  assert.equal(new Set([a, b, c, e].map(pos)).size, 4);
  const other = cmd['database.create']({ parentId: null, inline: false, title: 'Other' }).bundle.dataSources[0]!.id;
  const far = cmd['row.create']({ dataSourceId: other, title: 'x' }).row.id;
  assert.equal(code(() => cmd['row.moveNextTo']({ pageId: a, targetId: far, after: true })), 'invalid');
});

test('typeChangeLoss counts what would be emptied, and a restored property has its values', () => {
  const { cmd } = setup();
  const { bundle } = cmd['database.create']({ parentId: null, inline: false, title: 'Loss' });
  const ds = bundle.dataSources[0]!.id;
  const note = cmd['property.create']({ dataSourceId: ds, type: 'text', name: 'Note' }).property;
  const rows = ['call Monday', '1,250.50', ''].map((v) => {
    const { row } = cmd['row.create']({ dataSourceId: ds, title: 'r' });
    if (v !== '') cmd['row.setValue']({ pageId: row.id, propertyId: note.id, value: v });
    return row.id;
  });
  assert.deepEqual(cmd['property.typeChangeLoss']({ propertyId: note.id, type: 'number' }), { filled: 2, lost: 1 });
  assert.equal(cmd['property.typeChangeLoss']({ propertyId: note.id, type: 'select' }).lost, 0);
  cmd['property.delete']({ propertyId: note.id });
  assert.deepEqual(cmd['property.listDeleted']({ databaseId: bundle.database.id }).map((p) => p.id), [note.id]);
  cmd['property.create']({ dataSourceId: ds, type: 'text', name: 'Note' });
  assert.notEqual(cmd['property.restore']({ propertyId: note.id }).property.name, 'Note', 'the name was taken meanwhile');
  assert.ok(cmd['row.get']({ pageId: rows[0]! }).row.values[note.id]);
});

test('a filter on an option that was deleted shows every row and gives new rows nothing', () => {
  const { cmd } = setup();
  const { bundle } = cmd['database.create']({ parentId: null, inline: false, title: 'Jobs' });
  const ds = bundle.dataSources[0]!.id;
  const viewId = bundle.views[0]!.id;
  const kind = cmd['property.create']({ dataSourceId: ds, type: 'select', name: 'Kind', config: { options: [{ name: 'A' }, { name: 'B' }] } }).property;
  const [a, b] = (kind.config as { options: { id: string }[] }).options.map((o) => o.id) as [string, string];
  cmd['row.create']({ dataSourceId: ds, title: 'one', values: { [kind.id]: a } });
  cmd['row.create']({ dataSourceId: ds, title: 'two', values: { [kind.id]: b } });
  cmd['view.update']({ viewId, config: { filter: { kind: 'group', id: 'root', op: 'and', items: [{ kind: 'rule', id: 'r1', propertyId: kind.id, condition: 'equals', value: [a] }] } } });
  assert.equal(cmd['view.query']({ viewId }).total, 1);
  cmd['property.deleteOption']({ propertyId: kind.id, optionId: a });
  assert.equal(cmd['view.query']({ viewId }).total, 2);
  const row = cmd['row.create']({ dataSourceId: ds, title: 'three', viewId }).row;
  assert.equal(row.values[kind.id], undefined);
  assert.equal(cmd['view.query']({ viewId }).total, 3);
});

test('a property in the bin keeps its place in the view: width, sort and filter are back when it is', () => {
  const { cmd } = setup();
  const { bundle } = cmd['database.create']({ parentId: null, inline: false, title: 'Costs' });
  const ds = bundle.dataSources[0]!.id;
  const viewId = bundle.views[0]!.id;
  const amount = cmd['property.create']({ dataSourceId: ds, type: 'number', name: 'Amount' }).property;
  for (const n of [1, 3, 2]) cmd['row.create']({ dataSourceId: ds, title: `t${n}`, values: { [amount.id]: n } });
  const config = () => cmd['database.get']({ databaseId: bundle.database.id }).views[0]!.config;
  const columns = config().columns.map((c) => (c.propertyId === amount.id ? { ...c, width: 333 } : c));
  cmd['view.update']({
    viewId,
    config: {
      columns,
      sorts: [{ propertyId: amount.id, direction: 'descending' }],
      filter: { kind: 'group', id: 'root', op: 'and', items: [{ kind: 'rule', id: 'r1', propertyId: amount.id, condition: 'gt', value: 1 }] },
    },
  });
  const titles = () => cmd['view.query']({ viewId }).rows.map((r) => r.title);
  assert.deepEqual(titles(), ['t3', 't2']);
  cmd['property.delete']({ propertyId: amount.id });
  assert.deepEqual(titles(), ['t1', 't3', 't2']);
  // the view is changed while the property is in the bin
  cmd['view.update']({ viewId, config: { wrapAll: true } });
  cmd['property.restore']({ propertyId: amount.id });
  assert.deepEqual(titles(), ['t3', 't2']);
  assert.equal(config().columns.find((c) => c.propertyId === amount.id)?.width, 333);
});

test('an ID property back from the bin numbers the rows added meanwhile, and never twice', () => {
  const { cmd } = setup();
  const { bundle } = cmd['database.create']({ parentId: null, inline: false, title: 'Tickets' });
  const ds = bundle.dataSources[0]!.id;
  const no = cmd['property.create']({ dataSourceId: ds, type: 'unique_id', name: 'No' }).property;
  const rows = [cmd['row.create']({ dataSourceId: ds, title: 'A' }).row];
  cmd['property.delete']({ propertyId: no.id });
  rows.push(cmd['row.create']({ dataSourceId: ds, title: 'B' }).row, cmd['row.create']({ dataSourceId: ds, title: 'C' }).row);
  cmd['property.restore']({ propertyId: no.id });
  rows.push(cmd['row.create']({ dataSourceId: ds, title: 'D' }).row);
  assert.deepEqual(rows.map((r) => cmd['row.get']({ pageId: r.id }).row.values[no.id]), [1, 2, 3, 4]);
});

test('property names are told apart without regard to case in every alphabet', () => {
  const { cmd } = setup();
  const { bundle } = cmd['database.create']({ parentId: null, inline: false, title: 'Names' });
  const ds = bundle.dataSources[0]!.id;
  const first = cmd['property.create']({ dataSourceId: ds, type: 'text', name: 'Élan' }).property;
  assert.equal(code(() => cmd['property.create']({ dataSourceId: ds, type: 'text', name: 'élan' })), 'invalid');
  cmd['property.delete']({ propertyId: first.id });
  cmd['property.create']({ dataSourceId: ds, type: 'text', name: 'ÉLAN' });
  assert.equal(cmd['property.restore']({ propertyId: first.id }).property.name, 'Élan 2');
});
