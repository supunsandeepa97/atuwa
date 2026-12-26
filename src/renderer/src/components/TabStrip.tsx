// The strip at the top of the window: the tabs of this window and the new-tab button. The system draws
// its three window buttons over one end: the right on Windows, the left on a Mac, either on Linux.
import { useEffect, useRef } from 'react';
import type { KeyboardEvent } from 'react';
import { FileText, House, Plus, Table, X } from 'lucide-react';
import { t } from '../strings/index.ts';
import { closeTab, HOME, newTab, switchTab, UNTITLED, useAppState, usePageLabel } from '../state/app.ts';
import type { Tab } from '../state/app.ts';
import { BrandIcon } from './BrandMark.tsx';
import { SYSTEM } from '../lib/platform.ts';

/** Room for the window buttons. Mac and Linux say where theirs are (and that a full-screen Mac has none). */
const ROOM =
  SYSTEM === 'windows'
    ? 'ps-2 pe-[calc(var(--tk-caption-button-width)*3+var(--tk-space-8))]'
    : 'pl-[calc(env(titlebar-area-x,0px)+var(--tk-space-8))] pr-[calc(100vw-env(titlebar-area-x,0px)-env(titlebar-area-width,100vw)+var(--tk-space-8))]';

function useTabTitle(tab: Tab): { title: string; icon: string | null; isDatabase?: boolean } {
  const label = usePageLabel(tab.place !== null && tab.place !== HOME ? tab.place : '');
  if (tab.place === HOME) return { title: t.desktop.tabs.home, icon: null };
  if (tab.place === null) return { title: t.desktop.tabs.empty, icon: null };
  if (label !== undefined && !label.exists) return { title: t.desktop.tabs.gone, icon: null };
  return { title: label === undefined ? '' : label.title === '' ? UNTITLED : label.title, icon: label?.iconEmoji ?? null, isDatabase: label?.isDatabase };
}

function TabItem({ tab, index, count, active }: { tab: Tab; index: number; count: number; active: boolean }) {
  const { title, icon, isDatabase } = useTabTitle(tab);
  const ref = useRef<HTMLButtonElement>(null);
  const d = t.desktop.tabs;

  useEffect(() => {
    if (active) ref.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [active]);

  const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>): void => {
    const strip = e.currentTarget.closest('[role="tablist"]');
    const all = strip ? [...strip.querySelectorAll<HTMLButtonElement>('[role="tab"]')] : [];
    const at = all.indexOf(e.currentTarget);
    const focus = (i: number): void => all[(i + all.length) % all.length]?.focus();
    if (e.key === 'ArrowRight') focus(at + 1);
    else if (e.key === 'ArrowLeft') focus(at - 1);
    else if (e.key === 'Home') focus(0);
    else if (e.key === 'End') focus(all.length - 1);
    else if (e.key === 'Delete') void closeTab(tab.id);
    else return;
    e.preventDefault();
  };

  return (
    <div
      data-testid="tab"
      data-active={active}
      data-place={tab.place ?? ''}
      className={`group relative flex h-8 w-(--tk-tab-max-width) min-w-(--tk-tab-min-width) shrink items-center rounded-md ${
        active ? 'bg-bg font-semibold text-fg' : 'text-muted hover:bg-surface-hover'
      }`}
      onAuxClick={(e) => {
        if (e.button === 1) {
          e.preventDefault();
          void closeTab(tab.id);
        }
      }}
    >
      {active ? <span aria-hidden="true" className="absolute inset-x-2 top-0 h-0.5 rounded-pill bg-accent" /> : null}
      <button
        ref={ref}
        type="button"
        role="tab"
        aria-selected={active}
        aria-label={`${title}, ${d.position(index + 1, count)}`}
        tabIndex={active ? 0 : -1}
        title={title}
        className="app-no-drag flex h-full min-w-0 flex-1 items-center gap-2 rounded-md ps-2 pe-1 text-start text-sm"
        onClick={() => void switchTab(tab.id)}
        onKeyDown={onKeyDown}
      >
        <span aria-hidden="true" className="inline-flex w-4 shrink-0 justify-center">
          {tab.place === HOME ? <House size={14} strokeWidth={1.75} /> : (icon ?? (isDatabase ? <Table size={14} strokeWidth={1.75} /> : <FileText size={14} strokeWidth={1.75} />))}
        </span>
        <span className="min-w-0 flex-1 truncate" data-testid="tab-title">
          {title}
        </span>
      </button>
      <button
        type="button"
        tabIndex={-1}
        aria-label={d.close(title)}
        data-testid="tab-close"
        className={`app-no-drag me-1 inline-flex size-5 shrink-0 items-center justify-center rounded-sm text-muted hover:bg-surface-active hover:text-fg ${
          active ? '' : 'invisible group-hover:visible'
        }`}
        onClick={() => void closeTab(tab.id)}
      >
        <X size={12} strokeWidth={1.75} aria-hidden="true" />
      </button>
    </div>
  );
}

export function TabStrip() {
  const { tabs, activeTab, pageId, home } = useAppState();
  const activeLabel = usePageLabel(pageId ?? '');
  const title = home ? t.desktop.tabs.home : pageId === null ? '' : activeLabel !== undefined && !activeLabel.exists ? t.desktop.tabs.gone : activeLabel?.title === '' ? UNTITLED : (activeLabel?.title ?? '');
  useEffect(() => {
    document.title = title === '' ? t.shell.app.name : t.shell.app.windowTitle(title);
  }, [title]);

  return (
    <header
      data-testid="window-strip"
      className={`app-drag flex h-(--tk-tabstrip-height) shrink-0 items-center gap-1 border-b border-border bg-surface ${ROOM} text-sm text-muted`}
    >
      <span className="flex h-full shrink-0 items-center pe-1.5 ps-1" title={t.shell.app.name} data-testid="strip-logo">
        <BrandIcon size={20} />
      </span>
      <div role="tablist" aria-label={t.desktop.tabs.listLabel} data-testid="tab-list" className="flex min-w-0 shrink items-center gap-1 overflow-x-auto">
        {tabs.map((tab, i) => (
          <TabItem key={tab.id} tab={tab} index={i} count={tabs.length} active={tab.id === activeTab} />
        ))}
      </div>
      <button
          type="button"
          aria-label={t.desktop.tabs.newTab}
          title={t.desktop.tabs.newTab}
          data-testid="new-tab"
          className="app-no-drag inline-flex size-7 shrink-0 items-center justify-center rounded-md text-muted hover:bg-surface-hover hover:text-fg"
          onClick={() => void newTab(null)}
        >
          <Plus size={16} strokeWidth={1.75} aria-hidden="true" />
        </button>
      <div className="min-w-0 flex-1" />
    </header>
  );
}
