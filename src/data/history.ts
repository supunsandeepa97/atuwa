// Older versions of a page. A version is the page's body as it was BEFORE a change, so the newest
// text is always the page itself and no timer is needed:
//   - the first change after a pause keeps the page as the last sitting left it
//   - while someone keeps writing, one version every SPACING_MS
//   - a change that takes away a lot of text at once always keeps one first
//   - putting a version back keeps the present page first, so that can be undone too
import { createHash } from 'node:crypto';
import { deflateSync, inflateSync } from 'node:zlib';
import { isPageBlock, listBlocks, saveBlocks } from './blocks.ts';
import type { Ctx } from './context.ts';
import { iso } from './context.ts';
import { tx } from './db.ts';
import { fail } from './errors.ts';
import { uuidv7 } from './ids.ts';
import { keysBetween } from './order.ts';
import { plainText } from './richtext.ts';
import type { Block, BlockContent, BlockInput, BlockType, Changes } from './types.ts';

export const SPACING_MS = 10 * 60_000;
/** Characters one save must take away to be worth a version of its own. */
export const BIG_LOSS = 200;
/** Every version of the last two days is kept, then the last one of each day. */
const KEEP_ALL_DAYS = 2;
const KEEP_DAYS = 90;
const MAX_VERSIONS = 100;
const MAX_BYTES = 10 * 1024 * 1024;

export interface PageVersion {
  id: string;
  pageId: string;
  title: string;
  savedAt: string;
  /** 'restore': kept because an older version was put back over it. */
  reason: 'edit' | 'restore';
}

interface StoredBlock {
  id: string;
  parentBlockId: string | null;
  type: BlockType;
  props: Record<string, unknown>;
  content: BlockContent;
  refPageId: string | null;
}

interface VersionRow {
  id: string;
  page_id: string;
  title: string;
  saved_at: string;
  taken_at: string;
  reason: 'edit' | 'restore';
  hash: string;
  bytes: number;
}

const COLUMNS = 'id, page_id, title, saved_at, taken_at, reason, hash, bytes';

function toVersion(r: VersionRow): PageVersion {
  return { id: r.id, pageId: r.page_id, title: r.title, savedAt: r.saved_at, reason: r.reason };
}

/** Nothing worth keeping: only empty lines, and sub-pages (which a version never brings back). */
function isBlank(blocks: Block[]): boolean {
  return blocks.every((b) => isPageBlock(b.type) || (b.type === 'paragraph' && plainText(b.content).trim() === '' && (!Array.isArray(b.content) || b.content.length === 0 || b.content.every((n) => n.type === 'text'))));
}

function newest(ctx: Ctx, pageId: string): VersionRow | undefined {
  return ctx.db.prepare(`select ${COLUMNS} from page_versions where page_id = ? order by seq desc limit 1`).get<VersionRow>(pageId);
}

function keep(ctx: Ctx, pageId: string, reason: 'edit' | 'restore'): void {
  const blocks = listBlocks(ctx, pageId);
  if (isBlank(blocks)) return;
  const body: StoredBlock[] = blocks.map((b) => ({ id: b.id, parentBlockId: b.parentBlockId, type: b.type, props: b.props, content: b.content, refPageId: b.refPageId }));
  const json = JSON.stringify(body);
  const hash = createHash('sha256').update(json).digest('hex');
  if (newest(ctx, pageId)?.hash === hash) return;
  const page = ctx.db.prepare('select title, updated_at from pages where id = ?').get<{ title: string; updated_at: string }>(pageId)!;
  const packed = deflateSync(Buffer.from(json, 'utf8'));
  const id = uuidv7();
  ctx.db
    .prepare('insert into page_versions (id, page_id, title, saved_at, taken_at, reason, hash, bytes, body) values (?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(id, pageId, page.title, page.updated_at, iso(ctx), reason, hash, packed.length, packed);
  const useFile = ctx.db.prepare('insert or ignore into version_files (version_id, file_id) select ?, id from files where id = ?');
  for (const b of body) if (typeof b.props.fileId === 'string') useFile.run(id, b.props.fileId);
  thinOut(ctx, pageId);
}

/** Called by every change of a page's body, inside its transaction, before anything is written. */
export function keepBefore(ctx: Ctx, pageId: string, lostCharacters = 0): void {
  const last = newest(ctx, pageId);
  if (last && lostCharacters < BIG_LOSS) {
    // a clock that was set back must not stop history: only a version of the last minutes counts
    const age = ctx.now().getTime() - Date.parse(last.taken_at);
    if (age >= 0 && age < SPACING_MS) return;
  }
  keep(ctx, pageId, 'edit');
}

function thinOut(ctx: Ctx, pageId: string): void {
  const rows = ctx.db.prepare(`select ${COLUMNS} from page_versions where page_id = ? order by seq desc`).all<VersionRow>(pageId);
  const now = ctx.now().getTime();
  const days = new Set<string>();
  let count = 0;
  let bytes = 0;
  const drop = ctx.db.prepare('delete from page_versions where id = ?');
  rows.forEach((r, i) => {
    const age = (now - Date.parse(r.taken_at)) / 86_400_000; // not saved_at: the text of a page last changed long ago was kept just now
    const day = r.taken_at.slice(0, 10);
    const dayTaken = days.has(day);
    days.add(day);
    // the newest one always stays, however large or old it is
    const wanted = i === 0 || (count < MAX_VERSIONS && bytes + r.bytes <= MAX_BYTES && (age < KEEP_ALL_DAYS || (age < KEEP_DAYS && !dayTaken)));
    if (!wanted) {
      drop.run(r.id);
      return;
    }
    count += 1;
    bytes += r.bytes;
  });
}

/** Newest first. */
export function listVersions(ctx: Ctx, pageId: string): PageVersion[] {
  return ctx.db.prepare(`select ${COLUMNS} from page_versions where page_id = ? order by seq desc`).all<VersionRow>(pageId).map(toVersion);
}

function load(ctx: Ctx, versionId: string): { version: PageVersion; blocks: StoredBlock[] } {
  const row = ctx.db.prepare(`select ${COLUMNS}, body from page_versions where id = ?`).get<VersionRow & { body: Uint8Array }>(versionId);
  if (!row) fail('not_found', 'That version is no longer kept.', { versionId });
  return { version: toVersion(row), blocks: JSON.parse(inflateSync(row.body).toString('utf8')) as StoredBlock[] };
}

function placed(list: Omit<BlockInput, 'position'>[]): BlockInput[] {
  const groups = new Map<string | null, number>();
  for (const b of list) groups.set(b.parentBlockId, (groups.get(b.parentBlockId) ?? 0) + 1);
  const keys = new Map([...groups].map(([parent, n]) => [parent, keysBetween(null, null, n)]));
  return list.map((b) => ({ ...b, position: keys.get(b.parentBlockId)!.shift()! }));
}

/**
 * A version to look at. Its blocks get new ids, so they never meet the page's own in the window,
 * and a sub-page or database shows as a link to it.
 */
export function getVersion(ctx: Ctx, versionId: string): PageVersion & { blocks: Block[] } {
  const { version, blocks } = load(ctx, versionId);
  const ids = new Map(blocks.map((b) => [b.id, uuidv7()]));
  const shown = placed(
    blocks.map((b) => ({
      ...b,
      id: ids.get(b.id)!,
      parentBlockId: b.parentBlockId === null ? null : ids.get(b.parentBlockId)!,
      ...(isPageBlock(b.type) ? { type: 'link_to_page' as const, props: {} } : {}),
    })),
  );
  return { ...version, blocks: shown.map((b) => ({ ...b, refPageId: b.refPageId ?? null, pageId: version.pageId, createdAt: version.savedAt, updatedAt: version.savedAt })) };
}

/**
 * Puts the text of a version back. Title, icon and style stay. Sub-pages are never made, trashed or
 * brought back by this: one that is on the page now stays on it (where the version had it, else at
 * the end), one that is elsewhere now is only mentioned.
 */
export function restoreVersion(ctx: Ctx, input: { pageId: string; versionId: string }): { revision: number; changes: Changes } {
  return tx(ctx.db, () => {
    const { version, blocks } = load(ctx, input.versionId);
    const { pageId } = input;
    if (version.pageId !== pageId) fail('invalid', 'That version belongs to another page.');
    const page = ctx.db.prepare('select revision, trashed_at, is_locked from pages where id = ?').get<{ revision: number; trashed_at: string | null; is_locked: number }>(pageId)!;
    if (page.trashed_at !== null) fail('in_trash', 'This page is in the trash and cannot be changed.');
    if (page.is_locked) fail('locked', 'This page is locked.');
    keep(ctx, pageId, 'restore');

    const now = listBlocks(ctx, pageId);
    const subPages = new Map(now.filter((b) => isPageBlock(b.type)).map((b) => [b.refPageId, b]));
    const owner = ctx.db.prepare('select page_id, type from blocks where id = ?');
    const pageExists = ctx.db.prepare('select 1 as x from pages where id = ?');

    const ids = new Map<string, string>();
    const next: Omit<BlockInput, 'position'>[] = [];
    for (const b of blocks) {
      const parentBlockId = b.parentBlockId === null ? null : ids.get(b.parentBlockId)!;
      if (isPageBlock(b.type)) {
        const here = subPages.get(b.refPageId);
        if (here) {
          subPages.delete(b.refPageId);
          ids.set(b.id, here.id);
          next.push({ id: here.id, parentBlockId, type: here.type, props: here.props, content: here.content, refPageId: here.refPageId });
          continue;
        }
        const known = b.refPageId !== null && pageExists.get(b.refPageId) !== undefined;
        const id = uuidv7();
        ids.set(b.id, id);
        next.push({ id, parentBlockId, type: 'paragraph', props: {}, content: known ? [{ type: 'mention', pageId: b.refPageId! }] : [] });
        continue;
      }
      // a block that moved to another page since then lives there; this one becomes a new block
      const at = owner.get<{ page_id: string; type: string }>(b.id);
      const id = at && (at.page_id !== pageId || isPageBlock(at.type)) ? uuidv7() : b.id;
      ids.set(b.id, id);
      next.push({ id, parentBlockId, type: b.type, props: b.props, content: b.content, refPageId: b.refPageId });
    }
    for (const b of subPages.values()) next.push({ id: b.id, parentBlockId: null, type: b.type, props: b.props, content: b.content, refPageId: b.refPageId });

    const kept = new Set(next.map((b) => b.id));
    const saved = saveBlocks(ctx, {
      pageId,
      baseRevision: page.revision,
      upserts: placed(next),
      deletes: now.filter((b) => !kept.has(b.id)).map((b) => b.id),
    });
    return { revision: saved.revision, changes: saved.changes };
  });
}

/** Forgets every older version of a page. The page itself is not touched. */
export function clearVersions(ctx: Ctx, pageId: string): { count: number } {
  return tx(ctx.db, () => ({ count: ctx.db.prepare('delete from page_versions where page_id = ?').run(pageId).changes }));
}
