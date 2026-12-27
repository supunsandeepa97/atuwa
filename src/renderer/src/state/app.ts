// The window's small shared state: which page is open, whether the search window is open,
// and a cache of page titles for the things that show a page by id (sub-page blocks, mentions).
import { useEffect, useRef, useSyncExternalStore } from 'react';
import type { Page } from '../../../data/types.ts';
import { call, isCommandError, onEvent } from '../lib/bridge.ts';
import { t } from '../strings/index.ts';

export type ExchangeAsk = ({ kind: 'export'; pageId: string | null } | { kind: 'import'; from: 'folder' | 'file' }) & { seq: number };

export interface AppState {
  /** The page shown in the window, or null when none is open. */
  pageId: string | null;
  searchOpen: boolean;
  /** Goes up whenever the page tree changed; lists that show pages reload when it does. */
  treeVersion: number;
  /** Home screen shown instead of a page. */
  home: boolean;
  /** Places visited before and after the current one (page ids, or HOME). */
  back: string[];
  forward: string[];
  sidebarCollapsed: boolean;
  sidebarWidth: number;
  /** The move-to picker: which page is being moved, or null when closed. */
  moveTarget: string | null;
  /** The same picker for blocks: which page they are on and what to do with the page picked. */
  blockMove: { fromPageId: string; run: (targetPageId: string) => void } | null;
  /** A short message at the bottom of the window (components/AppNotice.tsx). */
  notice: { text: string; failed: boolean; seq: number } | null;
  /** The trash panel (opened from the sidebar). */
  trashOpen: boolean;
  /** A block to scroll to and mark once its page is shown (search result, backlink). */
  jump: { pageId: string; blockId: string; seq: number } | null;
  /** A one-off note shown above the open page (a restore that went to the top level). */
  pageNotice: { pageId: string; text: string } | null;
  /**
   * The tabs of this window. Only the active tab's page is drawn, so two tabs on one page share
   * one editor and one autosave. pageId, home, back and forward above mirror the active tab.
   */
  tabs: Tab[];
  activeTab: string;
  /** This window's id in the stored session (null until the main process answered). */
  windowId: string | null;
  settingsOpen: boolean;
  /** The export and import window: what it was opened for. */
  exchange: ExchangeAsk | null;
  /** Set while "Leave and lose changes?" is on screen; called with the answer. */
  leaveAsk: ((leave: boolean) => void) | null;
}

export interface Tab {
  id: string;
  /** A page id, HOME, or null for an empty tab. */
  place: string | null;
  back: string[];
  forward: string[];
}

export const HOME = '#home';
export const SIDEBAR_MIN = 200;
export const SIDEBAR_MAX = 480;
export const SIDEBAR_DEFAULT = 260;

let state: AppState = {
  pageId: null,
  searchOpen: false,
  treeVersion: 0,
  home: false,
  back: [],
  forward: [],
  sidebarCollapsed: false,
  sidebarWidth: SIDEBAR_DEFAULT,
  moveTarget: null,
  blockMove: null,
  notice: null,
  trashOpen: false,
  jump: null,
  pageNotice: null,
  tabs: [{ id: 'tab-1', place: null, back: [], forward: [] }],
  activeTab: 'tab-1',
  windowId: null,
  settingsOpen: false,
  exchange: null,
  leaveAsk: null,
};
const listeners = new Set<() => void>();

function set(patch: Partial<AppState>): void {
  state = { ...state, ...patch };
  // keep the active tab in step with the page shown
  if ('pageId' in patch || 'home' in patch || 'back' in patch || 'forward' in patch) {
    const place = state.home ? HOME : state.pageId;
    state = {
      ...state,
      tabs: state.tabs.map((tab) => (tab.id === state.activeTab ? { ...tab, place, back: state.back, forward: state.forward } : tab)),
    };
    scheduleSessionSave();
  } else if ('tabs' in patch || 'activeTab' in patch) {
    scheduleSessionSave();
  }
  for (const l of listeners) l();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useAppState(): AppState {
  return useSyncExternalStore(subscribe, () => state);
}

export function getAppState(): AppState {
  return state;
}

/**
 * What must happen before the open page changes, in this order:
 *   draft  text still in a small box (a caption, a formula, a database cell) goes to where it belongs
 *   save   the editor and the title are written to disk
 * A hook answers false (or throws) when something could not be saved.
 */
type LeaveHook = () => unknown;
const beforeLeave: Record<'draft' | 'save', Set<LeaveHook>> = { draft: new Set(), save: new Set() };
export function onBeforeLeavePage(fn: LeaveHook, phase: 'draft' | 'save' = 'save'): () => void {
  beforeLeave[phase].add(fn);
  return () => beforeLeave[phase].delete(fn);
}

/** Keeps a small box's text safe: `commit` runs before the page is left or the window closes. */
export function useCommitBeforeLeave(commit: LeaveHook): void {
  const ref = useRef(commit);
  ref.current = commit;
  useEffect(() => onBeforeLeavePage(() => ref.current(), 'draft'), []);
}

async function runHooks(hooks: Set<LeaveHook>): Promise<boolean> {
  const answers = await Promise.all(
    [...hooks].map(async (fn) => {
      try {
        return (await fn()) !== false;
      } catch {
        return false;
      }
    }),
  );
  return answers.every(Boolean);
}

/** Saves whatever the open page still holds unsaved. False when something could not be saved. Never throws. */
export async function saveOpenPage(): Promise<boolean> {
  const drafts = await runHooks(beforeLeave.draft);
  const saves = await runHooks(beforeLeave.save);
  return drafts && saves;
}

/** Saves, and asks when that failed. True when the page may be left. */
export async function mayLeavePage(): Promise<boolean> {
  if (await saveOpenPage()) return true;
  if (state.leaveAsk !== null) return false; // the question is on screen already
  return new Promise((resolve) => {
    set({
      leaveAsk: (leave) => {
        set({ leaveAsk: null });
        resolve(leave);
      },
    });
  });
}

function here(): string | null {
  return state.home ? HOME : state.pageId;
}

/** `agreed`: the page was saved, or the person already said to leave it. */
async function go(place: string | null, history: { back: string[]; forward: string[] }, agreed = false): Promise<void> {
  if (!agreed && !(await mayLeavePage())) return;
  if (place === HOME) set({ home: true, pageId: null, searchOpen: false, trashOpen: false, ...history });
  else set({ home: false, pageId: place, searchOpen: false, trashOpen: false, ...history });
}

/** Trashing the open page (or a page above it) closes it; bringing that page back opens it again. */
let closedByTrash: { trashed: string; open: string } | null = null;
export function rememberClosedByTrash(trashed: string, open: string): void {
  closedByTrash = { trashed, open };
}
export function reopenAfterRestore(restored: string): void {
  const was = closedByTrash;
  if (was === null || was.trashed !== restored) return;
  closedByTrash = null;
  // only when nothing else was opened since; the trash panel stays as it is
  if (state.pageId === null && !state.home) set({ pageId: was.open });
}

export async function openPage(pageId: string | null, agreed = false): Promise<void> {
  if (pageId === state.pageId && !state.home) {
    set({ searchOpen: false, trashOpen: false });
    return;
  }
  const cur = here();
  await go(pageId, { back: cur === null ? state.back : [...state.back, cur].slice(-100), forward: [] }, agreed);
}

export async function openHome(): Promise<void> {
  if (state.home) return;
  const cur = here();
  await go(HOME, { back: cur === null ? state.back : [...state.back, cur].slice(-100), forward: [] });
}

export async function goBack(): Promise<void> {
  const prev = state.back[state.back.length - 1];
  if (prev === undefined) return;
  const cur = here();
  await go(prev, { back: state.back.slice(0, -1), forward: cur === null ? state.forward : [cur, ...state.forward] });
}

export async function goForward(): Promise<void> {
  const next = state.forward[0];
  if (next === undefined) return;
  const cur = here();
  await go(next, { back: cur === null ? state.back : [...state.back, cur], forward: state.forward.slice(1) });
}

/** Pages that went to the trash leave the history; the open one is closed. */
export function forgetPages(ids: ReadonlySet<string>): void {
  const keep = (list: string[]) => list.filter((p) => !ids.has(p));
  const patch: Partial<AppState> = { back: keep(state.back), forward: keep(state.forward) };
  if (state.pageId !== null && ids.has(state.pageId)) patch.pageId = null;
  set(patch);
  dropPagesFromTabs(ids);
}

// ----- sidebar layout, kept in settings so it survives a restart -----

function storeLayout(): void {
  void call('settings.set', { key: 'sidebar.layout', value: { width: state.sidebarWidth, collapsed: state.sidebarCollapsed } }).catch(() => undefined);
  // and on this window's row in the stored session, so each window keeps its own
  void call('window.saveLayout', { sidebarWidth: state.sidebarWidth, sidebarCollapsed: state.sidebarCollapsed }).catch(() => undefined);
}

export function setSidebarCollapsed(collapsed: boolean): void {
  set({ sidebarCollapsed: collapsed });
  storeLayout();
}

let widthTimer: number | null = null;
export function setSidebarWidth(width: number): void {
  const w = Math.round(Math.min(SIDEBAR_MAX, Math.max(SIDEBAR_MIN, width)));
  if (w === state.sidebarWidth) return;
  set({ sidebarWidth: w });
  if (widthTimer !== null) window.clearTimeout(widthTimer);
  widthTimer = window.setTimeout(storeLayout, 300);
}

export async function loadLayout(): Promise<void> {
  try {
    const v = await call('settings.get', { key: 'sidebar.layout', fallback: null });
    const layout = v as { width?: unknown; collapsed?: unknown } | null;
    if (layout && typeof layout === 'object') {
      const width = typeof layout.width === 'number' ? Math.min(SIDEBAR_MAX, Math.max(SIDEBAR_MIN, layout.width)) : SIDEBAR_DEFAULT;
      set({ sidebarWidth: width, sidebarCollapsed: layout.collapsed === true });
    }
  } catch {
    // keep the defaults
  }
}

export function openMoveTo(pageId: string | null): void {
  set({ moveTarget: pageId, blockMove: null });
}
export function openBlockMove(move: AppState['blockMove']): void {
  set({ blockMove: move, moveTarget: null });
}

let noticeSeq = 0;
export function notify(text: string, failed = false): void {
  noticeSeq += 1;
  set({ notice: { text, failed, seq: noticeSeq } });
}
export function clearNotice(seq: number): void {
  if (state.notice?.seq === seq) set({ notice: null });
}
/** Runs an action that has no place of its own for an error: the reason goes to the notice. */
export async function attempt(job: () => Promise<unknown>): Promise<void> {
  try {
    await job();
  } catch (err) {
    notify(err instanceof Error && err.message !== '' ? err.message : String(err), true);
  }
}

// A page just made by page.create has no blocks yet, so its view can be drawn from the create
// answer at once, without waiting for page.get. Keys typed right after "New page" then land
// in the title instead of being lost while the page loads.
const created = new Map<string, Page>();

export function peekCreatedPage(pageId: string): Page | undefined {
  return created.get(pageId);
}

export function forgetCreatedPage(pageId: string): void {
  created.delete(pageId);
}

/** Opens a page just made. Call mayLeavePage() before making it: this does not ask again. */
export async function openCreatedPage(page: Page): Promise<void> {
  created.set(page.id, page);
  await openPage(page.id, true);
}

export function setSearchOpen(open: boolean): void {
  set({ searchOpen: open, trashOpen: open ? false : state.trashOpen });
}

export function setTrashOpen(open: boolean): void {
  set({ trashOpen: open, searchOpen: open ? false : state.searchOpen });
}

let jumpSeq = 0;
/** Opens a page and scrolls to one of its blocks, marking it briefly. */
export async function openPageAt(pageId: string, blockId: string): Promise<void> {
  jumpSeq += 1;
  set({ jump: { pageId, blockId, seq: jumpSeq } });
  await openPage(pageId);
}

export function clearJump(seq: number): void {
  if (state.jump?.seq === seq) set({ jump: null });
}

export function setPageNotice(notice: AppState['pageNotice']): void {
  set({ pageNotice: notice });
}

// ----- page titles by id -----

export interface PageLabel {
  title: string;
  iconEmoji: string | null;
  /** False when the page no longer exists. */
  exists: boolean;
  /** True while the page is in the trash. */
  trashed: boolean;
  isDatabase: boolean;
}

const labels = new Map<string, PageLabel>();
export function labelOf(pageId: string): PageLabel | undefined {
  return labels.get(pageId);
}
const labelListeners = new Set<() => void>();
const loading = new Set<string>();

function loadLabel(pageId: string): void {
  if (loading.has(pageId)) return;
  loading.add(pageId);
  call('page.label', { pageId })
    .then((label) => {
      labels.set(
        pageId,
        label ? { title: label.title, iconEmoji: label.iconEmoji, exists: true, trashed: label.trashed, isDatabase: label.isDatabase } : { title: '', iconEmoji: null, exists: false, trashed: false, isDatabase: false },
      );
    })
    .catch((err: unknown) => {
      if (isCommandError(err, 'not_found')) labels.set(pageId, { title: '', iconEmoji: null, exists: false, trashed: false, isDatabase: false });
    })
    .finally(() => {
      loading.delete(pageId);
      for (const l of labelListeners) l();
    });
}

/** Title and icon of a page, kept fresh when the tree changes. Undefined while loading. */
export function usePageLabel(pageId: string): PageLabel | undefined {
  const label = useSyncExternalStore(
    (l) => {
      labelListeners.add(l);
      return () => labelListeners.delete(l);
    },
    () => labels.get(pageId),
  );
  useEffect(() => {
    if (pageId !== '' && !labels.has(pageId)) loadLabel(pageId);
  }, [pageId]);
  return label;
}

/** A title the window already knows (typed in the title box) goes straight into the cache. */
export function rememberTitle(pageId: string, title: string): void {
  const old = labels.get(pageId);
  labels.set(pageId, { title, iconEmoji: old?.iconEmoji ?? null, exists: true, trashed: old?.trashed ?? false, isDatabase: old?.isDatabase ?? false });
  for (const l of labelListeners) l();
}

let wired = false;
/** Call once at start: keeps treeVersion and the title cache in step with the main process. */
export function wireEvents(): void {
  if (wired) return;
  wired = true;
  onEvent('tree.changed', ({ pageIds }) => {
    for (const id of pageIds) if (labels.has(id)) loadLabel(id);
    set({ treeVersion: state.treeVersion + 1 });
  });
}

export const UNTITLED: string = t.shell.untitled;

export function setSettingsOpen(open: boolean): void {
  set({ settingsOpen: open, searchOpen: open ? false : state.searchOpen, trashOpen: open ? false : state.trashOpen });
}

let exchangeSeq = 0;
/** Opens the export or import window (null closes it). `pageId` null: export every page. */
export function setExchange(ask: { kind: 'export'; pageId: string | null } | { kind: 'import'; from: 'folder' | 'file' } | null): void {
  exchangeSeq += 1;
  set({ exchange: ask === null ? null : { ...ask, seq: exchangeSeq }, settingsOpen: false, searchOpen: false, trashOpen: false });
}

// ----- tabs -----

let tabSeq = 0;
function newTabId(): string {
  tabSeq += 1;
  return `tab-${Date.now().toString(36)}-${tabSeq}-${Math.random().toString(36).slice(2, 10)}`;
}

/** Tabs closed in this window, newest last (Ctrl+Shift+T brings them back). */
const closedTabs: Tab[] = [];

/** Makes a tab the shown one; the page that was shown is saved first. */
export async function switchTab(tabId: string): Promise<void> {
  const tab = state.tabs.find((x) => x.id === tabId);
  if (!tab || tabId === state.activeTab) return;
  if (!(await mayLeavePage())) return;
  if (!state.tabs.some((x) => x.id === tabId)) return; // closed while the page was being saved
  set({
    activeTab: tab.id,
    home: tab.place === HOME,
    pageId: tab.place === HOME ? null : tab.place,
    back: tab.back,
    forward: tab.forward,
    searchOpen: false,
    trashOpen: false,
  });
}

/** A new tab after the active one, on a page, Home, or empty. `activate` false opens it behind. */
export async function newTab(place: string | null = null, activate = true): Promise<void> {
  const tab: Tab = { id: newTabId(), place, back: [], forward: [] };
  const at = state.tabs.findIndex((x) => x.id === state.activeTab);
  const tabs = [...state.tabs];
  tabs.splice(at + 1, 0, tab);
  set({ tabs });
  if (!activate) return;
  await switchTab(tab.id);
  // the person stayed on the page to save something: no empty tab is left behind
  if (state.activeTab !== tab.id) set({ tabs: state.tabs.filter((x) => x.id !== tab.id) });
}

export async function openInNewTab(pageId: string): Promise<void> {
  await newTab(pageId, false);
}

export async function closeTab(tabId: string = state.activeTab): Promise<void> {
  if (!state.tabs.some((x) => x.id === tabId)) return;
  if (tabId === state.activeTab && !(await mayLeavePage())) return;
  const i = state.tabs.findIndex((x) => x.id === tabId);
  const tab = state.tabs[i];
  if (!tab) return;
  closedTabs.push(tab);
  if (closedTabs.length > 20) closedTabs.shift();
  const rest = state.tabs.filter((x) => x.id !== tabId);
  if (rest.length === 0) {
    // the last tab closes into an empty one; the window stays open
    const empty: Tab = { id: newTabId(), place: null, back: [], forward: [] };
    set({ tabs: [empty], activeTab: empty.id, home: false, pageId: null, back: [], forward: [], searchOpen: false, trashOpen: false });
    return;
  }
  if (tab.id !== state.activeTab) {
    set({ tabs: rest });
    return;
  }
  // focus goes to the tab on its right, or on its left if it was the last
  const next = rest[Math.min(i, rest.length - 1)]!;
  set({
    tabs: rest,
    activeTab: next.id,
    home: next.place === HOME,
    pageId: next.place === HOME ? null : next.place,
    back: next.back,
    forward: next.forward,
    searchOpen: false,
    trashOpen: false,
  });
}

export async function reopenClosedTab(): Promise<void> {
  const tab = closedTabs.pop();
  if (!tab) return;
  const restored: Tab = { ...tab, id: newTabId() };
  const at = state.tabs.findIndex((x) => x.id === state.activeTab);
  const tabs = [...state.tabs];
  tabs.splice(at + 1, 0, restored);
  set({ tabs });
  await switchTab(restored.id);
}

export async function cycleTab(dir: 1 | -1): Promise<void> {
  const i = state.tabs.findIndex((x) => x.id === state.activeTab);
  const n = state.tabs.length;
  const next = state.tabs[(i + dir + n) % n];
  if (next) await switchTab(next.id);
}

/** Ctrl+1..8 go to that tab, Ctrl+9 to the last one. */
export async function goToTab(n: number): Promise<void> {
  const tab = n >= 9 ? state.tabs[state.tabs.length - 1] : state.tabs[n - 1];
  if (tab) await switchTab(tab.id);
}

/** A page that is gone leaves every tab (not only the active one). */
function dropPagesFromTabs(ids: ReadonlySet<string>): void {
  const keep = (list: string[]) => list.filter((p) => !ids.has(p));
  const tabs = state.tabs.map((tab) =>
    tab.id === state.activeTab ? tab : { ...tab, place: tab.place !== null && ids.has(tab.place) ? null : tab.place, back: keep(tab.back), forward: keep(tab.forward) },
  );
  set({ tabs });
}

// ----- stored session: this window's tabs survive a restart -----

const SESSION_SAVE_MS = 300;
let sessionTimer: number | null = null;
let sessionReady = false;

function scheduleSessionSave(): void {
  if (!sessionReady) return;
  if (sessionTimer !== null) window.clearTimeout(sessionTimer);
  sessionTimer = window.setTimeout(() => void saveSession(), SESSION_SAVE_MS);
}

/** history in the tabs table is one list: "b:<place>" back, "f:<place>" forward, "h" when the tab shows Home. */
export function encodeHistory(tab: Tab): string[] {
  return [...tab.back.map((p) => `b:${p}`), ...tab.forward.map((p) => `f:${p}`), ...(tab.place === HOME ? ['h'] : [])];
}

export function decodeTab(id: string, pageId: string | null, history: string[]): Tab {
  const back: string[] = [];
  const forward: string[] = [];
  let home = false;
  for (const h of Array.isArray(history) ? history : []) {
    if (typeof h !== 'string') continue;
    if (h === 'h') home = true;
    else if (h.startsWith('b:')) back.push(h.slice(2));
    else if (h.startsWith('f:')) forward.push(h.slice(2));
  }
  return { id, place: home ? HOME : pageId, back, forward };
}

export async function saveSession(): Promise<void> {
  if (sessionTimer !== null) window.clearTimeout(sessionTimer);
  sessionTimer = null;
  const windowId = state.windowId;
  if (!sessionReady || windowId === null) return;
  try {
    await call('session.save', {
      windowId,
      tabs: state.tabs.map((tab, i) => ({
        id: tab.id,
        pageId: tab.place === HOME ? null : tab.place,
        position: i,
        isActive: tab.id === state.activeTab,
        scrollTop: 0,
        history: encodeHistory(tab),
      })),
    });
  } catch {
    // the next change tries again
  }
}

/**
 * At start: who this window is, and what it shows. A restored window gets its stored tabs back
 * (unless the start-up setting says Home); a window opened on a page shows that page; otherwise the
 * page opened last, as before tabs existed.
 */
export async function initWindow(startup: 'last' | 'home'): Promise<void> {
  await loadLayout();
  let identity: Awaited<ReturnType<typeof call<'window.whoami'>>> | null = null;
  try {
    identity = await call('window.whoami');
  } catch {
    identity = null;
  }
  if (identity) {
    set({ windowId: identity.windowId });
    if (identity.restored && identity.sidebar) {
      set({ sidebarWidth: Math.min(SIDEBAR_MAX, Math.max(SIDEBAR_MIN, identity.sidebar.width)), sidebarCollapsed: identity.sidebar.collapsed });
    }
  }
  let tabs: Tab[] = [];
  let active: string | null = null;
  if (identity?.startPageId) {
    tabs = [{ id: newTabId(), place: identity.startPageId, back: [], forward: [] }];
  } else if (startup === 'home') {
    tabs = [{ id: newTabId(), place: HOME, back: [], forward: [] }];
  } else if (identity?.restored) {
    try {
      const session = await call('session.get');
      const mine = session.tabs.filter((x) => x.windowId === identity.windowId).sort((a, b) => a.position - b.position);
      tabs = mine.map((x) => decodeTab(x.id, x.pageId, x.history));
      active = mine.find((x) => x.isActive)?.id ?? null;
    } catch {
      tabs = [];
    }
  }
  if (tabs.length === 0) {
    let place: string | null = null;
    try {
      const recent = await call('page.recent', { limit: 1 });
      place = recent[0]?.id ?? null;
    } catch {
      place = null;
    }
    tabs = [{ id: newTabId(), place, back: [], forward: [] }];
  }
  const shown = tabs.find((x) => x.id === active) ?? tabs[0]!;
  set({
    tabs,
    activeTab: shown.id,
    home: shown.place === HOME,
    pageId: shown.place === HOME ? null : shown.place,
    back: shown.back,
    forward: shown.forward,
  });
  sessionReady = true;
  await saveSession();
}
