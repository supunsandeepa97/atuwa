// The contract of the data layer. Every module implements the functions listed for it at the
// bottom, with exactly these names and shapes. Types only: this file has no runtime code
// except the block type list.
//
// Conventions for all data code (Node runs these .ts files by stripping types only):
//   - no enum, no namespace, no constructor parameter properties, no decorators
//   - `import type` for types, and the `.ts` ending in every relative import
//   - every function takes (ctx, input) and wraps its writes in tx(ctx.db, ...)
//   - every writing function returns a Changes object, so the app can raise events later
//   - times: iso(ctx). ids: uuidv7(). order: keyBetween() and plain < comparison
//   - refusals: fail('<code>', '<plain message>') from errors.ts, never a bare Error

// ---------- rows as the rest of the app sees them (camelCase) ----------

export interface Page {
  id: string;
  parentId: string | null;
  title: string;
  iconEmoji: string | null;
  iconFileId: string | null;
  coverFileId: string | null;
  position: string;
  isFavourite: boolean;
  favouritePosition: string | null;
  font: 'default' | 'serif' | 'mono';
  smallText: boolean;
  fullWidth: boolean;
  isLocked: boolean;
  revision: number;
  trashedAt: string | null;
  trashedRootId: string | null;
  lastOpenedAt: string | null;
  createdAt: string;
  updatedAt: string;
  /** 'database' for a database page (phase 2). */
  kind: 'page' | 'database';
  /** Set on a database row: the data source it belongs to (its parent is the database page). */
  dataSourceId: string | null;
}

/** A row in the sidebar tree. */
export interface PageSummary {
  id: string;
  parentId: string | null;
  title: string;
  iconEmoji: string | null;
  iconFileId: string | null;
  position: string;
  isFavourite: boolean;
  hasChildren: boolean; // counts only sub-pages that are not in the trash (database rows are not sub-pages)
  /** 'database' for a database page (phase 2). */
  kind: 'page' | 'database';
  /** Set by page.suggest: the page is a database row (it can be mentioned, not moved or nested). */
  isRow?: boolean;
}

// ---------- block content, in OUR stored form (the editor adapter maps to and from it) ----------

export type InlineNode =
  | { type: 'text'; text: string; styles?: Record<string, boolean | string> }
  | { type: 'link'; href: string; content: InlineNode[] } // href 'notesapp://page/<id>' is a link to a page
  | { type: 'mention'; pageId: string }
  | { type: 'date'; date: string; remind?: string | null }
  | { type: 'equation'; expression: string };

export interface TableContent {
  type: 'table';
  rows: InlineNode[][][]; // rows -> cells -> inline nodes
}

export type BlockContent = InlineNode[] | TableContent;

/** Every block type phase 1 stores. blocks.type must be one of these. */
export const BLOCK_TYPES = [
  'paragraph',
  'heading',
  'bulleted_list_item',
  'numbered_list_item',
  'to_do',
  'toggle',
  'quote',
  'callout',
  'divider',
  'code',
  'table',
  'column_list',
  'column',
  'child_page',
  'child_database',
  'link_to_page',
  'table_of_contents',
  'breadcrumb',
  'equation',
  'image',
  'video',
  'audio',
  'file',
  'pdf',
  'bookmark',
] as const;

export type BlockType = (typeof BLOCK_TYPES)[number];

export interface Block {
  id: string;
  pageId: string;
  parentBlockId: string | null;
  type: BlockType;
  /** Type-specific settings. Uploaded media keep their file in props.fileId. */
  props: Record<string, unknown>;
  content: BlockContent;
  /** child_page and link_to_page blocks point at a page here. */
  refPageId: string | null;
  position: string;
  createdAt: string;
  updatedAt: string;
}

/** What the editor sends for a new or changed block. */
export interface BlockInput {
  id: string;
  parentBlockId: string | null;
  type: BlockType;
  props: Record<string, unknown>;
  content: BlockContent;
  refPageId?: string | null;
  position: string;
}

export interface FileRow {
  id: string;
  originalName: string;
  mime: string;
  sizeBytes: number;
  sha256: string;
  relPath: string;
  createdAt: string;
}

// ---------- what a write changed (turned into events by the app later) ----------

export interface Changes {
  /** Pages created, renamed, moved, restyled, favourited, trashed, restored or deleted: refresh the tree. */
  pages: string[];
  /** Pages whose blocks changed, with the new revision and the block ids touched. */
  bodies: { pageId: string; revision: number; blockIds: string[] }[];
  /** True when the trash contents changed. */
  trash: boolean;
  /** Databases (page ids) whose rows, values, properties or views changed: open views reload. */
  databases?: string[];
}

// ---------- module contracts ----------

export interface PagesApi {
  /** With a parent: also appends a child_page block to the end of the parent's body (bumps its revision). Refuses a trashed parent. */
  createPage(ctx: import('./context.ts').Ctx, input: { parentId: string | null; position?: string; title?: string }): { page: Page; changes: Changes };
  /** Throws not_found. Does NOT stamp lastOpenedAt. */
  getPage(ctx: import('./context.ts').Ctx, pageId: string): Page;
  /** Sets lastOpenedAt to now. */
  markOpened(ctx: import('./context.ts').Ctx, pageId: string): void;
  /** Title, icon, cover, font, smallText, fullWidth, isLocked. Refuses a trashed page. */
  updatePage(ctx: import('./context.ts').Ctx, input: { pageId: string; title?: string; iconEmoji?: string | null; iconFileId?: string | null; coverFileId?: string | null; font?: Page['font']; smallText?: boolean; fullWidth?: boolean; isLocked?: boolean }): { page: Page; changes: Changes };
  /** Sub-pages of a page (or the top level for null), not trashed, in order. */
  listChildren(ctx: import('./context.ts').Ctx, parentId: string | null): PageSummary[];
  /**
   * New parent and/or order. Refuses: inside_itself, target_trashed, in_trash.
   * Keeps the child_page block in step: removed from the old parent's body, appended to the new
   * parent's body (none when the new parent is the top level). Both parents' revisions go up.
   */
  movePage(ctx: import('./context.ts').Ctx, input: { pageId: string; newParentId: string | null; position?: string }): { page: Page; changes: Changes };
  /**
   * Deep copy: the page, its blocks, its sub-pages (not trashed ones) and their blocks, all with new ids.
   * child_page blocks in the copies point at the copied sub-pages. page_links and block_files rows are
   * copied for the new blocks. The copy sits right after the original, titled "<title> (copy)".
   */
  duplicatePage(ctx: import('./context.ts').Ctx, pageId: string): { page: Page; changes: Changes };
  setFavourite(ctx: import('./context.ts').Ctx, input: { pageId: string; on: boolean; position?: string }): { page: Page; changes: Changes };
  listFavourites(ctx: import('./context.ts').Ctx): PageSummary[];
  /** Most recently opened first, not trashed. */
  listRecent(ctx: import('./context.ts').Ctx, limit: number): PageSummary[];
  /** The chain of parents from the top level down to the page itself. */
  pagePath(ctx: import('./context.ts').Ctx, pageId: string): PageSummary[];
}

export interface TrashApi {
  /** Stamps the page and every sub-page NOT already trashed. Returns how many pages were stamped. */
  trashPage(ctx: import('./context.ts').Ctx, pageId: string): { count: number; changes: Changes };
  /** Only pages the user trashed directly (trashedRootId = id), newest first. */
  listTrash(ctx: import('./context.ts').Ctx, input: { text?: string; formerParentId?: string }): (PageSummary & { trashedAt: string })[];
  /** Restores every page stamped with this root. If the parent is still trashed, the page moves to the top level. */
  restorePage(ctx: import('./context.ts').Ctx, pageId: string): { page: Page; movedToTopLevel: boolean; changes: Changes };
  /** Only for a page in the trash. Returns how many pages were deleted. */
  deleteForever(ctx: import('./context.ts').Ctx, pageId: string): { count: number; changes: Changes };
  /** Deletes pages trashed more than `days` days ago (default 30). */
  purgeTrash(ctx: import('./context.ts').Ctx, days?: number): { count: number; changes: Changes };
}

export interface BlocksApi {
  /** Blocks of a page in tree order (parents before children, siblings by position then id). Leaves out child_page blocks whose page is in the trash. */
  listBlocks(ctx: import('./context.ts').Ctx, pageId: string): Block[];
  /**
   * Writes changed blocks and deletes removed ones in one transaction; revision + 1.
   * Throws stale when baseRevision is not the page's current revision. Refuses a trashed or locked page.
   * Rewrites plain_text, page_links and block_files for the blocks it touched.
   * SUB-PAGE SEAM (the caller acts on these, this function does not trash or restore):
   *   - a delete of a child_page block is NOT applied; the block row stays and its page id is returned in trashRequested
   *   - an upsert of a child_page block whose page is in the trash is returned in restoreRequested
   */
  saveBlocks(ctx: import('./context.ts').Ctx, input: { pageId: string; baseRevision: number; upserts: BlockInput[]; deletes: string[] }): { revision: number; trashRequested: string[]; restoreRequested: string[]; changes: Changes };
  /** Moves blocks (with their nested blocks) to the end of another page. Refuses a trashed target. Both revisions go up. */
  moveBlocksToPage(ctx: import('./context.ts').Ctx, input: { blockIds: string[]; targetPageId: string }): { changes: Changes };
}

export interface SearchResult {
  pageId: string;
  title: string;
  iconEmoji: string | null;
  /** Set when the match is in a block rather than the title. */
  blockId: string | null;
  snippet: string;
  updatedAt: string;
  createdAt: string;
}

export interface SearchApi {
  /** Titles and block text; trashed pages left out. Empty text returns []. */
  searchPages(ctx: import('./context.ts').Ctx, input: { text: string; titleOnly?: boolean; inPageId?: string; from?: string; to?: string; sort?: 'best' | 'edited_desc' | 'edited_asc' | 'created_desc' | 'created_asc'; limit?: number }): SearchResult[];
  /** Rebuilds both full-text indexes from the tables. */
  rebuildSearch(ctx: import('./context.ts').Ctx): { pages: number; blocks: number };
}

export interface LinksApi {
  /** Pages (not trashed) whose title matches what was typed after "@"; empty text = recent pages. */
  suggestPages(ctx: import('./context.ts').Ctx, input: { text: string; limit?: number }): PageSummary[];
  /** Blocks that point at this page, from pages that are not trashed. */
  listBacklinks(ctx: import('./context.ts').Ctx, pageId: string): { pageId: string; title: string; blockId: string; kind: 'mention' | 'link_to_page' | 'text_link' }[];
}

export interface FilesApi {
  /** Copies bytes into <dataDir>\files\<2 chars>\<id><ext>. The same bytes (sha256) reuse the existing row. */
  importFile(ctx: import('./context.ts').Ctx, input: { bytes: Uint8Array; name: string; mime: string }): FileRow;
  getFile(ctx: import('./context.ts').Ctx, fileId: string): FileRow;
  /** Absolute path on disk. */
  filePath(ctx: import('./context.ts').Ctx, fileId: string): string;
  /** Files no block and no page uses: moved to files\_unused\ ; files already there for more than `days` days (default 30) are deleted. */
  sweepUnusedFiles(ctx: import('./context.ts').Ctx, days?: number): { moved: number; deleted: number };
}

export interface BackupApi {
  /** VACUUM INTO <dataDir>\backups\notes-<YYYYMMDD-HHmmss>.db, copies files not yet in backups\files\, keeps the newest `keep` (default 14). */
  backupNow(ctx: import('./context.ts').Ctx, keep?: number): { path: string; removed: number };
  listBackups(ctx: import('./context.ts').Ctx): { path: string; name: string; sizeBytes: number; createdAt: string; beforeUpdate: boolean }[];
}

export interface WindowState {
  id: string;
  bounds: { x: number; y: number; width: number; height: number; maximized?: boolean };
  sidebarWidth: number;
  sidebarCollapsed: boolean;
  position: number;
}

export interface TabState {
  id: string;
  windowId: string;
  pageId: string | null;
  position: number;
  isActive: boolean;
  scrollTop: number;
  history: string[];
}

export interface SessionApi {
  getSession(ctx: import('./context.ts').Ctx): { windows: WindowState[]; tabs: TabState[] };
  /** Replaces the stored tabs of one window. */
  saveTabs(ctx: import('./context.ts').Ctx, input: { windowId: string; tabs: Omit<TabState, 'windowId'>[] }): void;
  /** Creates or updates a window row. */
  saveWindow(ctx: import('./context.ts').Ctx, window: WindowState): void;
  removeWindow(ctx: import('./context.ts').Ctx, windowId: string): void;
}

export interface SettingsApi {
  getSetting<T>(ctx: import('./context.ts').Ctx, key: string, fallback: T): T;
  setSetting(ctx: import('./context.ts').Ctx, key: string, value: unknown): void;
}
