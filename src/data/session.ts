// Open windows and tabs, so the app reopens as it was left.
import type { Ctx } from './context.ts';
import { iso } from './context.ts';
import { tx } from './db.ts';
import { fail } from './errors.ts';
import type { TabState, WindowState } from './types.ts';

function parseJson<T>(text: string, fallback: T): T {
  try {
    return JSON.parse(text) as T;
  } catch {
    return fallback;
  }
}

export function getSession(ctx: Ctx): { windows: WindowState[]; tabs: TabState[] } {
  const windows = ctx.db
    .prepare('select id, bounds, sidebar_width, sidebar_collapsed, position from windows order by position, id')
    .all<{ id: string; bounds: string; sidebar_width: number; sidebar_collapsed: number; position: number }>()
    .map((w) => ({
      id: w.id,
      bounds: parseJson(w.bounds, { x: 0, y: 0, width: 1200, height: 800 }),
      sidebarWidth: w.sidebar_width,
      sidebarCollapsed: w.sidebar_collapsed === 1,
      position: w.position,
    }));
  const tabs = ctx.db
    .prepare('select id, window_id, page_id, position, is_active, scroll_top, history from tabs order by window_id, position, id')
    .all<{ id: string; window_id: string; page_id: string | null; position: number; is_active: number; scroll_top: number; history: string }>()
    .map((t) => ({
      id: t.id,
      windowId: t.window_id,
      pageId: t.page_id,
      position: t.position,
      isActive: t.is_active === 1,
      scrollTop: t.scroll_top,
      history: parseJson<string[]>(t.history, []),
    }));
  return { windows, tabs };
}

export function saveTabs(ctx: Ctx, input: { windowId: string; tabs: Omit<TabState, 'windowId'>[] }): void {
  tx(ctx.db, () => {
    const w = ctx.db.prepare('select 1 as x from windows where id = ?').get(input.windowId);
    if (!w) fail('not_found', 'That window is not in the saved session.', { windowId: input.windowId });
    ctx.db.prepare('delete from tabs where window_id = ?').run(input.windowId);
    const pageExists = ctx.db.prepare('select 1 as x from pages where id = ?');
    const ins = ctx.db.prepare(
      'insert into tabs (id, window_id, page_id, position, is_active, scroll_top, history) values (?, ?, ?, ?, ?, ?, ?)',
    );
    for (const t of input.tabs) {
      // a page deleted since the tab was last saved must not make saving fail
      const pageId = t.pageId !== null && pageExists.get(t.pageId) ? t.pageId : null;
      ins.run(t.id, input.windowId, pageId, t.position, t.isActive ? 1 : 0, Math.round(t.scrollTop ?? 0), JSON.stringify(t.history ?? []));
    }
  });
}

export function saveWindow(ctx: Ctx, window: WindowState): void {
  // the table allows 160..600 for the sidebar; clamp instead of refusing a drag that went too far
  const width = Math.min(600, Math.max(160, Math.round(window.sidebarWidth)));
  tx(ctx.db, () => {
    ctx.db
      .prepare(
        `insert into windows (id, bounds, sidebar_width, sidebar_collapsed, position, updated_at)
         values (?, ?, ?, ?, ?, ?)
         on conflict(id) do update set bounds = excluded.bounds, sidebar_width = excluded.sidebar_width,
           sidebar_collapsed = excluded.sidebar_collapsed, position = excluded.position, updated_at = excluded.updated_at`,
      )
      .run(window.id, JSON.stringify(window.bounds), width, window.sidebarCollapsed ? 1 : 0, window.position, iso(ctx));
  });
}

export function removeWindow(ctx: Ctx, windowId: string): void {
  tx(ctx.db, () => {
    ctx.db.prepare('delete from windows where id = ?').run(windowId);
  });
}
