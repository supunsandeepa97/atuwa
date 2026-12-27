// The contract between the window and the main process. Types only, no runtime code,
// so the window, the preload script and the main process can all import it.
import type { Commands } from '../data/commands.ts';
import type { DataErrorCode } from '../data/errors.ts';
import type { FileRow } from '../data/types.ts';
import type { ImportReport } from '../main/exchange/runImport.ts';

/** The address scheme the main process serves stored pictures on: notesfile://file/<fileId>. */
export const FILE_SCHEME = 'notesfile';

/** Commands that need Electron itself, added by the main process next to the data commands. */
export interface ShellCommands {
  /** A safe local address for a stored file (pictures, sound and video only are served). */
  'file.url': (input: { fileId: string }) => string;
  /** Opens the system's picture chooser and stores the picked file; null when cancelled. Async. */
  'file.pickImage': () => FileRow | null;
  /**
   * Stores bytes the window holds (a pasted or dropped file). The main process decides the type
   * from the name's ending (pictures also by their bytes); the window's own type is ignored.
   */
  'file.import': (input: { bytes: Uint8Array; name: string }) => FileRow;
  /** Opens the system's file chooser for one kind of file and stores the pick; null when cancelled. Async. */
  'file.pick': (input: { kind: 'image' | 'video' | 'audio' | 'pdf' | 'file' }) => FileRow | null;
  /** Save-as dialog for a stored file; true when written, false when cancelled. Async. */
  'file.saveAs': (input: { fileId: string }) => boolean;
  /** Opens a stored file (by id only, never a path) with the system's default app. Async. */
  'file.open': (input: { fileId: string }) => null;
  /** Name, type and size of a stored file. */
  'file.info': (input: { fileId: string }) => FileRow;
  /** Opens an http or https address in the default browser. */
  'app.openExternal': (input: { url: string }) => null;
  /**
   * Reads a web page's title, description and picture in the main process (short timeout, size cap,
   * http and https only). The picture is stored as a file, so the window never loads the web.
   * Async; `offline` when the page could not be read.
   */
  'bookmark.preview': (input: { url: string }) => BookmarkPreview;
  /** Puts text on the system clipboard (the window's own clipboard access is not granted). */
  'clipboard.writeText': (input: { text: string }) => null;
  'app.info': () => { version: string; dataDir: string; databaseBytes: number; packaged: boolean; sqlite: string; electron: string };
  /** Who this window is: its session id, the page it was opened on, its stored sidebar layout. Async. */
  'window.whoami': () => WindowIdentity;
  /** Opens a new app window, optionally on a page. Async. */
  'window.open': (input: { pageId: string | null }) => { windowId: string };
  /** Stores this window's sidebar layout; the main process adds the window's size and place. Async. */
  'window.saveLayout': (input: { sidebarWidth: number; sidebarCollapsed: boolean }) => null;
  /**
   * A dialog over the scrim opened (on) or the last one closed (off): dims the caption strip that
   * Windows draws over the window, which the page's own scrim cannot reach. Answers the strip's fill. Async.
   */
  'window.dim': (input: { on: boolean }) => { color: string };
  /** Window zoom: +1 in, -1 out, 0 back to 100 %. Answers the new zoom factor. Async. */
  'window.zoom': (input: { step: 1 | -1 | 0 }) => { factor: number };
  /**
   * Asks to be the one window that writes this page. False when another window already writes it:
   * the page is then shown read-only here. Async.
   */
  'page.claim': (input: { pageId: string }) => { writer: boolean };
  /** This window no longer shows the page: another window showing it may write it now. Async. */
  'page.release': (input: { pageId: string }) => null;
  /** Restores a backup by its name (from backup.list): fresh backup first, then swap, then every window reloads. Async. */
  'backup.restore': (input: { name: string }) => null;

  /**
   * Asks for a folder and writes pages into it: one page (with what is inside it, if asked), or all
   * of them (`pageId` null). Null when the dialog was cancelled. Async.
   */
  'export.run': (input: { pageId: string | null; withSubPages: boolean; format: 'markdown' | 'html' | 'pdf' }) => ExportDone | null;
  /** Shows the last export in the system's file window. Async. */
  'export.reveal': () => null;
  /** Asks for a folder or file and makes pages of it; null when the dialog was cancelled. Async. */
  'import.run': (input: { from: 'folder' | 'file'; names: { title: string; tags: string; view: string } }) => ImportReport | null;
  /** Stops the running import or export at the next file. Async. */
  'exchange.stop': () => null;
  /** The version of a newer release, or null when there is none or the check is switched off. Async. */
  'update.status': () => { version: string | null };
  /** Opens Atuwa's download page in the browser. Async. */
  'update.open': () => null;

  // Google Drive backup. Off until the user connects. All
  // network calls are made by the main process; the window only sees these answers. All async.
  'gdrive.status': () => GDriveStatus;
  /** Stores the OAuth client ID (plain) and client secret (sealed). An empty secret keeps the stored one. */
  'gdrive.configure': (input: { clientId: string; clientSecret: string }) => GDriveStatus;
  /** Signs in through the system browser; answers when done, cancelled or timed out. */
  'gdrive.connect': () => GDriveStatus;
  'gdrive.cancelConnect': () => null;
  /** The first passphrase for this Drive (encryption is always on). */
  'gdrive.setPassphrase': (input: { passphrase: string }) => GDriveStatus;
  /** Opens the backups already in this Drive with their passphrase (a new PC, a reconnect). */
  'gdrive.unlock': (input: { passphrase: string }) => GDriveStatus;
  /** Forgets the sign-in and the key on this PC; the copies in Drive stay. */
  'gdrive.disconnect': () => GDriveStatus;
  /** A fresh local backup, uploaded at once. */
  'gdrive.backupNow': () => { name: string; pruned: number; skippedFiles: number };
  /** The database copies in Drive, newest first. */
  'gdrive.list': () => GDriveCopy[];
  /** Restores a copy by its Drive id (from gdrive.list); every window reloads, like backup.restore. */
  'gdrive.restore': (input: { fileId: string }) => { missingFiles: number };

  // Backup to a folder the person picks: the same copies, encryption and answers, without a network.
  'folder.status': () => GDriveStatus;
  /** Asks for a folder with the system dialog and uses it; null when the dialog was cancelled. */
  'folder.choose': () => GDriveStatus | null;
  'folder.setPassphrase': (input: { passphrase: string }) => GDriveStatus;
  'folder.unlock': (input: { passphrase: string }) => GDriveStatus;
  /** Stops using the folder; the copies in it stay. */
  'folder.disconnect': () => GDriveStatus;
  'folder.backupNow': () => { name: string; pruned: number; skippedFiles: number };
  'folder.list': () => GDriveCopy[];
  'folder.restore': (input: { fileId: string }) => { missingFiles: number };
}

export interface ExportDone {
  /** The name of the file or folder that was written. */
  name: string;
  pages: number;
  files: number;
  /** Stored files that are not on this disk any more. */
  missing: string[];
}

export type GDriveKeyState = 'none' | 'needs-set' | 'needs-unlock' | 'ready';

export interface GDriveStatus {
  /** Windows can seal the sign-in (safeStorage); without it Drive backup cannot be switched on. */
  available: boolean;
  /** The app talks to the local test server, not Google (dev and tests only). */
  testServer: boolean;
  clientId: string;
  hasClientSecret: boolean;
  connected: boolean;
  /** The backup folder in use (folder.status only). */
  folder: string | null;
  email: string | null;
  keyState: GDriveKeyState;
  /** Automatic upload is on: connected, passphrase set, Google still accepts the sign-in. */
  on: boolean;
  needsReconnect: boolean;
  busy: 'connecting' | 'uploading' | 'restoring' | 'checking' | null;
  lastUploadAt: string | null;
  lastError: string | null;
  lastErrorAt: string | null;
}

export interface GDriveCopy {
  id: string;
  name: string;
  createdAt: string;
  sizeBytes: number;
}

export interface WindowIdentity {
  windowId: string;
  /** The page to show when this window was opened with "Open in new window", else null. */
  startPageId: string | null;
  /** True when this window was restored from the stored session (its tabs are in session.get). */
  restored: boolean;
  sidebar: { width: number; collapsed: boolean } | null;
}

export type BookmarkPreview =
  | { offline: false; url: string; title: string; description: string; imageFileId: string | null }
  | { offline: true; url: string };

export type AllCommands = Omit<Commands, keyof ShellCommands> & ShellCommands;
export type CommandName = keyof AllCommands;
export type CommandInput<K extends CommandName> = Parameters<AllCommands[K]> extends [infer I] ? I : undefined;
export type CommandOutput<K extends CommandName> = ReturnType<AllCommands[K]>;

/** A thrown error loses its code across IPC, so every answer travels in this envelope. */
export type ErrorCode = DataErrorCode | 'internal';
export type Reply<T> =
  | { ok: true; value: T }
  | { ok: false; code: ErrorCode; message: string; detail: Record<string, unknown> };

/** Events the main process sends to every window. */
export interface AppEvents {
  /** A page's blocks changed outside this window's editor. */
  'page.changed': { pageId: string; revision: number; blockIds: string[] };
  /** Pages were created, renamed, moved, trashed, restored or deleted. */
  'tree.changed': { pageIds: string[] };
  'trash.changed': Record<string, never>;
  /** A link to a page of this app (notesapp://page/<id>) was opened in this window. */
  'app.openPage': { pageId: string };
  /** Settings was chosen in the Mac menu bar. */
  'app.openSettings': Record<string, never>;
  /** The window is about to close: save now, then call bridge.flushed(round, whether all is saved). */
  'app.flush': { round: number };
  /** A setting was changed in another window (theme, text size). */
  'settings.changed': { key: string; value: unknown };
  /** Rows, values, properties or views of these databases changed: open views reload. */
  'database.changed': { databaseIds: string[] };
  /** A Google Drive or backup folder job started or ended, or its state changed: an open Settings asks gdrive.status. */
  'gdrive.changed': Record<string, never>;
  /** How far the running import or export is (only the window that started it is told). */
  'exchange.progress': { done: number; total: number };
  /** The check for a newer version has an answer. */
  'update.changed': Record<string, never>;
}
export type AppEventName = keyof AppEvents;

/** What the preload script puts on `window.notes`. */
export interface NotesBridge {
  invoke<K extends CommandName>(name: K, input: CommandInput<K>): Promise<Reply<CommandOutput<K>>>;
  /** Returns a function that stops listening. */
  on<E extends AppEventName>(event: E, handler: (payload: AppEvents[E]) => void): () => void;
  /** Answer to 'app.flush'. */
  flushed(round: number, saved: boolean): void;
}

export const IPC_COMMAND = 'notes:cmd';
export const IPC_EVENT = 'notes:event';
export const IPC_FLUSHED = 'notes:flushed';
export const EVENT_NAMES: readonly AppEventName[] = ['page.changed', 'tree.changed', 'trash.changed', 'app.openPage', 'app.openSettings', 'app.flush', 'settings.changed', 'database.changed', 'gdrive.changed', 'exchange.progress', 'update.changed'];
