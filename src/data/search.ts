// Full-text search over page titles and block text (FTS5), plus the index rebuild.
import { tx } from './db.ts';
import type { Ctx } from './context.ts';
import type { SqlValue } from './sqlite.ts';
import type { SearchApi, SearchResult } from './types.ts';

const HAS_WORD_CHAR = /[\p{L}\p{N}]/u;

/**
 * Turns what the user typed into a safe FTS5 MATCH expression, or null when nothing searchable
 * is left. Every term is wrapped in double quotes (inner quotes doubled), so FTS5 operators,
 * column filters, parentheses and the like in the user's text are only ever plain text.
 * "quoted phrases" stay phrases; the last unquoted word gets a prefix star; terms are ANDed.
 */
export function buildMatchQuery(text: string): string | null {
  // Control characters (a NUL above all) end the SQL string early inside SQLite; they are never searchable text.
  text = text.replace(/[\u0000-\u001f\u007f]/g, ' ');
  const terms: { text: string; quoted: boolean }[] = [];
  const re = /"([^"]*)"|(\S+)/gu;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    if (m[1] !== undefined) {
      const inner = m[1].trim();
      if (HAS_WORD_CHAR.test(inner)) terms.push({ text: inner, quoted: true });
    } else if (HAS_WORD_CHAR.test(m[2])) {
      terms.push({ text: m[2], quoted: false });
    }
  }
  if (terms.length === 0) return null;
  let lastWord = -1;
  terms.forEach((t, i) => {
    if (!t.quoted) lastWord = i;
  });
  return terms
    .map((t, i) => `"${t.text.replace(/"/g, '""')}"${i === lastWord ? '*' : ''}`)
    .join(' AND ');
}

type Sort = NonNullable<Parameters<SearchApi['searchPages']>[1]['sort']>;

interface Hit extends SearchResult {
  tier: number; // 0 = title match, 1 = block match
}

const ORDER_SQL: Record<Sort, (rank: string) => string> = {
  best: (rank) => `${rank} asc, p.updated_at desc, p.seq`,
  edited_desc: () => 'p.updated_at desc, p.seq',
  edited_asc: () => 'p.updated_at asc, p.seq',
  created_desc: () => 'p.created_at desc, p.seq',
  created_asc: () => 'p.created_at asc, p.seq',
};

export function searchPages(
  ctx: Ctx,
  input: { text: string; titleOnly?: boolean; inPageId?: string; from?: string; to?: string; sort?: Sort; limit?: number },
): SearchResult[] {
  const match = buildMatchQuery(input.text ?? '');
  if (match === null) return [];
  const sort: Sort = input.sort ?? 'best';
  const wanted = input.limit ?? 50;
  const limit = Number.isFinite(wanted) ? Math.min(500, Math.max(0, Math.floor(wanted))) : 50;
  if (limit === 0) return [];

  // filters shared by both queries
  const conds = ['p.trashed_at is null'];
  const filterParams: SqlValue[] = [];
  let withSql = '';
  const withParams: SqlValue[] = [];
  if (input.inPageId) {
    withSql =
      'with recursive sub(id) as (select id from pages where id = ? union all select c.id from pages c join sub on c.parent_id = sub.id) ';
    withParams.push(input.inPageId);
    conds.push('p.id in (select id from sub)');
  }
  if (input.from) {
    conds.push('p.updated_at >= ?');
    filterParams.push(input.from);
  }
  if (input.to) {
    conds.push('p.updated_at <= ?');
    // a bare date as the end of the range means the whole day
    filterParams.push(/^\d{4}-\d{2}-\d{2}$/.test(input.to) ? `${input.to}T23:59:59.999Z` : input.to);
  }
  const where = conds.join(' and ');

  type Row = { id: string; title: string; icon_emoji: string | null; updated_at: string; created_at: string; block_id?: string; snip?: string };
  const toHit = (r: Row, tier: number): Hit => ({
    pageId: r.id,
    title: r.title,
    iconEmoji: r.icon_emoji,
    blockId: tier === 0 ? null : (r.block_id as string),
    snippet: tier === 0 ? r.title : (r.snip as string),
    updatedAt: r.updated_at,
    createdAt: r.created_at,
    tier,
  });

  const titleRows = ctx.db
    .prepare(
      `${withSql}select p.id, p.title, p.icon_emoji, p.updated_at, p.created_at
       from pages_fts join pages p on p.seq = pages_fts.rowid
       where pages_fts match ? and ${where}
       order by ${ORDER_SQL[sort]('bm25(pages_fts)')} limit ?`,
    )
    .all<Row>(...withParams, match, ...filterParams, limit);
  const hits: Hit[] = titleRows.map((r) => toHit(r, 0));

  if (!input.titleOnly) {
    const blockRows = ctx.db
      .prepare(
        `${withSql}select p.id, p.title, p.icon_emoji, p.updated_at, p.created_at, b.id as block_id,
                snippet(blocks_fts, 0, '[', ']', '...', 12) as snip
         from blocks_fts
         join blocks b on b.seq = blocks_fts.rowid
         join pages p on p.id = b.page_id
         where blocks_fts match ? and ${where}
         order by ${ORDER_SQL[sort]('bm25(blocks_fts)')}, b.seq limit ?`,
      )
      .all<Row>(...withParams, match, ...filterParams, limit);
    for (const r of blockRows) hits.push(toHit(r, 1));
  }

  // 'best': titles first, then the SQL order (rank, newest). Other sorts: by the page's date,
  // and for the same date the title result comes first. Array.sort is stable.
  if (sort !== 'best') {
    const key = sort.startsWith('created') ? 'createdAt' : 'updatedAt';
    const dir = sort.endsWith('_asc') ? 1 : -1;
    hits.sort((a, b) => {
      if (a[key] !== b[key]) return a[key] < b[key] ? -dir : dir;
      return a.tier - b.tier;
    });
  }
  return hits.slice(0, limit).map(({ tier: _tier, ...rest }) => rest);
}

export function rebuildSearch(ctx: Ctx): { pages: number; blocks: number } {
  return tx(ctx.db, () => {
    ctx.db.exec("insert into pages_fts(pages_fts) values('rebuild')");
    ctx.db.exec("insert into blocks_fts(blocks_fts) values('rebuild')");
    const pages = ctx.db.prepare('select count(*) as c from pages').get<{ c: number }>()!.c;
    const blocks = ctx.db.prepare('select count(*) as c from blocks').get<{ c: number }>()!.c;
    return { pages, blocks };
  });
}
