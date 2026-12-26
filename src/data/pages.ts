// Pages: create, read, update, move, duplicate, favourites, recent, breadcrumb.
// The sub-page block (a 'child_page' row in blocks) is kept in step here.
import type { Ctx } from './context.ts';
import { iso } from './context.ts';
import { tx } from './db.ts';
import { fail } from './errors.ts';
import { uuidv7 } from './ids.ts';
import { isOrderKey, keyBetween } from './order.ts';
import type { Changes, Page, PageSummary } from './types.ts';

type Row = Record<string, any>;

// ---------- shared helpers (also used by trash.ts) ----------

export function rowToPage(r: Row): Page {
  return {
    id: r.id,
    parentId: r.parent_id ?? null,
    title: r.title,
    iconEmoji: r.icon_emoji ?? null,
    iconFileId: r.icon_file_id ?? null,
    coverFileId: r.cover_file_id ?? null,
    position: r.position,
    isFavourite: r.is_favourite === 1,
    favouritePosition: r.favourite_position ?? null,
    font: r.font,
    smallText: r.small_text === 1,
    fullWidth: r.full_width === 1,
    isLocked: r.is_locked === 1,
    revision: Number(r.revision),
    trashedAt: r.trashed_at ?? null,
    trashedRootId: r.trashed_root_id ?? null,
    lastOpenedAt: r.last_opened_at ?? null,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    kind: r.kind === 'database' ? 'database' : 'page',
    dataSourceId: r.data_source_id ?? null,
  };
}

// Database rows are pages under their database page, but they are not sub-pages: the tree,
// the sidebar and "has children" leave them out (they show in the database's views instead).
const SUMMARY_COLS = `p.id, p.parent_id, p.title, p.icon_emoji, p.icon_file_id, p.position, p.is_favourite, p.kind,
  exists (select 1 from pages c where c.parent_id = p.id and c.trashed_at is null and c.data_source_id is null) as has_children`;

export function rowToSummary(r: Row): PageSummary {
  return {
    id: r.id,
    parentId: r.parent_id ?? null,
    title: r.title,
    iconEmoji: r.icon_emoji ?? null,
    iconFileId: r.icon_file_id ?? null,
    position: r.position,
    isFavourite: r.is_favourite === 1,
    hasChildren: Number(r.has_children) === 1,
    kind: r.kind === 'database' ? 'database' : 'page',
  };
}

export function summarySql(): string {
  return SUMMARY_COLS;
}

export function getRow(ctx: Ctx, pageId: string): Row {
  const row = ctx.db.prepare('select * from pages where id = ?').get<Row>(pageId);
  if (!row) fail('not_found', 'That page does not exist.', { pageId });
  return row;
}

export function lastSiblingPosition(ctx: Ctx, parentId: string | null, exceptId?: string): string | null {
  const row = ctx.db
    .prepare('select position from pages where parent_id is ? and id <> ? order by position desc, id desc limit 1')
    .get<{ position: string }>(parentId, exceptId ?? '');
  return row ? row.position : null;
}

function emptyChanges(): Changes {
  return { pages: [], bodies: [], trash: false };
}

/** revision + 1 and updated_at; returns the new revision. */
export function bumpRevision(ctx: Ctx, pageId: string): number {
  ctx.db.prepare('update pages set revision = revision + 1, updated_at = ? where id = ?').run(iso(ctx), pageId);
  return Number(ctx.db.prepare('select revision from pages where id = ?').get<{ revision: number }>(pageId)!.revision);
}

function lastTopBlockPosition(ctx: Ctx, pageId: string): string | null {
  const row = ctx.db
    .prepare('select position from blocks where page_id = ? and parent_block_id is null order by position desc, id desc limit 1')
    .get<{ position: string }>(pageId);
  return row ? row.position : null;
}

function insertChildBlock(ctx: Ctx, parentPageId: string, subPageId: string, position: string): string {
  const id = uuidv7();
  const now = iso(ctx);
  ctx.db
    .prepare(
      `insert into blocks (id, page_id, parent_block_id, type, props, content, plain_text, ref_page_id, position, created_at, updated_at)
       values (?, ?, null, 'child_page', '{}', '[]', '', ?, ?, ?, ?)`,
    )
    .run(id, parentPageId, subPageId, position, now, now);
  return id;
}

/** The sub-page block of a page, wherever it lives. */
export function findChildBlock(ctx: Ctx, subPageId: string): { id: string; page_id: string; position: string } | undefined {
  return ctx.db
    .prepare("select id, page_id, position from blocks where type in ('child_page', 'child_database') and ref_page_id = ? order by seq limit 1")
    .get<{ id: string; page_id: string; position: string }>(subPageId);
}

function pushBody(changes: Changes, pageId: string, revision: number, blockId: string): void {
  const hit = changes.bodies.find((b) => b.pageId === pageId);
  if (hit) {
    hit.revision = revision;
    if (!hit.blockIds.includes(blockId)) hit.blockIds.push(blockId);
  } else {
    changes.bodies.push({ pageId, revision, blockIds: [blockId] });
  }
}

function checkPosition(position: unknown): string {
  if (!isOrderKey(position)) fail('invalid', 'That is not a valid position.', { position: String(position) });
  return position;
}

// ---------- PagesApi ----------

export function createPage(ctx: Ctx, input: { parentId: string | null; position?: string; title?: string }): { page: Page; changes: Changes } {
  return tx(ctx.db, () => {
    const parentId = input.parentId ?? null;
    if (parentId !== null) {
      const parent = getRow(ctx, parentId);
      if (parent.trashed_at !== null) fail('target_trashed', 'That page is in the trash.', { pageId: parentId });
      if (parent.kind === 'database') fail('invalid', 'A database holds rows, not sub-pages. Add a row instead.', { pageId: parentId });
    }
    if (input.title !== undefined && typeof input.title !== 'string') fail('invalid', 'The title must be text.');
    const position = input.position !== undefined ? checkPosition(input.position) : keyBetween(lastSiblingPosition(ctx, parentId), null);
    const id = uuidv7();
    const now = iso(ctx);
    ctx.db
      .prepare('insert into pages (id, parent_id, title, position, created_at, updated_at) values (?, ?, ?, ?, ?, ?)')
      .run(id, parentId, input.title ?? '', position, now, now);

    const changes = emptyChanges();
    changes.pages.push(id);
    if (parentId !== null) {
      const blockId = insertChildBlock(ctx, parentId, id, keyBetween(lastTopBlockPosition(ctx, parentId), null));
      pushBody(changes, parentId, bumpRevision(ctx, parentId), blockId);
    }
    return { page: rowToPage(getRow(ctx, id)), changes };
  });
}

export function getPage(ctx: Ctx, pageId: string): Page {
  return rowToPage(getRow(ctx, pageId));
}

export function markOpened(ctx: Ctx, pageId: string): void {
  getRow(ctx, pageId);
  ctx.db.prepare('update pages set last_opened_at = ? where id = ?').run(iso(ctx), pageId);
}

export function updatePage(
  ctx: Ctx,
  input: {
    pageId: string;
    title?: string;
    iconEmoji?: string | null;
    iconFileId?: string | null;
    coverFileId?: string | null;
    font?: Page['font'];
    smallText?: boolean;
    fullWidth?: boolean;
    isLocked?: boolean;
  },
): { page: Page; changes: Changes } {
  return tx(ctx.db, () => {
    const row = getRow(ctx, input.pageId);
    if (row.trashed_at !== null) fail('in_trash', 'That page is in the trash.', { pageId: input.pageId });

    const sets: string[] = [];
    const params: (string | number | null)[] = [];
    const set = (col: string, value: string | number | null) => {
      sets.push(`${col} = ?`);
      params.push(value);
    };
    const fileMustExist = (fileId: string) => {
      if (!ctx.db.prepare('select 1 as x from files where id = ?').get(fileId)) fail('invalid', 'That file does not exist.', { fileId });
    };

    if (input.title !== undefined) {
      if (typeof input.title !== 'string') fail('invalid', 'The title must be text.');
      set('title', input.title);
    }
    const emoji = input.iconEmoji;
    const iconFile = input.iconFileId;
    if (emoji != null && iconFile != null) fail('invalid', 'A page has an emoji icon or a picture icon, not both.');
    if (emoji !== undefined) {
      set('icon_emoji', emoji);
      if (emoji !== null) set('icon_file_id', null);
    }
    if (iconFile !== undefined) {
      if (iconFile !== null) {
        fileMustExist(iconFile);
        set('icon_emoji', null);
      }
      set('icon_file_id', iconFile);
    }
    if (input.coverFileId !== undefined) {
      if (input.coverFileId !== null) fileMustExist(input.coverFileId);
      set('cover_file_id', input.coverFileId);
    }
    if (input.font !== undefined) {
      if (input.font !== 'default' && input.font !== 'serif' && input.font !== 'mono') fail('invalid', 'Unknown font.', { font: String(input.font) });
      set('font', input.font);
    }
    if (input.smallText !== undefined) set('small_text', input.smallText ? 1 : 0);
    if (input.fullWidth !== undefined) set('full_width', input.fullWidth ? 1 : 0);
    if (input.isLocked !== undefined) set('is_locked', input.isLocked ? 1 : 0);

    const changes = emptyChanges();
    if (sets.length > 0) {
      set('updated_at', iso(ctx));
      // A column set twice (icon fields) keeps its last value: build a de-duplicated list.
      const last = new Map<string, string | number | null>();
      sets.forEach((s, i) => last.set(s.split(' = ')[0], params[i]));
      const cols = [...last.keys()];
      ctx.db.prepare(`update pages set ${cols.map((c) => `${c} = ?`).join(', ')} where id = ?`).run(...cols.map((c) => last.get(c)!), input.pageId);
      changes.pages.push(input.pageId);
    }
    return { page: rowToPage(getRow(ctx, input.pageId)), changes };
  });
}

export function listChildren(ctx: Ctx, parentId: string | null): PageSummary[] {
  return ctx.db
    .prepare(`select ${SUMMARY_COLS} from pages p where p.parent_id is ? and p.trashed_at is null and p.data_source_id is null order by p.position, p.id`)
    .all<Row>(parentId)
    .map(rowToSummary);
}

export function movePage(ctx: Ctx, input: { pageId: string; newParentId: string | null; position?: string }): { page: Page; changes: Changes } {
  return tx(ctx.db, () => {
    const page = getRow(ctx, input.pageId);
    if (page.trashed_at !== null) fail('in_trash', 'That page is in the trash.', { pageId: input.pageId });
    const newParentId = input.newParentId ?? null;
    const oldParentId: string | null = page.parent_id ?? null;
    if (page.data_source_id != null && newParentId !== oldParentId) {
      fail('invalid', 'A database row stays in its database.', { pageId: input.pageId });
    }
    if (input.position !== undefined) checkPosition(input.position);

    if (newParentId !== null) {
      const target = getRow(ctx, newParentId);
      const inside = ctx.db
        .prepare(
          `with recursive up(id) as (
             select ? union all select p.parent_id from pages p join up on p.id = up.id where p.parent_id is not null
           ) select 1 as x from up where id = ?`,
        )
        .get(newParentId, input.pageId);
      if (inside) fail('inside_itself', 'A page cannot be moved inside itself or one of its own sub-pages.', { pageId: input.pageId, newParentId });
      if (target.trashed_at !== null) fail('target_trashed', 'That page is in the trash.', { pageId: newParentId });
      if (target.kind === 'database' && newParentId !== oldParentId) {
        fail('invalid', 'A database holds rows, not sub-pages.', { pageId: newParentId });
      }
    }

    const position = input.position ?? keyBetween(lastSiblingPosition(ctx, newParentId, input.pageId), null);
    ctx.db.prepare('update pages set parent_id = ?, position = ? where id = ?').run(newParentId, position, input.pageId);

    const changes = emptyChanges();
    changes.pages.push(input.pageId);
    if (newParentId !== oldParentId) {
      const old = findChildBlock(ctx, input.pageId);
      if (old) {
        if (newParentId === null) {
          ctx.db.prepare('delete from blocks where id = ?').run(old.id);
        } else {
          ctx.db
            .prepare('update blocks set page_id = ?, parent_block_id = null, position = ?, updated_at = ? where id = ?')
            .run(newParentId, keyBetween(lastTopBlockPosition(ctx, newParentId), null), iso(ctx), old.id);
        }
        if (old.page_id !== newParentId) pushBody(changes, old.page_id, bumpRevision(ctx, old.page_id), old.id);
      }
      if (newParentId !== null) {
        const blockId = old ? old.id : insertChildBlock(ctx, newParentId, input.pageId, keyBetween(lastTopBlockPosition(ctx, newParentId), null));
        pushBody(changes, newParentId, bumpRevision(ctx, newParentId), blockId);
      } else if (page.kind === 'database') {
        // an inline database moved to the top level has no page to sit in: it becomes a full page
        ctx.db.prepare('update databases set is_inline = 0, updated_at = ? where page_id = ?').run(iso(ctx), input.pageId);
      }
    }
    return { page: rowToPage(getRow(ctx, input.pageId)), changes };
  });
}

export function duplicatePage(ctx: Ctx, pageId: string): { page: Page; changes: Changes } {
  return tx(ctx.db, () => {
    const orig = getRow(ctx, pageId);
    if (orig.trashed_at !== null) fail('in_trash', 'That page is in the trash.', { pageId });
    // D0: copying databases (their properties, views and row values) is not built yet; refuse
    // rather than make a half copy whose rows would lose their values.
    const holdsDatabase = ctx.db
      .prepare(
        `with recursive sub(id) as (select ? union all select p.id from pages p join sub on p.parent_id = sub.id)
         select 1 as x from pages p join sub on sub.id = p.id where p.kind = 'database' or p.data_source_id is not null limit 1`,
      )
      .get(pageId);
    if (holdsDatabase) fail('invalid', 'Pages that hold a database, and database rows, cannot be duplicated yet.', { pageId });
    const now = iso(ctx);

    // 1. the pages to copy: the page and its sub-pages that are not in the trash, parents first
    const rows: Row[] = [orig];
    for (let i = 0; i < rows.length; i += 1) {
      rows.push(...ctx.db.prepare('select * from pages where parent_id = ? and trashed_at is null order by position, id').all<Row>(rows[i].id));
    }
    const pageMap = new Map<string, string>();
    for (const r of rows) pageMap.set(r.id, uuidv7());

    const next = ctx.db
      .prepare('select position from pages where parent_id is ? and position > ? order by position, id limit 1')
      .get<{ position: string }>(orig.parent_id ?? null, orig.position);
    const topPosition = keyBetween(orig.position, next ? next.position : null);

    const insPage = ctx.db.prepare(
      `insert into pages (id, parent_id, title, icon_emoji, icon_file_id, cover_file_id, position, font, small_text, full_width, is_locked, created_at, updated_at)
       values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const r of rows) {
      const isTop = r.id === orig.id;
      insPage.run(
        pageMap.get(r.id)!,
        isTop ? (orig.parent_id ?? null) : pageMap.get(r.parent_id)!,
        isTop ? `${r.title} (copy)` : r.title,
        r.icon_emoji ?? null,
        r.icon_file_id ?? null,
        r.cover_file_id ?? null,
        isTop ? topPosition : r.position,
        r.font,
        r.small_text,
        r.full_width,
        r.is_locked,
        now,
        now,
      );
    }

    // 2. blocks of every copied page
    const blockMap = new Map<string, string>();
    const blocks: Row[] = [];
    for (const r of rows) {
      for (const b of ctx.db.prepare('select * from blocks where page_id = ? order by seq').all<Row>(r.id)) {
        if (b.type === 'child_page' && !(b.ref_page_id != null && pageMap.has(b.ref_page_id))) continue; // trashed or missing sub-page
        blocks.push(b);
        blockMap.set(b.id, uuidv7());
      }
    }
    const insBlock = ctx.db.prepare(
      `insert into blocks (id, page_id, parent_block_id, type, props, content, plain_text, ref_page_id, position, created_at, updated_at)
       values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const byId = new Map<string, Row>(blocks.map((b) => [b.id, b]));
    const done = new Set<string>();
    const insertBlock = (b: Row): void => {
      if (done.has(b.id)) return;
      done.add(b.id);
      const parent = b.parent_block_id != null ? byId.get(b.parent_block_id) : undefined;
      if (parent) insertBlock(parent);
      insBlock.run(
        blockMap.get(b.id)!,
        pageMap.get(b.page_id)!,
        parent ? blockMap.get(parent.id)! : null,
        b.type,
        b.props,
        b.content,
        b.plain_text,
        b.type === 'child_page' ? pageMap.get(b.ref_page_id)! : (b.ref_page_id ?? null),
        b.position,
        now,
        now,
      );
    };
    for (const b of blocks) insertBlock(b);

    // 3. page_links and block_files of the copied blocks
    const selLinks = ctx.db.prepare('select * from page_links where source_block_id = ?');
    const insLink = ctx.db.prepare('insert or ignore into page_links (source_block_id, source_page_id, target_page_id, kind) values (?, ?, ?, ?)');
    const selFiles = ctx.db.prepare('select file_id from block_files where block_id = ?');
    const insFile = ctx.db.prepare('insert or ignore into block_files (block_id, file_id) values (?, ?)');
    for (const b of blocks) {
      const nb = blockMap.get(b.id)!;
      for (const l of selLinks.all<Row>(b.id)) insLink.run(nb, pageMap.get(b.page_id)!, l.target_page_id, l.kind);
      for (const f of selFiles.all<Row>(b.id)) insFile.run(nb, f.file_id);
    }

    // 4. the top copy's own sub-page block in the parent, right after the original's
    const newId = pageMap.get(orig.id)!;
    const changes = emptyChanges();
    changes.pages.push(...rows.map((r) => pageMap.get(r.id)!));
    if (orig.parent_id != null) {
      const origBlock = findChildBlock(ctx, orig.id);
      let blockPos: string;
      if (origBlock && origBlock.page_id === orig.parent_id) {
        const nb = ctx.db
          .prepare('select position from blocks where page_id = ? and parent_block_id is null and position > ? order by position, id limit 1')
          .get<{ position: string }>(orig.parent_id, origBlock.position);
        blockPos = keyBetween(origBlock.position, nb ? nb.position : null);
      } else {
        blockPos = keyBetween(lastTopBlockPosition(ctx, orig.parent_id), null);
      }
      const blockId = insertChildBlock(ctx, orig.parent_id, newId, blockPos);
      pushBody(changes, orig.parent_id, bumpRevision(ctx, orig.parent_id), blockId);
    }
    return { page: rowToPage(getRow(ctx, newId)), changes };
  });
}

export function setFavourite(ctx: Ctx, input: { pageId: string; on: boolean; position?: string }): { page: Page; changes: Changes } {
  return tx(ctx.db, () => {
    const row = getRow(ctx, input.pageId);
    if (row.trashed_at !== null) fail('in_trash', 'That page is in the trash.', { pageId: input.pageId });
    if (input.position !== undefined) checkPosition(input.position);
    if (input.on) {
      let pos: string;
      if (input.position !== undefined) pos = input.position;
      else if (row.is_favourite === 1 && row.favourite_position != null) pos = row.favourite_position;
      else {
        const last = ctx.db
          .prepare('select favourite_position as p from pages where is_favourite = 1 and id <> ? and favourite_position is not null order by favourite_position desc, id desc limit 1')
          .get<{ p: string }>(input.pageId);
        pos = keyBetween(last ? last.p : null, null);
      }
      ctx.db.prepare('update pages set is_favourite = 1, favourite_position = ? where id = ?').run(pos, input.pageId);
    } else {
      ctx.db.prepare('update pages set is_favourite = 0, favourite_position = null where id = ?').run(input.pageId);
    }
    const changes = emptyChanges();
    changes.pages.push(input.pageId);
    return { page: rowToPage(getRow(ctx, input.pageId)), changes };
  });
}

export function listFavourites(ctx: Ctx): PageSummary[] {
  return ctx.db
    .prepare(`select ${SUMMARY_COLS} from pages p where p.is_favourite = 1 and p.trashed_at is null order by p.favourite_position, p.id`)
    .all<Row>()
    .map(rowToSummary);
}

export function listRecent(ctx: Ctx, limit: number): PageSummary[] {
  const n = Math.max(0, Math.floor(Number(limit)));
  return ctx.db
    .prepare(
      `select ${SUMMARY_COLS} from pages p where p.last_opened_at is not null and p.trashed_at is null
       order by p.last_opened_at desc, p.id desc limit ?`,
    )
    .all<Row>(n)
    .map(rowToSummary);
}

export function pagePath(ctx: Ctx, pageId: string): PageSummary[] {
  getRow(ctx, pageId);
  const sel = ctx.db.prepare(`select ${SUMMARY_COLS} from pages p where p.id = ?`);
  const path: PageSummary[] = [];
  let cur: string | null = pageId;
  const seen = new Set<string>();
  while (cur !== null && !seen.has(cur)) {
    seen.add(cur);
    const r: Row | undefined = sel.get<Row>(cur);
    if (!r) break;
    path.unshift(rowToSummary(r));
    cur = r.parent_id ?? null;
  }
  return path;
}
