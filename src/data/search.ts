// Full-text search over page titles and block text (FTS5), plus the index rebuild.
import { tx } from './db.ts';
import type { Ctx } from './context.ts';
import type { PropertyType } from './dbtypes.ts';
import { plainText } from './propertyTypes.ts';
import type { SqlValue } from './sqlite.ts';
import type { SearchApi, SearchResult } from './types.ts';

const HAS_WORD_CHAR = /[\p{L}\p{N}]/u;

interface Term {
  text: string;
  /** The last unquoted word: what is still being typed, so it may be only the start of a word. */
  prefix: boolean;
}

/**
 * The words and "quoted phrases" of what was typed. Only terms with a letter or digit can be asked
 * from the word index; with `all`, the rest (emoji, symbols) is given too.
 */
function termsOf(text: string, all = false): Term[] {
  // Control characters (a NUL above all) end the SQL string early inside SQLite; they are never searchable text.
  text = text.replace(/[\u0000-\u001f\u007f]/g, ' ').normalize('NFC');
  const terms: (Term & { quoted: boolean })[] = [];
  const re = /"([^"]*)"|(\S+)/gu;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    const t = (m[1] ?? m[2] ?? '').trim();
    if (t !== '' && (all || HAS_WORD_CHAR.test(t))) terms.push({ text: t, quoted: m[1] !== undefined, prefix: false });
  }
  for (let i = terms.length - 1; i >= 0; i -= 1) {
    if (terms[i]!.quoted) continue;
    terms[i]!.prefix = true;
    break;
  }
  return terms;
}

/** One term as an FTS5 string: quoted (inner quotes doubled), so operators in it are only plain text. */
function ftsTerm(t: Term): string {
  return `"${t.text.replace(/"/g, '""')}"${t.prefix ? '*' : ''}`;
}

/** What was typed as a safe FTS5 MATCH expression (every term must be there), or null when nothing in it is a word. */
export function buildMatchQuery(text: string): string | null {
  const terms = termsOf(text);
  return terms.length === 0 ? null : terms.map(ftsTerm).join(' AND ');
}

/** Scripts written without spaces: a word index only finds the start of a run, so they are also looked for as text. */
const NO_SPACES = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;

function fold(text: string): string {
  return text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').normalize('NFC').toLowerCase();
}

const WORD = /[\p{L}\p{N}\p{M}\u200c\u200d]/u;

/** Does the text hold the term as a word (or as the start of one)? `loose`: anywhere at all. */
function holds(folded: string, term: Term, loose: boolean): boolean {
  const want = fold(term.text);
  for (let at = folded.indexOf(want); at >= 0; at = folded.indexOf(want, at + 1)) {
    if (loose) return true;
    const before = folded.slice(0, at).match(/.$/su)?.[0] ?? '';
    const after = folded.slice(at + want.length).match(/^./su)?.[0] ?? '';
    if (!WORD.test(before) && (term.prefix || !WORD.test(after))) return true;
  }
  return false;
}

/** A short piece of the text around the first term in it, the match in [brackets] like the index gives it. */
function snippetOf(text: string, terms: Term[]): string {
  const low = text.toLowerCase();
  for (const t of terms) {
    const at = low.indexOf(t.text.toLowerCase());
    if (at < 0 || low.length !== text.length) continue;
    const from = Math.max(0, at - 30);
    const to = Math.min(text.length, at + t.text.length + 50);
    return `${from > 0 ? '...' : ''}${text.slice(from, at)}[${text.slice(at, at + t.text.length)}]${text.slice(at + t.text.length, to)}${to < text.length ? '...' : ''}`;
  }
  return text.length > 80 ? `${text.slice(0, 80)}...` : text;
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
  const typed = input.text ?? '';
  const match = buildMatchQuery(typed);
  if (termsOf(typed, true).length === 0) return [];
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

  const titleRows = match === null ? [] : ctx.db
    .prepare(
      `${withSql}select p.id, p.title, p.icon_emoji, p.updated_at, p.created_at
       from pages_fts join pages p on p.seq = pages_fts.rowid
       where pages_fts match ? and ${where}
       order by ${ORDER_SQL[sort]('bm25(pages_fts)')} limit ?`,
    )
    .all<Row>(...withParams, match, ...filterParams, limit);
  const hits: Hit[] = titleRows.map((r) => toHit(r, 0));

  if (!input.titleOnly && match !== null) {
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

  for (const h of elsewhere(ctx, typed, input.titleOnly === true, hits, { withSql, withParams, where, filterParams }, limit)) hits.push(h);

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

interface Scope {
  withSql: string;
  withParams: SqlValue[];
  where: string;
  filterParams: SqlValue[];
}

/**
 * Pages the two index queries cannot see: the words are spread over the title, several lines and the
 * row's properties; or a word stands inside a run without spaces (Chinese, Thai); or it is an emoji.
 */
function elsewhere(ctx: Ctx, typed: string, titleOnly: boolean, have: Hit[], scope: Scope, limit: number): Hit[] {
  const { withSql, withParams, where, filterParams } = scope;
  // whole words first; as loose text when no word matched, or when the script has no spaces
  const loose = have.length === 0 || NO_SPACES.test(typed) || termsOf(typed).length !== termsOf(typed, true).length;
  const terms = termsOf(typed, true);
  const found = new Set(have.map((h) => h.pageId));

  const values = titleOnly ? new Map<string, string>() : propertyText(ctx, scope);
  const pagesFor = (t: Term, asText: boolean): Set<string> => {
    const out = new Set<string>();
    const add = (rows: { id: string }[]): void => rows.forEach((r) => out.add(r.id));
    if (asText) {
      const like = `%${t.text.replace(/[\\%_]/g, '\\$&')}%`;
      add(ctx.db.prepare(`${withSql}select p.id from pages p where p.title like ? escape '\\' and ${where}`).all<{ id: string }>(...withParams, like, ...filterParams));
      if (!titleOnly) {
        add(ctx.db.prepare(`${withSql}select distinct p.id from blocks b join pages p on p.id = b.page_id where b.plain_text like ? escape '\\' and ${where}`).all<{ id: string }>(...withParams, like, ...filterParams));
      }
    } else {
      const q = ftsTerm(t);
      add(ctx.db.prepare(`${withSql}select p.id from pages_fts join pages p on p.seq = pages_fts.rowid where pages_fts match ? and ${where}`).all<{ id: string }>(...withParams, q, ...filterParams));
      if (!titleOnly) {
        add(
          ctx.db
            .prepare(`${withSql}select distinct p.id from blocks_fts join blocks b on b.seq = blocks_fts.rowid join pages p on p.id = b.page_id where blocks_fts match ? and ${where}`)
            .all<{ id: string }>(...withParams, q, ...filterParams),
        );
      }
    }
    for (const [id, text] of values) if (holds(fold(text), t, asText)) out.add(id);
    return out;
  };
  const every = (asText: boolean): string[] => {
    let ids: string[] | null = null;
    for (const t of terms) {
      const here = pagesFor(t, asText);
      ids = ids === null ? [...here] : (ids as string[]).filter((id) => here.has(id));
      if (ids.length === 0) return [];
    }
    return ids ?? [];
  };
  const ids = new Set(terms.every((t) => HAS_WORD_CHAR.test(t.text)) ? every(false) : []);
  if (loose && ids.size === 0) for (const id of every(true)) ids.add(id);
  else if (NO_SPACES.test(typed)) for (const id of every(true)) ids.add(id);

  const page = ctx.db.prepare('select id, title, icon_emoji, updated_at, created_at from pages where id = ?');
  const blocks = ctx.db.prepare("select id, plain_text from blocks where page_id = ? and plain_text <> '' order by position, seq");
  const out: Hit[] = [];
  const fresh = [...ids].filter((id) => !found.has(id)).map((id) => page.get<{ id: string; title: string; icon_emoji: string | null; updated_at: string; created_at: string }>(id)!);
  fresh.sort((a, b) => (a.updated_at === b.updated_at ? 0 : a.updated_at < b.updated_at ? 1 : -1));
  for (const p of fresh.slice(0, limit)) {
    const inText = (text: string): number => terms.filter((t) => fold(text).includes(fold(t.text))).length;
    let best: { score: number; blockId: string | null; text: string } = { score: inText(p.title), blockId: null, text: p.title };
    const whole = best.score === terms.length;
    if (!titleOnly && !whole) {
      const value = values.get(p.id) ?? '';
      if (inText(value) > 0) best = { score: inText(value), blockId: null, text: value };
      let top = 0;
      for (const b of blocks.all<{ id: string; plain_text: string }>(p.id)) {
        const n = inText(b.plain_text);
        if (n > top && n >= best.score - (best.text === p.title ? 1 : 0)) {
          top = n;
          best = { score: n, blockId: b.id, text: b.plain_text };
        }
      }
    }
    out.push({
      pageId: p.id,
      title: p.title,
      iconEmoji: p.icon_emoji,
      blockId: best.blockId,
      snippet: whole ? p.title : snippetOf(best.text, terms),
      updatedAt: p.updated_at,
      createdAt: p.created_at,
      tier: whole ? 0 : 1,
    });
  }
  return out;
}

/** The readable text of each row's own properties (the title is in the index already). */
function propertyText(ctx: Ctx, scope: Scope): Map<string, string> {
  const out = new Map<string, string>();
  const props = new Map<string, { type: PropertyType; config: Record<string, unknown> }>();
  for (const r of ctx.db.prepare("select id, type, config from properties where deleted_at is null and type not in ('title', 'checkbox', 'created_time', 'last_edited_time')").all<{ id: string; type: PropertyType; config: string }>()) {
    props.set(r.id, { type: r.type, config: JSON.parse(r.config) as Record<string, unknown> });
  }
  if (props.size === 0) return out;
  const rows = ctx.db
    .prepare(`${scope.withSql}select v.page_id, v.property_id, v.value from property_values v join pages p on p.id = v.page_id where ${scope.where}`)
    .all<{ page_id: string; property_id: string; value: string }>(...scope.withParams, ...scope.filterParams);
  for (const r of rows) {
    const prop = props.get(r.property_id);
    if (!prop) continue;
    const text = plainText(prop.type, prop.config, JSON.parse(r.value));
    if (text !== '') out.set(r.page_id, out.has(r.page_id) ? `${out.get(r.page_id)} · ${text}` : text);
  }
  return out;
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
