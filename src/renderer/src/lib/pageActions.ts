// Page actions shared by the sidebar row menu, the page menu, Home and the move-to picker.
import type { PageSummary } from '../../../data/types.ts';
import { keyBetween } from '../../../data/order.ts';
import { call, isCommandError } from './bridge.ts';
import { forgetPages, getAppState, HOME, mayLeavePage, notify, openCreatedPage, openPage, rememberClosedByTrash, reopenAfterRestore, saveOpenPage } from '../state/app.ts';
import { t } from '../strings/index.ts';

/** Every live page, parents before children, with the titles of its parents. */
export interface PageWithPath extends PageSummary {
  path: string[];
  level: number;
}

export async function allPages(): Promise<PageWithPath[]> {
  const out: PageWithPath[] = [];
  const walk = async (parentId: string | null, path: string[], level: number): Promise<void> => {
    const kids = await call('page.children', { parentId });
    for (const k of kids) {
      out.push({ ...k, path, level });
      if (k.hasChildren) await walk(k.id, [...path, k.title === '' ? t.shell.untitled : k.title], level + 1);
    }
  };
  await walk(null, [], 1);
  return out;
}

/** The link to a page inside this app (the same form the data layer uses for page links). */
export function pageLink(pageId: string): string {
  return `notesapp://page/${pageId}`;
}

/** The page a copied link points at, or null when the text is anything else. */
export function pageOfLink(text: string): string | null {
  return /^notesapp:\/\/page\/([\w-]{1,64})\/?$/i.exec(text.trim())?.[1] ?? null;
}

export async function copyPageLink(pageId: string): Promise<void> {
  await call('clipboard.writeText', { text: pageLink(pageId) });
  notify(t.shell.sidebar.linkCopied);
}

/** Saves the open page first: the data layer refuses a save to a trashed page. */
export async function trashPage(pageId: string): Promise<void> {
  const open = getAppState().pageId;
  // the open page goes along when it is this page or inside it: then unsaved text matters
  const path = open === null ? [] : await call('page.path', { pageId: open }).catch(() => []);
  if (path.some((p) => p.id === pageId)) {
    if (!(await mayLeavePage())) return;
  } else await saveOpenPage();
  await call('page.trash', { pageId });
  const gone = new Set<string>([pageId]);
  // tabs behind this one that show a page inside it are emptied too
  for (const tab of getAppState().tabs) {
    if (tab.place === null || tab.place === HOME || tab.place === open || gone.has(tab.place)) continue;
    const label = await call('page.label', { pageId: tab.place }).catch(() => null);
    if (label === null || label.trashed) gone.add(tab.place);
  }
  if (open !== null && open !== pageId) {
    try {
      const { page } = await call('page.get', { pageId: open });
      if (page.trashedAt !== null) gone.add(open);
    } catch {
      gone.add(open);
    }
  }
  if (open !== null && gone.has(open)) rememberClosedByTrash(pageId, open);
  forgetPages(gone);
}

export async function duplicatePage(pageId: string): Promise<void> {
  if (!(await mayLeavePage())) return;
  const { page } = await call('page.duplicate', { pageId });
  await openPage(page.id, true);
}

export async function toggleFavourite(pageId: string, on: boolean): Promise<void> {
  await call('page.favourite', { pageId, on });
}

export async function createInside(parentId: string | null): Promise<void> {
  if (!(await mayLeavePage())) return;
  const { page } = await call('page.create', { parentId });
  await openCreatedPage(page);
}

/** The sidebar's "+" on a database: a new row in it, opened as a page. */
export async function createRowIn(databaseId: string): Promise<void> {
  if (!(await mayLeavePage())) return;
  const bundle = await call('database.get', { databaseId });
  const source = bundle.dataSources[0];
  if (source === undefined) return;
  const { row } = await call('row.create', { dataSourceId: source.id });
  const { page } = await call('page.get', { pageId: row.id });
  await openCreatedPage(page);
}

/** Moves a page one place up or down among its siblings. False when it is already at the end. */
export async function moveAmongSiblings(page: PageSummary, dir: -1 | 1): Promise<boolean> {
  const sibs = await call('page.children', { parentId: page.parentId });
  const i = sibs.findIndex((s) => s.id === page.id);
  if (i < 0) return false;
  const j = i + dir;
  const other = sibs[j];
  if (other === undefined) return false;
  const beyond = sibs[j + dir];
  const position = dir === -1 ? keyBetween(beyond?.position ?? null, other.position) : keyBetween(other.position, beyond?.position ?? null);
  await call('page.move', { pageId: page.id, newParentId: page.parentId, position });
  return true;
}

/** Moves a page into a parent, before or after a sibling, or at the end. */
export async function movePageTo(pageId: string, newParentId: string | null, place: { before?: string; after?: string } = {}): Promise<void> {
  if (place.before === undefined && place.after === undefined) {
    await call('page.move', { pageId, newParentId });
    return;
  }
  const sibs = (await call('page.children', { parentId: newParentId })).filter((s) => s.id !== pageId);
  let position: string;
  if (place.before !== undefined) {
    const i = sibs.findIndex((s) => s.id === place.before);
    position = keyBetween(sibs[i - 1]?.position ?? null, sibs[i]?.position ?? null);
  } else {
    const i = sibs.findIndex((s) => s.id === place.after);
    position = keyBetween(sibs[i]?.position ?? null, sibs[i + 1]?.position ?? null);
  }
  await call('page.move', { pageId, newParentId, position });
}

/** Quick note: a blank page inside the "Quick notes" holder page, made on first use. */
export async function quickNote(): Promise<void> {
  const stored: unknown = await call('settings.get', { key: 'quickNote.holder', fallback: null });
  let holder: string | null = typeof stored === 'string' ? stored : null;
  if (holder !== null) {
    try {
      const { page } = await call('page.get', { pageId: holder });
      if (page.trashedAt !== null) holder = null;
    } catch {
      holder = null;
    }
  }
  if (holder === null) {
    const { page } = await call('page.create', { parentId: null, title: t.shell.quickNote.holder });
    holder = page.id;
    await call('settings.set', { key: 'quickNote.holder', value: holder });
  }
  await createInside(holder);
}

// ----- trash (S11) -----

/** Closes the open page and drops pages from the history when they no longer exist. */
async function forgetIfGone(ids: string[]): Promise<void> {
  const open = getAppState().pageId;
  const check = open === null ? ids : [...ids, open];
  const gone = new Set<string>();
  for (const id of new Set(check)) {
    const label = await call('page.label', { pageId: id }).catch(() => null);
    if (label === null) gone.add(id);
  }
  if (gone.size > 0) forgetPages(gone);
}

/** Brings back a page and what was trashed with it. True when it had to go to the top level. */
export async function restoreFromTrash(pageId: string): Promise<boolean> {
  const res = await call('page.restore', { pageId });
  reopenAfterRestore(pageId);
  return res.movedToTopLevel;
}

export async function deleteForever(pageId: string): Promise<void> {
  await call('page.deleteForever', { pageId });
  await forgetIfGone([pageId]);
}

/** Deletes everything in the trash for good. A page that went with its trashed parent is skipped. */
export async function emptyTrash(): Promise<number> {
  const all = await call('trash.list', {});
  let count = 0;
  for (const p of all) {
    try {
      count += (await call('page.deleteForever', { pageId: p.id })).count;
    } catch (err) {
      if (!isCommandError(err, 'not_found')) throw err;
    }
  }
  await forgetIfGone(all.map((p) => p.id));
  return count;
}
