// Trash: trash a page with its sub-pages, list, restore, delete for good, purge old ones.
import type { Ctx } from './context.ts';
import { iso, isoDaysAgo } from './context.ts';
import { tx } from './db.ts';
import { fail } from './errors.ts';
import { keyBetween } from './order.ts';
import { bumpRevision, findChildBlock, getRow, lastSiblingPosition, rowToPage, rowToSummary, summarySql } from './pages.ts';
import type { Changes, Page, PageSummary } from './types.ts';

type Row = Record<string, any>;

/** The page and every page below it, trashed or not. */
function subtreeIds(ctx: Ctx, pageId: string): string[] {
  return ctx.db
    .prepare(
      `with recursive down(id) as (
         select ? union all select p.id from pages p join down on p.parent_id = down.id
       ) select id from down`,
    )
    .all<{ id: string }>(pageId)
    .map((r) => r.id);
}

function pushBody(changes: Changes, pageId: string, revision: number, blockId: string | null): void {
  const hit = changes.bodies.find((b) => b.pageId === pageId);
  const ids = blockId === null ? [] : [blockId];
  if (hit) {
    hit.revision = revision;
    for (const id of ids) if (!hit.blockIds.includes(id)) hit.blockIds.push(id);
  } else {
    changes.bodies.push({ pageId, revision, blockIds: ids });
  }
}

export function trashPage(ctx: Ctx, pageId: string): { count: number; changes: Changes } {
  return tx(ctx.db, () => {
    const page = getRow(ctx, pageId);
    if (page.trashed_at !== null) fail('in_trash', 'That page is already in the trash.', { pageId });
    const now = iso(ctx);
    const stamped = subtreeIds(ctx, pageId).filter((id) => {
      const r = ctx.db.prepare('select trashed_at from pages where id = ?').get<{ trashed_at: string | null }>(id);
      return r !== undefined && r.trashed_at === null;
    });
    const upd = ctx.db.prepare('update pages set trashed_at = ?, trashed_root_id = ? where id = ? and trashed_at is null');
    for (const id of stamped) upd.run(now, pageId, id);

    const changes: Changes = { pages: stamped, bodies: [], trash: true };
    if (page.parent_id != null) {
      const block = findChildBlock(ctx, pageId);
      pushBody(changes, page.parent_id, bumpRevision(ctx, page.parent_id), block ? block.id : null);
    }
    return { count: stamped.length, changes };
  });
}

export function listTrash(ctx: Ctx, input: { text?: string; formerParentId?: string }): (PageSummary & { trashedAt: string })[] {
  const where: string[] = ['p.trashed_root_id = p.id'];
  const params: string[] = [];
  if (input.formerParentId !== undefined) {
    where.push('p.parent_id = ?');
    params.push(input.formerParentId);
  }
  let rows = ctx.db
    .prepare(`select ${summarySql()}, p.trashed_at from pages p where ${where.join(' and ')} order by p.trashed_at desc, p.id desc`)
    .all<Row>(...params);
  const text = (input.text ?? '').trim().toLowerCase();
  if (text !== '') rows = rows.filter((r) => String(r.title).toLowerCase().includes(text));
  return rows.map((r) => ({ ...rowToSummary(r), trashedAt: r.trashed_at as string }));
}

export function restorePage(ctx: Ctx, pageId: string): { page: Page; movedToTopLevel: boolean; changes: Changes } {
  return tx(ctx.db, () => {
    const page = getRow(ctx, pageId);
    if (page.trashed_root_id !== pageId) fail('not_in_trash', 'That page was not trashed directly, so it cannot be restored on its own.', { pageId });
    if (page.data_source_id != null) {
      // a row cannot leave its database, so it can only come back while its database is out of the trash
      const parent = getRow(ctx, page.parent_id);
      if (parent.trashed_at !== null) fail('target_trashed', 'This row belongs to a database in the trash. Restore the database first.', { pageId: page.parent_id });
    }
    const ids = ctx.db.prepare('select id from pages where trashed_root_id = ?').all<{ id: string }>(pageId).map((r) => r.id);
    ctx.db.prepare('update pages set trashed_at = null, trashed_root_id = null where trashed_root_id = ?').run(pageId);

    const changes: Changes = { pages: ids, bodies: [], trash: true };
    let movedToTopLevel = false;
    if (page.parent_id != null) {
      const parent = getRow(ctx, page.parent_id);
      if (parent.trashed_at !== null) {
        const position = keyBetween(lastSiblingPosition(ctx, null, pageId), null);
        ctx.db.prepare('update pages set parent_id = null, position = ? where id = ?').run(position, pageId);
        ctx.db.prepare("delete from blocks where type in ('child_page', 'child_database') and ref_page_id = ?").run(pageId);
        ctx.db.prepare('update databases set is_inline = 0 where page_id = ?').run(pageId);
        movedToTopLevel = true;
      } else {
        const block = findChildBlock(ctx, pageId);
        pushBody(changes, page.parent_id, bumpRevision(ctx, page.parent_id), block ? block.id : null);
      }
    }
    return { page: rowToPage(getRow(ctx, pageId)), movedToTopLevel, changes };
  });
}

/**
 * Pages below this one that were put in the trash on their own, before it: the trash lists them
 * by themselves, so deleting this one must not take them along. They move out to the top level,
 * still in the trash. (A row cannot live outside its database, so rows do go with it.)
 */
function detachOwnTrash(ctx: Ctx, pageId: string): void {
  const next = ctx.db.prepare(
    `with recursive down(id) as (
       select id from pages where parent_id = ? union all select p.id from pages p join down on p.parent_id = down.id
     )
     select p.id from pages p join down on down.id = p.id
     where p.trashed_root_id = p.id and p.data_source_id is null order by p.seq limit 1`,
  );
  for (let hit = next.get<{ id: string }>(pageId); hit; hit = next.get<{ id: string }>(pageId)) {
    const position = keyBetween(lastSiblingPosition(ctx, null, hit.id), null);
    ctx.db.prepare('update pages set parent_id = null, position = ? where id = ?').run(position, hit.id);
    ctx.db.prepare("delete from blocks where type in ('child_page', 'child_database') and ref_page_id = ?").run(hit.id);
    ctx.db.prepare('update databases set is_inline = 0 where page_id = ?').run(hit.id);
  }
}

function removeSubtree(ctx: Ctx, pageId: string): string[] {
  detachOwnTrash(ctx, pageId);
  const ids = subtreeIds(ctx, pageId);
  ctx.db.prepare('delete from pages where id = ?').run(pageId); // the database cascades the rest
  return ids;
}

export function deleteForever(ctx: Ctx, pageId: string): { count: number; changes: Changes } {
  return tx(ctx.db, () => {
    const page = getRow(ctx, pageId);
    if (page.trashed_at === null) fail('not_in_trash', 'Only a page in the trash can be deleted for good.', { pageId });
    const ids = removeSubtree(ctx, pageId);
    return { count: ids.length, changes: { pages: ids, bodies: [], trash: true } };
  });
}

export function purgeTrash(ctx: Ctx, days: number = 30): { count: number; changes: Changes } {
  return tx(ctx.db, () => {
    const cutoff = isoDaysAgo(ctx, days);
    const roots = ctx.db
      .prepare('select id from pages where trashed_root_id = id and trashed_at < ? order by trashed_at, id')
      .all<{ id: string }>(cutoff)
      .map((r) => r.id);
    const removed: string[] = [];
    for (const id of roots) {
      if (!ctx.db.prepare('select 1 as x from pages where id = ?').get(id)) continue; // went with an earlier root
      removed.push(...removeSubtree(ctx, id));
    }
    return { count: removed.length, changes: { pages: removed, bodies: [], trash: removed.length > 0 } };
  });
}
