// The main process: owns the database file, the windows and the jobs. The only place that
// touches disk. The window reaches it through the commands in shared/api.ts and nothing else.
import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, nativeTheme, protocol, safeStorage, screen, session, shell } from 'electron';
import type { IpcMainInvokeEvent, WebContents } from 'electron';
import { randomUUID } from 'node:crypto';
import { closeSync, copyFileSync, existsSync, mkdirSync, openSync, readFileSync, readSync, statSync } from 'node:fs';
import { basename, dirname, extname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
// electron-vite copies the file next to the built main process and gives back its path.
import schemaFile from '../../schema/001_pages.sql?asset';
import schema2File from '../../schema/002_databases.sql?asset';
import iconFile from '../../build/icon-256.png?asset';
import tokens from '../../design/tokens.json';
import { createCommands, runDailyJobs } from '../data/commands.ts';
import type { Ctx } from '../data/context.ts';
import { MIGRATIONS, openDatabase } from '../data/db.ts';
import { DataError, isDataError } from '../data/errors.ts';
import type { DataErrorCode } from '../data/errors.ts';
import * as files from '../data/files.ts';
import type { Sqlite } from '../data/sqlite.ts';
import type { Changes } from '../data/types.ts';
import { FILE_SCHEME, IPC_COMMAND, IPC_EVENT, IPC_FLUSHED } from '../shared/api.ts';
import type { AppEventName, AppEvents, Reply, ShellCommands } from '../shared/api.ts';
import { LEGACY_FOLDER, resolveDataDir } from './dataDir.ts';
import { titleBarColours } from './chrome.ts';
import {
  extractPreview, isRiskyToOpen, MAX_IMPORT_BYTES, MAX_PREVIEW_HTML_BYTES, MAX_PREVIEW_IMAGE_BYTES, parseRange,
  PREVIEW_TIMEOUT_MS, readCapped, safeFileName, SERVABLE, sniffImage, storedMime, webUrl,
} from './media.ts';
import type { BookmarkPreview, WindowIdentity } from '../shared/api.ts';
import { backupNow, listBackups } from '../data/backup.ts';
import { startProblem } from './startProblem.ts';
import { getSession, removeWindow, saveWindow } from '../data/session.ts';
import { getSetting, setSetting } from '../data/settings.ts';
import { restoreBackup, restoreFromFile } from './restore.ts';
import { resolveEndpoints } from './gdrive/endpoints.ts';
import { createGDrive, GDriveError } from './gdrive/sync.ts';
import type { GDrive } from './gdrive/sync.ts';

const here = dirname(fileURLToPath(import.meta.url));
const FLUSH_TIMEOUT_MS = 3000;

// ----- data folder: decided before anything else, because the single-instance lock is keyed on it -----
const dataDir = resolveDataDir({
  roaming: app.getPath('appData'),
  packaged: app.isPackaged,
  legacyInUse: existsSync(join(app.getPath('appData'), LEGACY_FOLDER, 'notes.db')),
  override: process.env.NOTESAPP_DATA_DIR,
  testOverride: process.env.NOTESAPP_TEST_DATA_DIR,
});
mkdirSync(dataDir, { recursive: true });
app.setPath('userData', dataDir);
app.setPath('sessionData', join(dataDir, 'session')); // Chromium's own files, kept apart from notes.db

// Stored pictures reach the window through our own address (notesfile://file/<id>), never a
// raw file:// path. Must be registered before the app is ready.
// `stream` lets the built-in video and audio players read the file in parts (range requests).
protocol.registerSchemesAsPrivileged([{ scheme: FILE_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } }]);

/** Pictures a page may use as icon or cover, by file ending. */
const IMAGE_TYPES: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
};
const MAX_IMAGE_BYTES = 20 * 1024 * 1024;

/** What the chooser offers for each media block. */
const PICK_FILTERS: Record<string, { name: string; extensions: string[] }[]> = {
  image: [{ name: 'Pictures', extensions: ['png', 'jpg', 'jpeg', 'gif', 'webp'] }],
  video: [{ name: 'Videos', extensions: ['mp4', 'm4v', 'webm', 'ogv'] }],
  audio: [{ name: 'Sound', extensions: ['mp3', 'wav', 'ogg', 'oga', 'm4a', 'aac', 'flac', 'opus'] }],
  pdf: [{ name: 'PDF', extensions: ['pdf'] }],
  file: [],
};

let db: Sqlite | null = null;
let ctxRef: Ctx | null = null;
/** Google Drive backup (off until the user connects). */
let gdrive: GDrive | null = null;
const flushed = new WeakSet<BrowserWindow>();

/** Each app window: its id in the stored session, and what it was opened for. Keyed by webContents id. */
interface WinInfo {
  win: BrowserWindow;
  windowId: string;
  startPageId: string | null;
  restored: boolean;
  sidebar: { width: number; collapsed: boolean } | null;
  /** True while this window shows a dialog over a scrim: the caption strip is dimmed to match. */
  dimmed: boolean;
}
const wins = new Map<number, WinInfo>();
/** One writer per page: page id -> webContents id of the window that may write it. */
const writers = new Map<string, number>();

/**
 * Lets go of the pages a window was writing (it moved to another page, reloaded or closed). A
 * window that shows one of them read-only is told, so it can ask to become the writer: it reloads
 * on `page.changed` and claims the page again (bug hunt, 30 Nov 2026).
 */
function letGo(contentsId: number, keep: string | null = null): void {
  const freed: string[] = [];
  for (const [p, holder] of writers) {
    if (holder === contentsId && p !== keep) {
      writers.delete(p);
      freed.push(p);
    }
  }
  if (freed.length === 0) return;
  for (const w of BrowserWindow.getAllWindows()) {
    if (w.isDestroyed() || w.webContents.id === contentsId) continue;
    for (const pageId of freed) w.webContents.send(`${IPC_EVENT}:page.changed`, { pageId, revision: 0, blockIds: [] });
  }
}
/** Windows whose commands are refused until they have reloaded (after a restore swapped the database). */
const reloading = new Set<number>();

const ZOOM_STEPS = [0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2];

function firstWindow(): BrowserWindow | null {
  for (const w of wins.values()) if (!w.win.isDestroyed()) return w.win;
  return null;
}

if (!app.requestSingleInstanceLock()) {
  app.quit(); // a copy is already running on this data folder; it gets 'second-instance' below
} else {
  app.on('second-instance', () => {
    const mainWindow = firstWindow();
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  });
  app.whenReady().then(start).catch((err: unknown) => {
    console.error('[notesapp] failed to start', err);
    try {
      const problem = startProblem(err, dataDir);
      const picked = dialog.showMessageBoxSync({
        type: 'error',
        title: 'Atuwa',
        message: problem.message,
        detail: problem.detail,
        buttons: ['Close', 'Open the notes folder'],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
      });
      if (picked === 1) {
        void shell.openPath(dataDir).finally(() => app.exit(1));
        return;
      }
    } catch {
      // no window system to show it on
    }
    app.exit(1);
  });
}

/** The migrations with the paths of their bundled copies (the source paths do not exist in the packaged app). */
function bundledMigrations(): typeof MIGRATIONS {
  const files: Record<number, string> = { 1: schemaFile, 2: schema2File };
  return MIGRATIONS.map((m) => {
    const file = files[m.version];
    if (!file) throw new Error(`migration ${m.version} is not bundled`);
    return { ...m, file };
  });
}

/** Opens notes.db, writing a safety copy to backups first if a migration is about to change it. */
function openNotes(): ReturnType<typeof openDatabase> {
  return openDatabase(join(dataDir, 'notes.db'), bundledMigrations(), { backupDir: join(dataDir, 'backups') });
}

function start(): void {
  db = openNotes();
  const ctx: Ctx = { db, now: () => new Date(), dataDir };
  ctxRef = ctx;
  const dataCommands = createCommands(ctx);
  // No application menu: its built-in keys (Ctrl+W closes the window, Ctrl+R reloads, its own zoom)
  // would fight the tab keys. The window handles its keys itself.
  Menu.setApplicationMenu(null);
  const shellCommands: Omit<ShellCommands, AsyncCommand> = {
    'file.import': (input: { bytes: Uint8Array; name: string }) => {
      const bytes = input?.bytes;
      if (!(bytes instanceof Uint8Array)) throw dataError('invalid', 'The file arrived in the wrong shape.');
      if (bytes.length > MAX_IMPORT_BYTES) throw dataError('invalid', 'That file is larger than 200 MB.');
      const name = safeFileName(typeof input.name === 'string' ? input.name : 'file');
      return files.importFile(ctx, { bytes, name, mime: storedMime(name, bytes) });
    },
    'file.info': (input: { fileId: string }) => files.getFile(ctx, String(input?.fileId ?? '')),
    'app.openExternal': (input: { url: string }) => {
      const u = webUrl(input?.url);
      if (!u) throw dataError('invalid', 'Only web addresses (http or https) can be opened.');
      void shell.openExternal(u.toString());
      return null;
    },
    'app.info': () => ({
      version: app.getVersion(),
      dataDir,
      databaseBytes: statSync(join(dataDir, 'notes.db')).size,
      packaged: app.isPackaged,
      sqlite: ctx.db.prepare('select sqlite_version() as v').get<{ v: string }>()?.v ?? '',
      electron: process.versions.electron ?? '',
    }),
    'clipboard.writeText': (input: { text: string }) => {
      if (typeof input?.text !== 'string' || input.text.length > 100_000) return null;
      clipboard.writeText(input.text);
      return null;
    },
    'file.url': (input: { fileId: string }) => {
      files.getFile(ctx, String(input?.fileId ?? '')); // refuses an unknown file with not_found
      return `${FILE_SCHEME}://file/${encodeURIComponent(input.fileId)}`;
    },
  };
  const commands: Record<string, (input: never) => unknown> = { ...dataCommands, ...shellCommands };

  // Asks for a picture with the system's open dialog and stores it. Async, so it is its own channel
  // inside the same command envelope (see the handler below).
  const pickImage = async (event: IpcMainInvokeEvent): Promise<unknown> => {
    const win = BrowserWindow.fromWebContents(event.sender);
    const opts = { properties: ['openFile' as const], filters: [{ name: 'Pictures', extensions: ['png', 'jpg', 'jpeg', 'gif', 'webp'] }] };
    const res = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts);
    const path = res.filePaths[0];
    if (res.canceled || path === undefined) return null;
    const mime = IMAGE_TYPES[extname(path).toLowerCase()];
    if (mime === undefined) throw dataError('invalid', 'That file is not a picture (PNG, JPEG, GIF or WebP).');
    const bytes = readFileSync(path);
    if (bytes.length > MAX_IMAGE_BYTES) throw dataError('invalid', 'That picture is larger than 20 MB.');
    return files.importFile(ctx, { bytes, name: basename(path), mime });
  };

  /** Any kind of file for a media block, through the system's open dialog. */
  const pickFile = async (event: IpcMainInvokeEvent, input: { kind?: unknown }): Promise<unknown> => {
    const kind = typeof input?.kind === 'string' && Object.hasOwn(PICK_FILTERS, input.kind) ? input.kind : 'file';
    const win = BrowserWindow.fromWebContents(event.sender);
    const opts = { properties: ['openFile' as const], filters: PICK_FILTERS[kind]! };
    const res = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts);
    const path = res.filePaths[0];
    if (res.canceled || path === undefined) return null;
    if (statSync(path).size > MAX_IMPORT_BYTES) throw dataError('invalid', 'That file is larger than 200 MB.');
    const bytes = readFileSync(path);
    const name = safeFileName(basename(path));
    return files.importFile(ctx, { bytes, name, mime: storedMime(name, bytes) });
  };

  const saveAs = async (event: IpcMainInvokeEvent, input: { fileId?: unknown }): Promise<unknown> => {
    const fileId = String(input?.fileId ?? '');
    const row = files.getFile(ctx, fileId);
    const src = files.filePath(ctx, fileId);
    const win = BrowserWindow.fromWebContents(event.sender);
    const opts = { defaultPath: join(app.getPath('downloads'), safeFileName(row.originalName)) };
    const res = win ? await dialog.showSaveDialog(win, opts) : await dialog.showSaveDialog(opts);
    if (res.canceled || !res.filePath) return false;
    copyFileSync(src, res.filePath);
    return true;
  };

  const openFile = async (_event: IpcMainInvokeEvent, input: { fileId?: unknown }): Promise<unknown> => {
    const fileId = String(input?.fileId ?? '');
    const row = files.getFile(ctx, fileId);
    // Stored files keep their own ending on disk; one that would run a program is not opened.
    if (isRiskyToOpen(row.originalName) || isRiskyToOpen(row.relPath)) {
      throw dataError('invalid', 'This kind of file could run a program, so the app does not open it. Download it instead.');
    }
    const problem = await shell.openPath(files.filePath(ctx, fileId));
    if (problem !== '') throw dataError('invalid', problem);
    return null;
  };

  const bookmarkPreview = async (_event: IpcMainInvokeEvent, input: { url?: unknown }): Promise<BookmarkPreview> => {
    const start = webUrl(input?.url);
    if (!start) throw dataError('invalid', 'Only web addresses (http or https) can be bookmarked.');
    const url = start.toString();
    const offline: BookmarkPreview = { offline: true, url };
    const get = async (address: string, accept: string): Promise<Response | null> => {
      const res = await fetch(address, {
        signal: AbortSignal.timeout(PREVIEW_TIMEOUT_MS),
        redirect: 'follow',
        headers: { accept, 'user-agent': 'Atuwa link preview' },
        credentials: 'omit',
      });
      // after redirects the address must still be a web address
      if (!webUrl(res.url || address) || !res.ok) {
        await res.body?.cancel().catch(() => undefined);
        return null;
      }
      return res;
    };
    try {
      const res = await get(url, 'text/html,application/xhtml+xml');
      if (!res) return offline;
      const type = res.headers.get('content-type') ?? '';
      if (!/text\/html|application\/xhtml/i.test(type)) {
        await res.body?.cancel().catch(() => undefined);
        return { offline: false, url, title: '', description: '', imageFileId: null };
      }
      const bytes = await readCapped(res.body, MAX_PREVIEW_HTML_BYTES, true);
      const html = new TextDecoder('utf-8', { fatal: false }).decode(bytes ?? new Uint8Array(0));
      const found = extractPreview(html, res.url || url);
      let imageFileId: string | null = null;
      if (found.imageUrl) {
        try {
          const img = await get(found.imageUrl, 'image/png,image/jpeg,image/gif,image/webp');
          const data = img ? await readCapped(img.body, MAX_PREVIEW_IMAGE_BYTES) : null;
          const mime = data ? sniffImage(data) : null;
          if (data && mime) imageFileId = files.importFile(ctx, { bytes: data, name: `preview${mime === 'image/jpeg' ? '.jpg' : `.${mime.slice(6)}`}`, mime }).id;
        } catch {
          imageFileId = null; // the preview works without its picture
        }
      }
      return { offline: false, url, title: found.title, description: found.description, imageFileId };
    } catch {
      return offline;
    }
  };

  const infoOf = (event: IpcMainInvokeEvent): WinInfo => {
    const info = wins.get(event.sender.id);
    if (!info) throw dataError('invalid', 'This window is not known to the app.');
    return info;
  };

  const whoami = async (event: IpcMainInvokeEvent): Promise<WindowIdentity> => {
    const info = infoOf(event);
    storeWindow(info); // the row must exist before the window saves its tabs
    return { windowId: info.windowId, startPageId: info.startPageId, restored: info.restored, sidebar: info.sidebar };
  };

  const openWindow = async (_event: IpcMainInvokeEvent, input: { pageId?: unknown }): Promise<{ windowId: string }> => {
    const pageId = typeof input?.pageId === 'string' && /^[0-9a-f-]{36}$/i.test(input.pageId) ? input.pageId : null;
    const info = createWindow({ windowId: randomUUID(), startPageId: pageId, restored: false, bounds: null, sidebar: null });
    return { windowId: info.windowId };
  };

  const saveLayout = async (event: IpcMainInvokeEvent, input: { sidebarWidth?: unknown; sidebarCollapsed?: unknown }): Promise<null> => {
    const info = infoOf(event);
    const width = typeof input?.sidebarWidth === 'number' && Number.isFinite(input.sidebarWidth) ? input.sidebarWidth : 260;
    info.sidebar = { width, collapsed: input?.sidebarCollapsed === true };
    storeWindow(info);
    return null;
  };

  const zoom = async (event: IpcMainInvokeEvent, input: { step?: unknown }): Promise<{ factor: number }> => {
    const step = input?.step === 1 || input?.step === -1 ? input.step : 0;
    const now = event.sender.getZoomFactor();
    let i = ZOOM_STEPS.findIndex((z) => z >= now - 0.001);
    if (i < 0) i = ZOOM_STEPS.length - 1;
    const next = step === 0 ? 1 : ZOOM_STEPS[Math.min(ZOOM_STEPS.length - 1, Math.max(0, i + step))]!;
    for (const w of wins.values()) if (!w.win.isDestroyed()) w.win.webContents.setZoomFactor(next);
    setSetting(ctx, 'window.zoom', next);
    return { factor: next };
  };

  // A dialog opened or closed over the scrim: the caption strip Windows draws (minimise, maximise,
  // close) is outside the page, so it is given the dimmed colour here, or it shows as a bright box.
  const dim = async (event: IpcMainInvokeEvent, input: { on?: unknown }): Promise<{ color: string }> => {
    const info = wins.get(event.sender.id);
    const on = input?.on === true;
    const dark = currentTheme === 'dark' || (currentTheme === 'system' && nativeTheme.shouldUseDarkColors);
    const colours = titleBarColours(tokens, dark, on);
    if (info && !info.win.isDestroyed()) {
      info.dimmed = on;
      try {
        info.win.setTitleBarOverlay({ ...colours, height: tokens.layout['tabstrip-height'] });
      } catch {
        // the overlay is not available on this system
      }
    }
    return { color: colours.color };
  };

  const claim = async (event: IpcMainInvokeEvent, input: { pageId?: unknown }): Promise<{ writer: boolean }> => {
    const pageId = String(input?.pageId ?? '');
    const me = event.sender.id;
    // a window writes one page at a time: the page it showed before is let go
    letGo(me, pageId);
    const holder = writers.get(pageId);
    if (holder !== undefined && holder !== me && wins.has(holder)) return { writer: false };
    writers.set(pageId, me);
    return { writer: true };
  };

  /** What the restore swap needs: a fresh backup, then close and open notes.db again. */
  const swapDeps = {
    dataDir,
    backupNow: () => backupNow(ctx).path,
    closeDb: () => {
      ctx.db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
      ctx.db.close();
    },
    openDb: () => {
      ctx.db = openNotes();
      db = ctx.db;
    },
  };

  // The restored file carries an old session: put this run's windows back in it, then reload
  // every window. Until a window has reloaded, its commands are refused (a save queued by the old
  // editor must not land in the restored database).
  const reloadAfterRestore = (): void => {
    writers.clear();
    for (const info of wins.values()) {
      if (info.win.isDestroyed()) continue;
      info.restored = false;
      info.startPageId = null;
      storeWindow(info);
      const id = info.win.webContents.id;
      reloading.add(id);
      flushed.delete(info.win);
      info.win.webContents.once('did-finish-load', () => reloading.delete(id));
      info.win.webContents.reloadIgnoringCache();
    }
  };

  const restore = async (_event: IpcMainInvokeEvent, input: { name?: unknown }): Promise<null> => {
    const name = String(input?.name ?? '');
    try {
      restoreBackup({ ...swapDeps, listNames: () => listBackups(ctx).map((b) => b.name) }, name);
    } catch (err) {
      if (isDataError(err)) throw err;
      throw dataError('invalid', err instanceof Error ? err.message : String(err));
    }
    reloadAfterRestore();
    return null;
  };

  // ----- Google Drive backup. Network only after the user presses Connect (D1). -----
  // NOTESAPP_GDRIVE_TEST_SERVER (a local fake Google) is honoured only when not packaged (D31).
  const { endpoints, test: gdriveTest } = resolveEndpoints({ packaged: app.isPackaged, testServer: process.env.NOTESAPP_GDRIVE_TEST_SERVER });
  const drive = createGDrive({
    dataDir,
    endpoints,
    testServer: gdriveTest,
    sealer: {
      available: () => safeStorage.isEncryptionAvailable(),
      seal: (text) => safeStorage.encryptString(text),
      open: (data) => safeStorage.decryptString(data),
    },
    // the system browser, never an app window (D5). With the test server, "the browser" is a
    // fetch that follows the fake sign-in page's redirect back to the loopback listener.
    openBrowser: async (url) => {
      if (gdriveTest) {
        const res = await fetch(url);
        await res.text();
        return;
      }
      await shell.openExternal(url);
    },
    makeLocalBackup: () => {
      const path = backupNow(ctx).path;
      return { path, name: basename(path) };
    },
    newestLocalBackup: () => {
      const b = listBackups(ctx).find((x) => !x.beforeUpdate);
      return b ? { path: b.path, name: b.name } : null;
    },
    restoreFile: (path) => {
      restoreFromFile(swapDeps, path);
      reloadAfterRestore();
    },
    knownSchemaVersions: MIGRATIONS.map((m) => m.version),
    onChange: () => {
      for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed()) w.webContents.send(`${IPC_EVENT}:gdrive.changed`, {});
    },
  });
  gdrive = drive;
  /** Google Drive refusals reach the window as plain words. */
  const gd = <I, O>(fn: (input: I) => Promise<O> | O) => async (_event: IpcMainInvokeEvent, input: I): Promise<O> => {
    try {
      return await fn(input);
    } catch (err) {
      if (err instanceof GDriveError) throw dataError('invalid', err.message);
      throw err;
    }
  };

  const asyncCommands: Record<AsyncCommand, (event: IpcMainInvokeEvent, input: never) => Promise<unknown>> = {
    'file.pickImage': (event) => pickImage(event),
    'file.pick': pickFile,
    'file.saveAs': saveAs,
    'file.open': openFile,
    'bookmark.preview': bookmarkPreview,
    'window.whoami': (event) => whoami(event),
    'window.open': openWindow,
    'window.saveLayout': saveLayout,
    'window.zoom': zoom,
    'window.dim': dim,
    'page.claim': claim,
    'backup.restore': restore,
    'gdrive.status': gd(() => drive.status()),
    'gdrive.configure': gd((input: { clientId?: unknown; clientSecret?: unknown }) =>
      drive.configure({ clientId: String(input?.clientId ?? ''), clientSecret: String(input?.clientSecret ?? '') })),
    'gdrive.connect': gd(() => drive.connect()),
    'gdrive.cancelConnect': gd(() => {
      drive.cancelConnect();
      return null;
    }),
    'gdrive.setPassphrase': gd((input: { passphrase?: unknown }) => drive.setPassphrase(String(input?.passphrase ?? ''))),
    'gdrive.unlock': gd((input: { passphrase?: unknown }) => drive.unlock(String(input?.passphrase ?? ''))),
    'gdrive.disconnect': gd(() => drive.disconnect()),
    'gdrive.backupNow': gd(() => drive.backupNow()),
    'gdrive.list': gd(() => drive.list()),
    'gdrive.restore': gd((input: { fileId?: unknown }) => drive.restore(String(input?.fileId ?? ''))),
  };

  // notesfile://file/<id>: stored pictures, sound and video only (an allow-list by stored type),
  // with byte ranges for the players. Never HTML, SVG, scripts or PDFs.
  protocol.handle(FILE_SCHEME, (request) => {
    try {
      const url = new URL(request.url);
      const id = decodeURIComponent(url.pathname.replace(/^\//, ''));
      if (url.hostname !== 'file' || !/^[0-9a-f-]{36}$/i.test(id)) return new Response(null, { status: 404 });
      const row = files.getFile(ctx, id);
      if (!SERVABLE.has(row.mime)) return new Response(null, { status: 403, headers: { 'x-content-type-options': 'nosniff' } });
      const path = files.filePath(ctx, id);
      const size = statSync(path).size;
      const base = { 'content-type': row.mime, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'accept-ranges': 'bytes' };
      const range = parseRange(request.headers.get('range'), size);
      if (range === 'bad') return new Response(null, { status: 416, headers: { ...base, 'content-range': `bytes */${size}` } });
      if (range === null) return new Response(readFileSync(path), { headers: { ...base, 'content-length': String(size) } });
      const length = range.end - range.start + 1;
      const buf = Buffer.alloc(length);
      const fd = openSync(path, 'r');
      try {
        readSync(fd, buf, 0, length, range.start);
      } finally {
        closeSync(fd);
      }
      return new Response(buf, {
        status: 206,
        headers: { ...base, 'content-length': String(length), 'content-range': `bytes ${range.start}-${range.end}/${size}` },
      });
    } catch {
      return new Response(null, { status: 404 });
    }
  });

  try {
    const jobs = runDailyJobs(ctx, { atStartup: true });
    if (jobs.backupPath) console.log('[notesapp] backup written', jobs.backupPath);
  } catch (err) {
    console.error('[notesapp] daily jobs failed', err);
  }

  ipcMain.handle(IPC_COMMAND, (event, name: unknown, input: unknown): Reply<unknown> | Promise<Reply<unknown>> => {
    if (!fromOurWindow(event)) return refusal('invalid', 'Commands are accepted from the app window only.');
    if (reloading.has(event.sender.id)) return refusal('invalid', 'The window is reloading after a restore.');
    if (typeof name === 'string' && Object.hasOwn(asyncCommands, name)) {
      return asyncCommands[name as AsyncCommand](event, input as never)
        .then((value): Reply<unknown> => ({ ok: true, value }))
        .catch((err: unknown) => {
          if (isDataError(err)) return { ok: false as const, code: err.code, message: err.message, detail: err.detail };
          console.error(`[notesapp] ${name} failed`, err);
          return refusal('internal', 'Something went wrong inside the app.');
        });
    }
    if (typeof name !== 'string' || !Object.hasOwn(commands, name)) return refusal('invalid', 'Unknown command.');
    try {
      const value = commands[name]!(input as never);
      const changes = (value as { changes?: Changes } | null | undefined)?.changes;
      if (changes) broadcast(changes, name === 'blocks.save' ? { sender: event.sender, pageId: (input as { pageId?: string })?.pageId } : null);
      if (name === 'settings.set') settingChanged(event.sender, input as { key?: unknown; value?: unknown });
      return { ok: true, value };
    } catch (err) {
      if (isDataError(err)) return { ok: false, code: err.code, message: err.message, detail: err.detail };
      console.error(`[notesapp] command ${name} failed`, err);
      return refusal('internal', 'Something went wrong inside the app.');
    }
  });

  ipcMain.on(IPC_FLUSHED, (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (win) finishClose(win);
  });

  session.defaultSession.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));

  applyTheme(getSetting<string>(ctx, 'appearance.theme', 'light'));
  nativeTheme.on('updated', () => applyTheme(currentTheme));

  // Reopen the windows of the last session (size, place, sidebar); a first start opens one window.
  const stored = getSession(ctx).windows;
  if (stored.length === 0) {
    createWindow({ windowId: randomUUID(), startPageId: null, restored: false, bounds: null, sidebar: null });
  } else {
    for (const w of stored) {
      createWindow({
        windowId: w.id,
        startPageId: null,
        restored: true,
        bounds: visibleBounds(w.bounds),
        sidebar: { width: w.sidebarWidth, collapsed: w.sidebarCollapsed },
      });
    }
  }

  // After the window is up: upload the newest local backup if Google Drive backup is on and it is
  // not in Drive yet (D23). Never blocks: it runs in the background and a failure only shows in
  // Settings, with another try later and at the next start.
  setTimeout(() => void drive.autoUpload(), 5000).unref();

  app.on('window-all-closed', () => {
    closeDatabase();
    app.quit();
  });
  app.on('will-quit', closeDatabase);
}

/** Commands that wait on a dialog, the disk or the network: answered through a promise. */
type AsyncCommand =
  | 'file.pickImage' | 'file.pick' | 'file.saveAs' | 'file.open' | 'bookmark.preview'
  | 'window.whoami' | 'window.open' | 'window.saveLayout' | 'window.zoom' | 'window.dim' | 'page.claim' | 'backup.restore'
  | 'gdrive.status' | 'gdrive.configure' | 'gdrive.connect' | 'gdrive.cancelConnect' | 'gdrive.setPassphrase' | 'gdrive.unlock'
  | 'gdrive.disconnect' | 'gdrive.backupNow' | 'gdrive.list' | 'gdrive.restore';

function dataError(code: DataErrorCode, message: string): DataError {
  return new DataError(code, message);
}

function refusal(code: 'invalid' | 'internal', message: string): Reply<never> {
  return { ok: false, code, message, detail: {} };
}

/** The page the window is allowed to show: the built file, or the dev server while developing. */
function rendererUrl(): string {
  const dev = !app.isPackaged ? process.env.ELECTRON_RENDERER_URL : undefined;
  return dev ?? pathToFileURL(join(here, '../renderer/index.html')).toString();
}

function sameDocument(url: string): boolean {
  try {
    const a = new URL(url);
    const b = new URL(rendererUrl());
    return a.protocol === b.protocol && a.host === b.host && a.pathname === b.pathname;
  } catch {
    return false;
  }
}

function fromOurWindow(event: IpcMainInvokeEvent): boolean {
  const frame = event.senderFrame;
  return frame !== null && frame === event.sender.mainFrame && sameDocument(frame.url);
}

/**
 * Turns what a command changed into events for the windows. The editor that sent a
 * blocks.save already knows what it saved, so it is not told about its own page body.
 */
function broadcast(changes: Changes, ownSave: { sender: WebContents; pageId: string | undefined } | null): void {
  const windows = BrowserWindow.getAllWindows().filter((w) => !w.isDestroyed());
  const send = <E extends AppEventName>(to: BrowserWindow[], name: E, payload: AppEvents[E]): void => {
    for (const w of to) w.webContents.send(`${IPC_EVENT}:${name}`, payload);
  };
  for (const body of changes.bodies) {
    const to = ownSave && ownSave.pageId === body.pageId ? windows.filter((w) => w.webContents !== ownSave.sender) : windows;
    send(to, 'page.changed', { pageId: body.pageId, revision: body.revision, blockIds: body.blockIds });
  }
  if (changes.pages.length > 0) send(windows, 'tree.changed', { pageIds: changes.pages });
  if (changes.trash) send(windows, 'trash.changed', {});
  if (changes.databases && changes.databases.length > 0) send(windows, 'database.changed', { databaseIds: changes.databases });
}

type Bounds = { x: number; y: number; width: number; height: number; maximized?: boolean };

/** Stored bounds, only if they still land on a screen that exists (a monitor may have gone). */
function visibleBounds(b: Bounds | null | undefined): Bounds | null {
  if (!b || ![b.x, b.y, b.width, b.height].every((n) => typeof n === 'number' && Number.isFinite(n))) return null;
  const width = Math.max(tokens.layout['window-min-width'], Math.round(b.width));
  const height = Math.max(tokens.layout['window-min-height'], Math.round(b.height));
  const onScreen = screen.getAllDisplays().some((d) => {
    const a = d.workArea;
    // at least 100 x 40 px of the strip must be on this display
    return b.x + width - 100 >= a.x && b.x + 100 <= a.x + a.width && b.y >= a.y - 10 && b.y + 40 <= a.y + a.height;
  });
  return onScreen ? { x: Math.round(b.x), y: Math.round(b.y), width, height, maximized: b.maximized === true } : null;
}

/** Writes the window's row (size, place, sidebar) to the stored session. */
function storeWindow(info: WinInfo): void {
  if (!ctxRef || info.win.isDestroyed()) return;
  const bounds = info.win.getNormalBounds();
  const position = [...wins.values()].indexOf(info);
  try {
    saveWindow(ctxRef, {
      id: info.windowId,
      bounds: { ...bounds, maximized: info.win.isMaximized() },
      sidebarWidth: info.sidebar?.width ?? 260,
      sidebarCollapsed: info.sidebar?.collapsed ?? false,
      position: Math.max(0, position),
    });
  } catch (err) {
    console.error('[notesapp] storing the window failed', err);
  }
}

let currentTheme = 'light';
/** Light, dark or follow Windows: Chromium's colour scheme and the caption-button colours follow it. */
function applyTheme(theme: string): void {
  currentTheme = theme === 'dark' || theme === 'system' ? theme : 'light';
  nativeTheme.themeSource = currentTheme === 'system' ? 'system' : currentTheme === 'dark' ? 'dark' : 'light';
  const dark = currentTheme === 'dark' || (currentTheme === 'system' && nativeTheme.shouldUseDarkColors);
  const c = dark ? tokens.color.dark : tokens.color;
  for (const w of wins.values()) {
    if (w.win.isDestroyed()) continue;
    try {
      w.win.setTitleBarOverlay({ ...titleBarColours(tokens, dark, w.dimmed), height: tokens.layout['tabstrip-height'] });
      w.win.setBackgroundColor(c.bg);
    } catch {
      // the overlay is not available on this system
    }
  }
}

/** A setting changed in one window: the main process applies what is its own, the other windows are told. */
function settingChanged(sender: WebContents, input: { key?: unknown; value?: unknown }): void {
  const key = typeof input?.key === 'string' ? input.key : '';
  if (key === 'appearance.theme') applyTheme(String(input.value));
  for (const w of wins.values()) {
    if (w.win.isDestroyed() || w.win.webContents === sender) continue;
    w.win.webContents.send(`${IPC_EVENT}:settings.changed`, { key, value: input.value });
  }
}

function createWindow(opts: { windowId: string; startPageId: string | null; restored: boolean; bounds: Bounds | null; sidebar: WinInfo['sidebar'] }): WinInfo {
  const dark = currentTheme === 'dark' || (currentTheme === 'system' && nativeTheme.shouldUseDarkColors);
  const colours = dark ? tokens.color.dark : tokens.color;
  // a second window opens a little down and to the right of the first
  const offset = wins.size * 32;
  const win = new BrowserWindow({
    width: opts.bounds?.width ?? 1200,
    height: opts.bounds?.height ?? 800,
    ...(opts.bounds ? { x: opts.bounds.x, y: opts.bounds.y } : wins.size > 0 ? { x: 80 + offset, y: 60 + offset } : {}),
    minWidth: tokens.layout['window-min-width'],
    minHeight: tokens.layout['window-min-height'],
    show: false,
    icon: iconFile, // taskbar and Alt+Tab (the exe's own icon cannot be edited on this PC)
    backgroundColor: colours.bg,
    // Windows draws minimise, maximise and close over our own strip, so snap layouts keep working.
    titleBarStyle: 'hidden',
    titleBarOverlay: {
      color: colours.surface,
      symbolColor: colours.text,
      height: tokens.layout['tabstrip-height'],
    },
    webPreferences: {
      preload: join(here, '../preload/index.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webSecurity: true,
    },
  });

  // Links never open inside the app; web links go to the default browser.
  win.webContents.setWindowOpenHandler(({ url }) => {
    const web = webUrl(url);
    if (web) void shell.openExternal(web.toString());
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (event, url) => {
    if (!sameDocument(url)) event.preventDefault();
  });

  // Before the window closes, the editor gets a chance to save what is still unsaved.
  win.on('close', (event) => {
    if (flushed.has(win) || win.webContents.isDestroyed() || win.webContents.isCrashed()) return;
    event.preventDefault();
    win.webContents.send(`${IPC_EVENT}:app.flush`, {});
    setTimeout(() => finishClose(win), FLUSH_TIMEOUT_MS);
  });
  const contentsId = win.webContents.id;
  const info: WinInfo = { win, windowId: opts.windowId, startPageId: opts.startPageId, restored: opts.restored, sidebar: opts.sidebar, dimmed: false };
  wins.set(contentsId, info);
  storeWindow(info);

  // size and place are stored a moment after the window stops moving
  let layoutTimer: NodeJS.Timeout | null = null;
  const later = (): void => {
    if (layoutTimer) clearTimeout(layoutTimer);
    layoutTimer = setTimeout(() => storeWindow(info), 400);
  };
  win.on('resize', later);
  win.on('move', later);
  win.on('maximize', later);
  win.on('unmaximize', later);
  // a reload lets go of the pages this window was writing
  win.webContents.on('did-start-loading', () => {
    letGo(contentsId);
  });
  win.webContents.on('did-finish-load', () => {
    const z = ctxRef ? getSetting<number>(ctxRef, 'window.zoom', 1) : 1;
    if (typeof z === 'number' && z >= 0.5 && z <= 2) win.webContents.setZoomFactor(z);
  });

  win.on('close', () => {
    if (layoutTimer) clearTimeout(layoutTimer);
    storeWindow(info);
  });
  win.on('closed', () => {
    wins.delete(contentsId);
    letGo(contentsId);
    // A window closed while others stay open leaves the session; the last one closed is what the
    // next start reopens.
    const others = [...wins.values()].filter((w) => !w.win.isDestroyed());
    if (others.length > 0 && ctxRef) {
      try {
        removeWindow(ctxRef, info.windowId);
      } catch (err) {
        console.error('[notesapp] removing the window failed', err);
      }
    }
  });

  if (opts.bounds?.maximized) win.maximize();
  win.once('ready-to-show', () => win.show());
  void win.loadURL(rendererUrl());
  return info;
}

function finishClose(win: BrowserWindow): void {
  if (win.isDestroyed() || flushed.has(win)) return;
  flushed.add(win);
  win.close();
}

/** Folds the write-ahead log back into notes.db and closes the file. */
function closeDatabase(): void {
  gdrive?.shutdown(); // stops an upload in flight; the next start tries again
  if (!db) return;
  try {
    db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    db.close();
  } catch (err) {
    console.error('[notesapp] closing the database failed', err);
  }
  db = null;
}
