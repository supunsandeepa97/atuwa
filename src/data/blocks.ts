// Blocks of a page: read in tree order, save changed blocks, move blocks to another page.
import type { Ctx } from './context.ts';
import { iso } from './context.ts';
import { tx } from './db.ts';
import { fail } from './errors.ts';
import { keepBefore } from './history.ts';
import { isId } from './ids.ts';
import { isOrderKey, keysBetween } from './order.ts';
import { pageRefs, plainText, isValidContent } from './richtext.ts';
import { BLOCK_TYPES } from './types.ts';
import type { Block, BlockContent, BlockInput, BlockType, Changes } from './types.ts';

interface BlockRow {
  id: string;
  page_id: string;
  parent_block_id: string | null;
  type: string;
  props: string;
  content: string;
  ref_page_id: string | null;
  position: string;
  created_at: string;
  updated_at: string;
}

interface PageRow {
  id: string;
  revision: number;
  trashed_at: string | null;
  is_locked: number;
}

function toBlock(r: BlockRow): Block {
  return {
    id: r.id,
    pageId: r.page_id,
    parentBlockId: r.parent_block_id,
    type: r.type as BlockType,
    props: JSON.parse(r.props) as Record<string, unknown>,
    content: JSON.parse(r.content) as BlockContent,
    refPageId: r.ref_page_id,
    position: r.position,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

function byPositionThenId(a: { position: string; id: string }, b: { position: string; id: string }): number {
  if (a.position < b.position) return -1;
  if (a.position > b.position) return 1;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/** Blocks of a page in tree order. Leaves out sub-page blocks whose page is in the trash. */
/** Blocks that show another page in this one: a sub-page, or an inline database. Same rules for both. */
export function isPageBlock(type: string): boolean {
  return type === 'child_page' || type === 'child_database';
}

export function listBlocks(ctx: Ctx, pageId: string): Block[] {
  const db = ctx.db;
  if (!db.prepare('select 1 as x from pages where id = ?').get(pageId)) fail('not_found', 'That page does not exist.');
  const rows = db
    .prepare(
      `select b.* from blocks b
       left join pages rp on rp.id = b.ref_page_id
       where b.page_id = ?
         and not (b.type in ('child_page', 'child_database') and (b.ref_page_id is null or rp.trashed_at is not null))`,
    )
    .all<BlockRow>(pageId);
  const children = new Map<string | null, BlockRow[]>();
  for (const r of rows) {
    const list = children.get(r.parent_block_id);
    if (list) list.push(r);
    else children.set(r.parent_block_id, [r]);
  }
  for (const list of children.values()) list.sort(byPositionThenId);
  const out: Block[] = [];
  const stack: BlockRow[] = [...(children.get(null) ?? [])].reverse();
  while (stack.length > 0) {
    const r = stack.pop()!;
    out.push(toBlock(r));
    const kids = children.get(r.id);
    if (kids) for (let i = kids.length - 1; i >= 0; i -= 1) stack.push(kids[i]);
  }
  return out;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function loadPage(ctx: Ctx, pageId: string): PageRow {
  const page = ctx.db.prepare('select id, revision, trashed_at, is_locked from pages where id = ?').get<PageRow>(pageId);
  if (!page) fail('not_found', 'That page does not exist.');
  return page;
}

interface Stored {
  parent: string | null;
  type: string;
  ref: string | null;
  createdAt: string;
  textLength: number;
}

export function saveBlocks(
  ctx: Ctx,
  input: { pageId: string; baseRevision: number; upserts: BlockInput[]; deletes: string[] },
): { revision: number; trashRequested: string[]; restoreRequested: string[]; changes: Changes } {
  return tx(ctx.db, () => {
    const db = ctx.db;
    const { pageId } = input;
    const page = loadPage(ctx, pageId);
    if (page.trashed_at !== null) fail('in_trash', 'This page is in the trash and cannot be changed.');
    if (page.is_locked) fail('locked', 'This page is locked.');
    if (input.baseRevision !== page.revision) {
      fail('stale', 'This page changed since it was loaded.', { currentRevision: page.revision });
    }

    const upserts = input.upserts ?? [];
    const deletes = input.deletes ?? [];
    const trashRequested: string[] = [];
    const restoreRequested: string[] = [];

    if (upserts.length === 0 && deletes.length === 0) {
      return { revision: page.revision, trashRequested, restoreRequested, changes: { pages: [], bodies: [], trash: false } };
    }

    // ----- stored blocks of this page -----
    const stored = new Map<string, Stored>();
    for (const r of db
      .prepare('select id, parent_block_id, type, ref_page_id, created_at, length(plain_text) as len from blocks where page_id = ?')
      .all<{ id: string; parent_block_id: string | null; type: string; ref_page_id: string | null; created_at: string; len: number }>(pageId)) {
      stored.set(r.id, { parent: r.parent_block_id, type: r.type, ref: r.ref_page_id, createdAt: r.created_at, textLength: r.len });
    }

    // ----- validate everything before writing -----
    const upsertById = new Map<string, BlockInput>();
    for (const u of upserts) {
      if (typeof u !== 'object' || u === null) fail('invalid', 'A block is malformed.');
      if (!isId(u.id)) fail('invalid', 'A block has a bad id.');
      if (upsertById.has(u.id)) fail('invalid', 'The same block is saved twice.', { blockId: u.id });
      upsertById.set(u.id, u);
      if (!(BLOCK_TYPES as readonly string[]).includes(u.type)) fail('invalid', `Unknown block type: ${String(u.type)}.`, { blockId: u.id });
      if (!isOrderKey(u.position)) fail('invalid', 'A block has a bad position.', { blockId: u.id });
      if (!isPlainObject(u.props)) fail('invalid', 'Block props must be an object.', { blockId: u.id });
      if (!isValidContent(u.content)) fail('invalid', 'Block content has the wrong shape.', { blockId: u.id });
      if (u.parentBlockId !== null && !isId(u.parentBlockId)) fail('invalid', 'A block has a bad parent id.', { blockId: u.id });
      const ref = u.refPageId ?? null;
      if (ref !== null && !isId(ref)) fail('invalid', 'A block has a bad page reference.', { blockId: u.id });
    }
    for (const d of deletes) {
      if (typeof d !== 'string') fail('invalid', 'A delete id is malformed.');
      if (upsertById.has(d)) fail('invalid', 'A block cannot be saved and deleted in the same save.', { blockId: d });
    }

    for (const u of upserts) {
      const existing = stored.get(u.id);
      if (!existing) {
        if (db.prepare('select 1 as x from blocks where id = ?').get(u.id)) {
          fail('invalid', 'That block belongs to another page.', { blockId: u.id });
        }
        if (isPageBlock(u.type)) fail('invalid', 'Sub-pages and databases are created through their own modules.', { blockId: u.id });
      } else {
        if (isPageBlock(u.type) !== isPageBlock(existing.type) || (isPageBlock(u.type) && u.type !== existing.type)) {
          fail('invalid', 'A sub-page block cannot change type.', { blockId: u.id });
        }
        if (isPageBlock(u.type) && (u.refPageId ?? null) !== existing.ref) {
          fail('invalid', 'A sub-page block cannot point at another page.', { blockId: u.id });
        }
      }
    }

    // Final tree: stored blocks, overlaid with the upserts, minus what the deletes remove.
    const finalParent = new Map<string, string | null>();
    for (const [id, s] of stored) finalParent.set(id, s.parent);
    for (const u of upserts) finalParent.set(u.id, u.parentBlockId);

    const explicitDeletes: string[] = []; // applied deletes (not child_page, on this page)
    for (const d of new Set(deletes)) {
      const s = stored.get(d);
      if (!s) continue;
      if (isPageBlock(s.type)) {
        if (s.ref !== null && !trashRequested.includes(s.ref)) trashRequested.push(s.ref);
        continue;
      }
      explicitDeletes.push(d);
    }

    const childrenOf = new Map<string, string[]>();
    for (const [id, p] of finalParent) {
      if (p === null) continue;
      const list = childrenOf.get(p);
      if (list) list.push(id);
      else childrenOf.set(p, [id]);
    }
    const removed = new Set<string>();
    {
      const stack = [...explicitDeletes];
      while (stack.length > 0) {
        const id = stack.pop()!;
        if (removed.has(id)) continue;
        removed.add(id);
        for (const k of childrenOf.get(id) ?? []) stack.push(k);
      }
    }

    const upsertType = new Map<string, string>();
    for (const u of upserts) upsertType.set(u.id, u.type);

    for (const u of upserts) {
      if (u.parentBlockId === null) continue;
      if (!finalParent.has(u.parentBlockId) || removed.has(u.parentBlockId)) {
        fail('invalid', 'The parent block does not exist on this page.', { blockId: u.id });
      }
      // A sub-page block is hidden while its page is in the trash, and anything nested
      // under it would vanish with it. So nothing may be placed inside one.
      const parentType = upsertType.get(u.parentBlockId) ?? stored.get(u.parentBlockId)?.type;
      if (parentType !== undefined && isPageBlock(parentType)) {
        fail('invalid', 'Nothing can be placed inside a sub-page block.', { blockId: u.id });
      }
      // no block may end up as its own ancestor
      let cur: string | null = u.parentBlockId;
      let steps = 0;
      while (cur !== null) {
        if (cur === u.id) fail('invalid', 'A block cannot be inside itself.', { blockId: u.id });
        cur = finalParent.get(cur) ?? null;
        steps += 1;
        if (steps > finalParent.size + 1) fail('invalid', 'The block tree has a loop.', { blockId: u.id });
      }
    }

    // Sub-page blocks under a removed block must not vanish with it (the sub-page seam):
    // keep them, hang them on the nearest surviving ancestor, and ask for the page to be trashed.
    const rescued: { id: string; parent: string | null }[] = [];
    for (const id of removed) {
      const s = stored.get(id);
      if (!s || !isPageBlock(s.type) || explicitDeletes.includes(id)) continue;
      let anc: string | null = finalParent.get(id) ?? null;
      while (anc !== null && removed.has(anc)) anc = finalParent.get(anc) ?? null;
      rescued.push({ id, parent: anc });
      if (s.ref !== null && !trashRequested.includes(s.ref)) trashRequested.push(s.ref);
    }
    for (const r of rescued) removed.delete(r.id);

    // ----- history: the page as it was, before this changes it -----
    let lost = 0;
    for (const id of removed) lost += stored.get(id)?.textLength ?? 0;
    for (const u of upserts) lost += Math.max(0, (stored.get(u.id)?.textLength ?? 0) - plainText(u.content).length);
    keepBefore(ctx, pageId, lost);

    // ----- write: upserts parents-first -----
    const now = iso(ctx);
    const touched: string[] = [];
    const pending = new Map(upsertById);
    const done = new Set<string>();
    while (pending.size > 0) {
      let progressed = false;
      for (const [id, u] of pending) {
        const p = u.parentBlockId;
        if (p !== null && pending.has(p)) continue;
        writeBlock(ctx, pageId, u, stored.get(id), now);
        pending.delete(id);
        done.add(id);
        touched.push(id);
        progressed = true;
      }
      if (!progressed) fail('invalid', 'The block tree has a loop.');
    }

    for (const r of rescued) {
      db.prepare('update blocks set parent_block_id = ?, updated_at = ? where id = ?').run(r.parent, now, r.id);
      touched.push(r.id);
    }

    // ----- deletes (children go by cascade) -----
    for (const id of explicitDeletes) db.prepare('delete from blocks where id = ?').run(id);
    for (const id of removed) touched.push(id);

    // ----- sub-page seam: restores asked by upserts -----
    for (const u of upserts) {
      if (!isPageBlock(u.type)) continue;
      const ref = stored.get(u.id)!.ref;
      if (ref === null) continue;
      const rp = db.prepare('select trashed_at from pages where id = ?').get<{ trashed_at: string | null }>(ref);
      if (rp && rp.trashed_at !== null && !restoreRequested.includes(ref)) restoreRequested.push(ref);
    }

    if (touched.length === 0) {
      return { revision: page.revision, trashRequested, restoreRequested, changes: { pages: [], bodies: [], trash: false } };
    }

    const revision = page.revision + 1;
    db.prepare('update pages set revision = ?, updated_at = ? where id = ?').run(revision, now, pageId);
    return {
      revision,
      trashRequested,
      restoreRequested,
      changes: { pages: [], bodies: [{ pageId, revision, blockIds: touched }], trash: false },
    };
  });
}

function writeBlock(ctx: Ctx, pageId: string, u: BlockInput, existing: Stored | undefined, now: string): void {
  const db = ctx.db;
  let ref = u.refPageId ?? null;
  if (ref !== null && !db.prepare('select 1 as x from pages where id = ?').get(ref)) ref = null; // the foreign key needs a real page
  const props = JSON.stringify(u.props);
  const content = JSON.stringify(u.content);
  const text = plainText(u.content);
  if (existing) {
    db.prepare(
      `update blocks set parent_block_id = ?, type = ?, props = ?, content = ?, plain_text = ?,
         ref_page_id = ?, position = ?, updated_at = ? where id = ?`,
    ).run(u.parentBlockId, u.type, props, content, text, ref, u.position, now, u.id);
  } else {
    db.prepare(
      `insert into blocks (id, page_id, parent_block_id, type, props, content, plain_text, ref_page_id, position, created_at, updated_at)
       values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(u.id, pageId, u.parentBlockId, u.type, props, content, text, ref, u.position, now, now);
  }

  // page_links
  db.prepare('delete from page_links where source_block_id = ?').run(u.id);
  const insertLink = (target: string, kind: string) => {
    if (!db.prepare('select 1 as x from pages where id = ?').get(target)) return;
    db.prepare(
      'insert or ignore into page_links (source_block_id, source_page_id, target_page_id, kind) values (?, ?, ?, ?)',
    ).run(u.id, pageId, target, kind);
  };
  for (const r of pageRefs(u.content)) insertLink(r.pageId, r.kind);
  if (u.type === 'link_to_page' && ref !== null) insertLink(ref, 'link_to_page');

  // block_files
  db.prepare('delete from block_files where block_id = ?').run(u.id);
  const fileId = u.props.fileId;
  if (typeof fileId === 'string' && db.prepare('select 1 as x from files where id = ?').get(fileId)) {
    db.prepare('insert or ignore into block_files (block_id, file_id) values (?, ?)').run(u.id, fileId);
  }
}

export function moveBlocksToPage(ctx: Ctx, input: { blockIds: string[]; targetPageId: string }): { changes: Changes } {
  return tx(ctx.db, () => {
    const db = ctx.db;
    const ids = input.blockIds ?? [];
    if (ids.length === 0) return { changes: { pages: [], bodies: [], trash: false } };
    const targetKind = db.prepare('select kind from pages where id = ?').get<{ kind: string }>(input.targetPageId);
    if (targetKind && targetKind.kind === 'database') fail('invalid', 'A database has no page body to move blocks into.', { pageId: input.targetPageId });

    const rows = new Map<string, { id: string; page_id: string; parent_block_id: string | null }>();
    for (const id of new Set(ids)) {
      const r = db.prepare('select id, page_id, parent_block_id from blocks where id = ?').get<{ id: string; page_id: string; parent_block_id: string | null }>(id);
      if (!r) fail('not_found', 'A block to move does not exist.', { blockId: id });
      rows.set(id, r);
    }
    const sourceId = [...rows.values()][0].page_id;
    if ([...rows.values()].some((r) => r.page_id !== sourceId)) fail('invalid', 'The blocks are not all on the same page.');
    if (input.targetPageId === sourceId) fail('invalid', 'The blocks are already on that page.');

    const source = loadPage(ctx, sourceId);
    if (source.trashed_at !== null) fail('in_trash', 'The source page is in the trash.');
    if (source.is_locked) fail('locked', 'The source page is locked.');
    const target = loadPage(ctx, input.targetPageId);
    if (target.trashed_at !== null) fail('target_trashed', 'The target page is in the trash.');
    if (target.is_locked) fail('locked', 'The target page is locked.');

    // whole subtree of every listed block
    const subtree = db
      .prepare(
        `with recursive sub(id, type) as (
           select id, type from blocks where id = ?
           union all
           select b.id, b.type from blocks b join sub on b.parent_block_id = sub.id
         ) select id, type from sub`,
      );
    const moving = new Set<string>();
    const memberOf = new Map<string, Set<string>>();
    for (const id of rows.keys()) {
      const set = new Set<string>();
      for (const s of subtree.all<{ id: string; type: string }>(id)) {
        if (isPageBlock(s.type)) fail('invalid', 'Sub-pages and databases move through the pages module.', { blockId: s.id });
        set.add(s.id);
        moving.add(s.id);
      }
      memberOf.set(id, set);
    }

    // a listed block that sits inside another listed block moves with it
    const topLevel: string[] = [];
    for (const id of new Set(ids)) {
      let inside = false;
      for (const [other, set] of memberOf) if (other !== id && set.has(id)) inside = true;
      if (!inside) topLevel.push(id);
    }

    const tops = db.prepare('select id, position from blocks where page_id = ? and parent_block_id is null').all<{ id: string; position: string }>(target.id);
    let last: string | null = null;
    for (const t of tops) if (last === null || t.position > last) last = t.position;
    const keys = keysBetween(last, null, topLevel.length);

    keepBefore(ctx, source.id);
    keepBefore(ctx, target.id);
    const now = iso(ctx);
    topLevel.forEach((id, i) => {
      db.prepare('update blocks set parent_block_id = null, position = ? where id = ?').run(keys[i], id);
    });
    for (const id of moving) {
      db.prepare('update blocks set page_id = ?, updated_at = ? where id = ?').run(target.id, now, id);
      db.prepare('update page_links set source_page_id = ? where source_block_id = ?').run(target.id, id);
    }

    const blockIds = [...moving];
    const srcRev = source.revision + 1;
    const tgtRev = target.revision + 1;
    db.prepare('update pages set revision = ?, updated_at = ? where id = ?').run(srcRev, now, source.id);
    db.prepare('update pages set revision = ?, updated_at = ? where id = ?').run(tgtRev, now, target.id);
    return {
      changes: {
        pages: [],
        bodies: [
          { pageId: source.id, revision: srcRev, blockIds },
          { pageId: target.id, revision: tgtRev, blockIds: [...blockIds] },
        ],
        trash: false,
      },
    };
  });
}
