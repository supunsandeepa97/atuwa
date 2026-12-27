// The app window: the tab strip at the top (Windows draws its three buttons over the right end),
// the sidebar, the page of the active tab, and the search, trash, move-to and settings windows.
import { Crash } from './components/Crash.tsx';
import { ConfirmDialog } from './components/ConfirmDialog.tsx';
import { useEffect, useState } from 'react';
import { Plus } from 'lucide-react';
import { Home } from './components/Home.tsx';
import { MoveToDialog } from './components/MoveToDialog.tsx';
import { AppNotice } from './components/AppNotice.tsx';
import { PageTopBar } from './components/PageTopBar.tsx';
import { dialogOpen } from './components/Dialog.tsx';
import { ExchangeDialog } from './components/ExchangeDialog.tsx';
import { PageView } from './components/PageView.tsx';
import { copyPageLink, quickNote } from './lib/pageActions.ts';
import { loadPrefs } from './lib/prefs.ts';
import { SearchDialog } from './components/SearchDialog.tsx';
import { SettingsDialog } from './components/Settings.tsx';
import { Sidebar } from './components/Sidebar.tsx';
import { TabStrip } from './components/TabStrip.tsx';
import { TrashPanel } from './components/TrashPanel.tsx';
import { call, onEvent } from './lib/bridge.ts';
import { isMac, mainKey } from './lib/platform.ts';
import { resetWindowDim } from './lib/windowDim.tsx';
import { t } from './strings/index.ts';
import {
  attempt, closeTab, cycleTab, getAppState, goBack, goForward, goToTab, initWindow, newTab, openCreatedPage, openPage, reopenClosedTab, saveOpenPage, saveSession,
  setSearchOpen, setSettingsOpen, setSidebarCollapsed, useAppState, wireEvents,
} from './state/app.ts';

function NoPageOpen() {
  const [error, setError] = useState<string | null>(null);
  const create = async (): Promise<void> => {
    try {
      const { page } = await call('page.create', { parentId: null });
      await openCreatedPage(page);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };
  return (
    <div className="flex h-[calc(100%-var(--tk-topbar-height))] flex-col items-center justify-center gap-3 px-6 text-center" data-testid="no-page">
      <p className="text-lg text-fg">{t.shell.app.noPageTitle}</p>
      <p className="text-sm text-muted">{t.shell.app.noPageHint}</p>
      <button
        type="button"
        className="flex h-(--tk-control-md) items-center gap-2 rounded-md bg-accent px-3 text-sm text-on-accent hover:bg-accent-hover"
        onClick={() => void create()}
      >
        <Plus size={16} strokeWidth={1.75} aria-hidden="true" />
        {t.shell.app.newPage}
      </button>
      {error !== null ? (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
}

/** Ctrl+plus (also Ctrl+= and the number pad), Ctrl+minus, Ctrl+0: window zoom. Command on a Mac. */
function zoomStep(e: KeyboardEvent): 1 | -1 | 0 | null {
  if (!mainKey(e) || e.altKey) return null;
  if (e.key === '+' || e.key === '=' || e.code === 'NumpadAdd') return 1;
  if ((e.key === '-' || e.key === '_' || e.code === 'NumpadSubtract') && !e.shiftKey) return -1;
  if ((e.key === '0' || e.code === 'Numpad0') && !e.shiftKey) return 0;
  return null;
}

export function App() {
  const { pageId, home, leaveAsk } = useAppState();
  const [ready, setReady] = useState(false);

  useEffect(() => {
    wireEvents();
    resetWindowDim(); // a reloaded window starts with the caption strip plain
    // Colour scheme and text size first, then this window's tabs (restored, or the page opened last).
    loadPrefs()
      .then((prefs) => initWindow(prefs.startup))
      .catch(() => undefined)
      .finally(() => setReady(true));

    // The window is closing: save the page and the tabs, then tell the main process it may close.
    const offFlush = onEvent('app.flush', ({ round }) => {
      void saveOpenPage()
        .then((ok) => saveSession().then(() => ok))
        .catch(() => false)
        .then((ok) => window.notes.flushed(round, ok));
    });

    // a link to a page of this app was clicked (in a page, or "open" in the little link bar)
    const offLink = onEvent('app.openPage', ({ pageId: id }) => void openPage(id));

    const offSettings = onEvent('app.openSettings', () => {
      if (!dialogOpen()) setSettingsOpen(true);
    });

    const onKey = (e: KeyboardEvent): void => {
      const main = mainKey(e);
      const plain = main && !e.shiftKey && !e.altKey;
      // back and forward: Alt and an arrow; on a Mac those keys move by a word, so Command and a bracket
      const back = isMac ? plain && e.code === 'BracketLeft' : e.altKey && !e.ctrlKey && !e.shiftKey && e.key === 'ArrowLeft';
      const forward = isMac ? plain && e.code === 'BracketRight' : e.altKey && !e.ctrlKey && !e.shiftKey && e.key === 'ArrowRight';
      const zoom = zoomStep(e);
      if (zoom !== null) {
        e.preventDefault();
        void call('window.zoom', { step: zoom }).catch(() => undefined);
      } else if (dialogOpen()) {
        // page history, export and import: no other page or window opens under or over them
        if (main || (e.altKey && e.key.startsWith('Arrow'))) {
          const inText = e.target instanceof HTMLElement && (e.target.isContentEditable || e.target.tagName === 'INPUT');
          if (!inText && !(plain && e.code === 'KeyC')) e.preventDefault();
        }
      } else if (plain && e.key.toLowerCase() === 'p') {
        e.preventDefault();
        setSearchOpen(true);
      } else if (plain && (e.key === ',' || e.code === 'Comma')) {
        e.preventDefault();
        setSettingsOpen(true);
      } else if (e.ctrlKey && !e.altKey && e.key === 'Tab') {
        e.preventDefault();
        void cycleTab(e.shiftKey ? -1 : 1);
      } else if (plain && e.code === 'KeyT') {
        e.preventDefault();
        void newTab(null);
      } else if (main && e.shiftKey && !e.altKey && e.code === 'KeyT') {
        e.preventDefault();
        void reopenClosedTab();
      } else if (plain && e.code === 'KeyW') {
        e.preventDefault();
        void closeTab();
      } else if (plain && /^Digit[1-9]$/.test(e.code)) {
        e.preventDefault();
        void goToTab(Number(e.code.slice(5)));
      } else if (back || forward) {
        e.preventDefault();
        void (back ? goBack() : goForward());
      } else if (plain && e.code === 'Backslash') {
        e.preventDefault();
        setSidebarCollapsed(!getAppState().sidebarCollapsed);
      } else if (main && e.shiftKey && !e.altKey && e.code === 'KeyN') {
        e.preventDefault();
        void attempt(quickNote);
      } else if (plain && e.code === 'KeyL') {
        const open = getAppState().pageId;
        if (open !== null) {
          e.preventDefault();
          void attempt(() => copyPageLink(open));
        }
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => {
      offFlush();
      offLink();
      offSettings();
      window.removeEventListener('keydown', onKey, true);
    };
  }, []);

  return (
    <div className="flex h-full flex-col bg-bg text-fg" data-testid="app" data-ready={ready}>
      <TabStrip />
      <div className="flex min-h-0 flex-1">
        <Sidebar />
        <main className="min-w-0 flex-1 overflow-y-auto" aria-label={t.shell.app.pageLandmark}>
          {!ready ? null : home ? (
            <>
              <PageTopBar pageId={null} />
              <Home />
            </>
          ) : pageId === null ? (
            <>
              <PageTopBar pageId={null} />
              <NoPageOpen />
            </>
          ) : (
            <Crash key={pageId}>
              <PageView pageId={pageId} />
            </Crash>
          )}
        </main>
      </div>
      <SearchDialog />
      <TrashPanel />
      <MoveToDialog />
      <SettingsDialog />
      <ExchangeDialog />
      <AppNotice />
      {leaveAsk !== null ? (
        <ConfirmDialog
          title={t.editor.frame.leaveTitle}
          body={t.editor.frame.leaveBody}
          confirmLabel={t.editor.frame.leaveConfirm}
          onConfirm={() => leaveAsk(true)}
          onCancel={() => leaveAsk(false)}
        />
      ) : null}
    </div>
  );
}
