// "@" suggestions and backlinks.
import type { Ctx } from './context.ts';
import type { PageSummary } from './types.ts';

export function suggestPages(ctx: Ctx, input: { text: string; limit?: number }): PageSummary[] {
  const limit = Math.max(0, Math.floor(input.limit ?? 10));
  const needle = (input.text ?? '').trim().toLowerCase();
  // Filtered here, not with SQL LIKE, so that case-insensitivity works beyond plain ASCII.
  const rows = ctx.db
    .prepare(
      `select p.id, p.parent_id, p.title, p.icon_emoji, p.icon_file_id, p.position, p.is_favourite, p.kind, p.data_source_id,
              exists (select 1 from pages c where c.parent_id = p.id and c.trashed_at is null and c.data_source_id is null) as has_children
       from pages p
       where p.trashed_at is null
       order by (p.last_opened_at is null), p.last_opened_at desc, p.updated_at desc, p.seq`,
    )
    .all<{
      id: string; parent_id: string | null; title: string; icon_emoji: string | null; icon_file_id: string | null;
      position: string; is_favourite: number; has_children: number; kind: string; data_source_id: string | null;
    }>();
  const starts: typeof rows = [];
  const contains: typeof rows = [];
  for (const r of rows) {
    const t = r.title.toLowerCase();
    if (needle === '' || t.startsWith(needle)) starts.push(r);
    else if (t.includes(needle)) contains.push(r);
  }
  return [...starts, ...contains].slice(0, limit).map((r) => ({
    id: r.id,
    parentId: r.parent_id,
    title: r.title,
    iconEmoji: r.icon_emoji,
    iconFileId: r.icon_file_id,
    position: r.position,
    isFavourite: r.is_favourite === 1,
    hasChildren: r.has_children === 1,
    kind: r.kind === 'database' ? ('database' as const) : ('page' as const),
    isRow: r.data_source_id !== null,
  }));
}

export function listBacklinks(
  ctx: Ctx,
  pageId: string,
): { pageId: string; title: string; blockId: string; kind: 'mention' | 'link_to_page' | 'text_link' }[] {
  return ctx.db
    .prepare(
      `select l.source_page_id as page_id, p.title, l.source_block_id as block_id, l.kind
       from page_links l join pages p on p.id = l.source_page_id
       where l.target_page_id = ? and p.trashed_at is null
       order by p.updated_at desc, p.seq, l.source_block_id, l.kind`,
    )
    .all<{ page_id: string; title: string; block_id: string; kind: 'mention' | 'link_to_page' | 'text_link' }>(pageId)
    .map((r) => ({ pageId: r.page_id, title: r.title, blockId: r.block_id, kind: r.kind }));
}

/**
 * What a mention or link shows for a page: its title, icon and whether it is in the trash.
 * Reading it never stamps the page as opened (page.get does). Null when the page is gone.
 */
export function pageLabel(ctx: Ctx, pageId: string): { id: string; title: string; iconEmoji: string | null; trashed: boolean; isDatabase: boolean } | null {
  const r = ctx.db
    .prepare('select id, title, icon_emoji, trashed_at, kind from pages where id = ?')
    .get<{ id: string; title: string; icon_emoji: string | null; trashed_at: string | null; kind: string }>(pageId);
  if (!r) return null;
  return { id: r.id, title: r.title, iconEmoji: r.icon_emoji, trashed: r.trashed_at !== null, isDatabase: r.kind === 'database' };
}
