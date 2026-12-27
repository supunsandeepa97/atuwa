// The command layer: the named commands, each built from the data modules.
// The Electron main process will expose exactly these to the window and turn `changes` into events.
// Commands that need Electron itself (file.url, bookmark.preview, app.openExternal, window.open,
// app.info) are not here; they are added with the app shell.
import type { Ctx } from './context.ts';
import type { BlockInput, Changes, Page, WindowState, TabState } from './types.ts';
import { tx } from './db.ts';
import * as pages from './pages.ts';
import * as trash from './trash.ts';
import * as blocks from './blocks.ts';
import * as search from './search.ts';
import * as links from './links.ts';
import * as files from './files.ts';
import * as backup from './backup.ts';
import * as session from './session.ts';
import * as settings from './settings.ts';
import * as databases from './databases.ts';
import * as views from './views.ts';
import * as history from './history.ts';

export function noChanges(): Changes {
  return { pages: [], bodies: [], trash: false, databases: [] };
}

/** Joins change sets. For a page body reported more than once, the highest revision wins and block ids are merged. */
export function mergeChanges(...all: (Changes | undefined)[]): Changes {
  const pageIds = new Set<string>();
  const bodies = new Map<string, { pageId: string; revision: number; blockIds: Set<string> }>();
  let trashChanged = false;
  const dbIds = new Set<string>();
  for (const c of all) {
    if (!c) continue;
    for (const id of c.databases ?? []) dbIds.add(id);
    for (const id of c.pages) pageIds.add(id);
    for (const b of c.bodies) {
      const seen = bodies.get(b.pageId);
      if (seen) {
        seen.revision = Math.max(seen.revision, b.revision);
        for (const id of b.blockIds) seen.blockIds.add(id);
      } else {
        bodies.set(b.pageId, { pageId: b.pageId, revision: b.revision, blockIds: new Set(b.blockIds) });
      }
    }
    trashChanged = trashChanged || c.trash;
  }
  return {
    pages: [...pageIds],
    bodies: [...bodies.values()].map((b) => ({ pageId: b.pageId, revision: b.revision, blockIds: [...b.blockIds] })),
    trash: trashChanged,
    databases: [...dbIds],
  };
}

/** Adds the databases of any rows among the pages (renamed, trashed, restored) so open views reload. */
function withRowDatabases<T extends { changes: Changes }>(ctx: Ctx, result: T, pageIds: string[]): T {
  const ids = databases.databasesOfRows(ctx, pageIds);
  if (ids.length === 0) return result;
  return { ...result, changes: mergeChanges(result.changes, { pages: [], bodies: [], trash: false, databases: ids }) };
}

export function createCommands(ctx: Ctx) {
  return {
    // ----- F01 write a new page -----
    'page.create': (input: { parentId: string | null; position?: string; title?: string; afterBlockId?: string | null }) => pages.createPage(ctx, input),

    'page.get': (input: { pageId: string }) => {
      const page = pages.getPage(ctx, input.pageId);
      if (page.trashedAt === null) pages.markOpened(ctx, input.pageId);
      return { page, blocks: blocks.listBlocks(ctx, input.pageId), revision: page.revision };
    },

    'page.update': (input: Parameters<typeof pages.updatePage>[1]) => withRowDatabases(ctx, pages.updatePage(ctx, input), [input.pageId]),

    /**
     * Saves the editor's changes. Deleting a sub-page block trashes that sub-page and putting it
     * back restores it, all in the same transaction as the save. The revision returned is the
     * page's revision after everything, so the editor can keep saving on top of it.
     */
    'blocks.save': (input: { pageId: string; baseRevision: number; upserts: BlockInput[]; deletes: string[] }) =>
      tx(ctx.db, () => {
        const saved = blocks.saveBlocks(ctx, input);
        const all: Changes[] = [saved.changes];
        for (const subPageId of saved.trashRequested) {
          const sub = pages.getPage(ctx, subPageId);
          if (sub.trashedAt === null) all.push(trash.trashPage(ctx, subPageId).changes);
        }
        for (const subPageId of saved.restoreRequested) {
          const sub = pages.getPage(ctx, subPageId);
          // Only a page the user trashed directly can be put back this way.
          if (sub.trashedAt !== null && sub.trashedRootId === sub.id) all.push(trash.restorePage(ctx, subPageId).changes);
        }
        const revision = pages.getPage(ctx, input.pageId).revision;
        return { revision, changes: mergeChanges(...all) };
      }),

    'file.import': (input: { bytes: Uint8Array; name: string; mime: string }) => files.importFile(ctx, input),

    // ----- F02 organise pages -----
    'page.children': (input: { parentId: string | null }) => pages.listChildren(ctx, input.parentId),
    'page.move': (input: { pageId: string; newParentId: string | null; position?: string }) => pages.movePage(ctx, input),
    'page.duplicate': (input: { pageId: string }) => pages.duplicatePage(ctx, input.pageId),
    'page.favourite': (input: { pageId: string; on: boolean; position?: string }) => pages.setFavourite(ctx, input),
    'page.favourites': () => pages.listFavourites(ctx),
    'page.recent': (input: { limit: number }) => pages.listRecent(ctx, input.limit),
    'page.path': (input: { pageId: string }) => pages.pagePath(ctx, input.pageId),

    // ----- F03 reshape a page -----
    'blocks.moveToPage': (input: { blockIds: string[]; targetPageId: string }) => blocks.moveBlocksToPage(ctx, input),

    // ----- older versions of a page -----
    'history.list': (input: { pageId: string }) => history.listVersions(ctx, input.pageId),
    'history.get': (input: { versionId: string }) => history.getVersion(ctx, input.versionId),
    'history.restore': (input: { pageId: string; versionId: string }) => history.restoreVersion(ctx, input),
    'history.clear': (input: { pageId: string }) => history.clearVersions(ctx, input.pageId),

    // ----- F04 find a page -----
    'search.query': (input: Parameters<typeof search.searchPages>[1]) => search.searchPages(ctx, input),
    'search.rebuild': () => search.rebuildSearch(ctx),

    // ----- F06 delete and bring back -----
    'page.trash': (input: { pageId: string }) => withRowDatabases(ctx, trash.trashPage(ctx, input.pageId), [input.pageId]),
    'trash.list': (input: { text?: string; formerParentId?: string }) => trash.listTrash(ctx, input),
    'page.restore': (input: { pageId: string }) => withRowDatabases(ctx, trash.restorePage(ctx, input.pageId), [input.pageId]),
    'page.deleteForever': (input: { pageId: string }) => {
      const dbs = databases.databasesOfRows(ctx, [input.pageId]); // worked out before the row is gone
      const result = trash.deleteForever(ctx, input.pageId);
      return dbs.length === 0 ? result : { ...result, changes: mergeChanges(result.changes, { pages: [], bodies: [], trash: false, databases: dbs }) };
    },

    // ----- F07 tabs and windows -----
    'session.get': () => session.getSession(ctx),
    'session.save': (input: { windowId: string; tabs: Omit<TabState, 'windowId'>[] }) => session.saveTabs(ctx, input),
    'window.saveLayout': (input: WindowState) => session.saveWindow(ctx, input),

    // ----- F08 link pages together -----
    'page.suggest': (input: { text: string; limit?: number }) => links.suggestPages(ctx, input),
    'links.backlinks': (input: { pageId: string }) => links.listBacklinks(ctx, input.pageId),
    'page.label': (input: { pageId: string }) => links.pageLabel(ctx, input.pageId),

    // ----- settings and safety -----
    'settings.get': (input: { key: string; fallback: unknown }) => settings.getSetting(ctx, input.key, input.fallback),
    'settings.set': (input: { key: string; value: unknown }) => settings.setSetting(ctx, input.key, input.value),
    'backup.now': () => backup.backupNow(ctx),
    'backup.list': () => backup.listBackups(ctx),

    // ----- F09 onwards: databases (phase 2) -----
    'database.create': (input: databases.CreateDatabaseInput) => databases.createDatabase(ctx, input),
    'database.get': (input: { databaseId: string }) => databases.getBundle(ctx, input.databaseId),
    'database.update': (input: Parameters<typeof databases.updateDatabase>[1]) => databases.updateDatabase(ctx, input),
    'property.create': (input: Parameters<typeof databases.createProperty>[1]) => databases.createProperty(ctx, input),
    'property.update': (input: Parameters<typeof databases.updateProperty>[1]) => databases.updateProperty(ctx, input),
    'property.typeChangeLoss': (input: { propertyId: string; type: Parameters<typeof databases.typeChangeLoss>[1]['type'] }) => databases.typeChangeLoss(ctx, input),
    'property.addOption': (input: { propertyId: string; name: string }) => databases.addOption(ctx, input),
    'property.updateOption': (input: Parameters<typeof databases.updateOption>[1]) => databases.updateOption(ctx, input),
    'property.optionUse': (input: Parameters<typeof databases.optionUse>[1]) => databases.optionUse(ctx, input),
    'property.deleteOption': (input: Parameters<typeof databases.deleteOption>[1]) => databases.deleteOption(ctx, input),
    'property.changeType': (input: Parameters<typeof databases.changePropertyType>[1]) => databases.changePropertyType(ctx, input),
    'property.move': (input: { propertyId: string; position: string }) => databases.moveProperty(ctx, input),
    'property.delete': (input: { propertyId: string }) => databases.deleteProperty(ctx, input),
    'property.restore': (input: { propertyId: string }) => databases.restoreProperty(ctx, input),
    'property.listDeleted': (input: { databaseId: string }) => databases.listDeletedProperties(ctx, input),
    'property.deleteForever': (input: { propertyId: string }) => databases.deletePropertyForever(ctx, input),
    'row.create': (input: databases.CreateRowInput) => databases.createRow(ctx, input),
    'row.get': (input: { pageId: string }) => databases.getRowBundle(ctx, input.pageId),
    'row.setValue': (input: { pageId: string; propertyId: string; value: unknown }) => databases.setValue(ctx, input),
    'row.move': (input: { pageId: string; position: string }) => databases.moveRow(ctx, input),
    'row.moveNextTo': (input: Parameters<typeof databases.moveRowNextTo>[1]) => databases.moveRowNextTo(ctx, input),
    'view.create': (input: Parameters<typeof views.createView>[1]) => views.createView(ctx, input),
    'view.update': (input: Parameters<typeof views.updateView>[1]) => views.updateView(ctx, input),
    'view.delete': (input: { viewId: string }) => views.deleteView(ctx, input),
    'view.move': (input: { viewId: string; position: string }) => views.moveView(ctx, input),
    'view.query': (input: { viewId: string; search?: string; limit?: number }) => views.queryView(ctx, input),
  };
}

export type Commands = ReturnType<typeof createCommands>;

/**
 * The jobs that run when the app starts (and again every 24 hours while it stays open):
 * purge old trash, make today's backup if there is none, and sweep unused files once a week.
 */
export function runDailyJobs(
  ctx: Ctx,
  opts: { atStartup?: boolean } = {},
): { purged: number; backupPath: string | null; swept: { moved: number; deleted: number } | null; changes: Changes } {
  let backupPath: string | null = null;
  let swept: { moved: number; deleted: number } | null = null;
  const onDisk = ctx.dataDir !== null;

  // 1. Backup FIRST, so today's backup still holds the pages the purge is about to delete.
  if (onDisk) {
    const today = ctx.now().toISOString().slice(0, 10);
    if (settings.getSetting<string>(ctx, 'jobs.lastBackupDay', '') !== today) {
      backupPath = backup.backupNow(ctx).path;
      settings.setSetting(ctx, 'jobs.lastBackupDay', today);
    }
  }

  // 2. Purge trash older than 30 days.
  const purge = trash.purgeTrash(ctx);

  // 3. Sweep unused files, once a week and ONLY at startup: while a window is open, an undo
  //    in the editor can bring back a block whose file would otherwise have just been swept.
  if (onDisk && opts.atStartup === true) {
    const lastSweep = settings.getSetting<string>(ctx, 'jobs.lastSweepAt', '');
    const weekAgo = new Date(ctx.now().getTime() - 7 * 86_400_000).toISOString();
    if (lastSweep === '' || lastSweep < weekAgo) {
      swept = files.sweepUnusedFiles(ctx);
      settings.setSetting(ctx, 'jobs.lastSweepAt', ctx.now().toISOString());
    }
  }
  return { purged: purge.count, backupPath, swept, changes: purge.changes };
}

export type { Page };
