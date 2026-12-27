// One open page: its title, the block editor, and the autosave that keeps both on disk.
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent, MouseEvent as ReactMouseEvent } from 'react';
import { BlockNoteView } from '@blocknote/mantine';
import { filterSuggestionItems, insertOrUpdateBlockForSlashMenu } from '@blocknote/core/extensions';
import { getDefaultReactSlashMenuItems, SideMenu, SideMenuController, useCreateBlockNote } from '@blocknote/react';
import type { DefaultReactSuggestionItem, SideMenuProps } from '@blocknote/react';
import { getMultiColumnSlashMenuItems, multiColumnDropCursor } from '@blocknote/xl-multi-column';
import { AlertTriangle, CalendarDays, Database, CheckSquare, File as FileIcon, FilePlus, FileText, Film, Globe, Image as ImageIcon, ImagePlus, Link2, Music, Info, ListTree, Lock, MessageSquareText, MoreHorizontal, RotateCcw, Sigma, SmilePlus, Star, Table, Trash2, X } from 'lucide-react';
import type { Block, Page } from '../../../data/types.ts';
import { toEditorBlocks } from '../editor/adapter.ts';
import type { EditorBlock } from '../editor/adapter.ts';
import { Autosave } from '../editor/autosave.ts';
import { startEarlyKeys, takeEarlyKeys } from '../lib/earlyKeys.ts';
import type { RemoteOp, SaveStatus } from '../editor/autosave.ts';
import { formatDate, headingsOf, schema } from '../editor/schema.tsx';
import type { Heading, NotesEditor, NotesPartialBlock } from '../editor/schema.tsx';
import { makeBlockMenu } from '../editor/BlockMenu.tsx';
import { markFreshPicker, uploadFile } from '../editor/media.tsx';
import { SuggestList, useSuggest } from '../editor/suggest.tsx';
import { call, isCommandError, onEvent } from '../lib/bridge.ts';
import { t } from '../strings/index.ts';
import { blockNoteDictionary } from '../strings/editor.ts';
import { attempt, clearJump, forgetCreatedPage, getAppState, onBeforeLeavePage, openCreatedPage, openMoveTo, openPage, peekCreatedPage, setExchange, rememberTitle, mayLeavePage, saveOpenPage, setPageNotice, UNTITLED, useAppState, usePageLabel } from '../state/app.ts';
import { copyPageLink, deleteForever, duplicatePage, pageLink, pageOfLink, restoreFromTrash, toggleFavourite, trashPage } from '../lib/pageActions.ts';
import { paint } from '../lib/textFind.ts';
import { isMac, mainKey } from '../lib/platform.ts';
import { isBareAddress, listAsMarkdown, pasteKind, splitLines } from '../lib/plainPaste.ts';
import { Backlinks } from './Backlinks.tsx';
import { ConfirmDialog } from './ConfirmDialog.tsx';
import { FindBar } from './FindBar.tsx';
import { EmojiPicker } from './EmojiPicker.tsx';
import { Menu } from './Menu.tsx';
import type { MenuItem } from './Menu.tsx';
import { dialogOpen } from './Dialog.tsx';
import { PageHistory } from './PageHistory.tsx';
import { PageTopBar } from './PageTopBar.tsx';
import { DatabasePage } from './database/DatabasePage.tsx';
import { RowProperties } from './database/RowProperties.tsx';

/**
 * Third hunt: where the caret was on each page in this session (a document position), so a page
 * opened again (another tab, back arrow, breadcrumb, Home and back) takes typing where it was.
 */
const caretMemory = new Map<string, number>();

const SCAN_MS = 150;
/** What may be a link in a page: the editor's own rule, plus links to pages of this app. */
const LINK = /^(?:(?:http|https|ftp|ftps|mailto|tel|callto|sms|cid|xmpp):|notesapp:\/\/page\/|[^a-z]|[a-z0-9+.-]+(?:[^a-z+.\-:]|$))/i;
const isValidLink = (url: string): boolean => url === '' || LINK.test(url.replace(/[\u0000- \u00a0\u1680\u180e\u2000-\u2029\u205f\u3000]/g, ''));
const TITLE_SAVE_MS = 400;
/** Typing in the title without a pause is still saved this often (same promise as the body). */
const TITLE_MAX_WAIT_MS = 1500;

interface Loaded {
  page: Page;
  blocks: Block[];
  revision: number;
}

type LoadState = { kind: 'loading' } | { kind: 'missing' } | { kind: 'error'; message: string } | { kind: 'ready'; loaded: Loaded };

export function PageView({ pageId }: { pageId: string }) {
  // Read once, on the first render (React may render twice; neither render changes anything).
  const createdRef = useRef<Page | undefined>(peekCreatedPage(pageId));
  const [state, setState] = useState<LoadState>(() => {
    const page = createdRef.current;
    return page ? { kind: 'ready', loaded: { page, blocks: [], revision: page.revision } } : { kind: 'loading' };
  });

  // Keys typed before the editor is up wait here; PageBody types them in. A page that never gets an
  // editor (a database, a missing page) drops them.
  useLayoutEffect(() => (createdRef.current === undefined ? startEarlyKeys(() => mouseRow) : undefined), []);
  const noEditor = state.kind === 'missing' || state.kind === 'error' || (state.kind === 'ready' && state.loaded.page.kind === 'database');
  useLayoutEffect(() => {
    if (noEditor) takeEarlyKeys();
  }, [noEditor]);

  const [generation, setGeneration] = useState(0);
  /** True when another window writes this page: it is shown read-only here and follows that window. */
  const [foreign, setForeign] = useState(false);
  const claim = (): Promise<boolean> =>
    call('page.claim', { pageId })
      .then((r) => !r.writer)
      .catch(() => false);
  /** Loads the page again and draws it from scratch (after lock or unlock: the editor's mode changes). */
  const reloading = useRef<Promise<void> | null>(null);
  const reload = (): Promise<void> => {
    reloading.current ??= drawAgain().finally(() => {
      reloading.current = null;
    });
    return reloading.current;
  };
  const drawAgain = async (): Promise<void> => {
    // drawing the page again would drop text that could not be saved: it stays, with its message
    if (!(await saveOpenPage())) return;
    try {
      const [isForeign, loaded] = await Promise.all([claim(), call('page.get', { pageId })]);
      setForeign(isForeign);
      setState({ kind: 'ready', loaded });
      setGeneration((g) => g + 1);
    } catch (err) {
      setState({ kind: 'error', message: err instanceof Error ? err.message : String(err) });
    }
  };

  useEffect(() => {
    let alive = true;
    const shownAlready = createdRef.current !== undefined;
    forgetCreatedPage(pageId);
    // For a page drawn from its create answer this only marks it as opened; the editor is already up.
    // The writer role is asked for before the editor is made, so a second window never autosaves.
    Promise.all([claim(), call('page.get', { pageId })])
      .then(([isForeign, loaded]) => {
        if (!alive) return;
        if (!shownAlready) {
          setForeign(isForeign);
          setState({ kind: 'ready', loaded });
        } else if (isForeign) {
          setForeign(true);
          setState({ kind: 'ready', loaded });
          setGeneration((g) => g + 1);
        }
      })
      .catch((err: unknown) => {
        if (!alive || shownAlready) return;
        if (isCommandError(err, 'not_found')) setState({ kind: 'missing' });
        else setState({ kind: 'error', message: err instanceof Error ? err.message : String(err) });
      });
    return () => {
      alive = false;
      // another window that shows this page may write it from now on
      void call('page.release', { pageId }).catch(() => undefined);
    };
  }, [pageId]);

  if (state.kind === 'loading') {
    return <div className="mx-auto w-full max-w-(--tk-content-width) px-(--tk-content-padding-x-min) pt-24" aria-busy="true" />;
  }
  if (state.kind === 'missing' || state.kind === 'error') {
    return (
      <div className="mx-auto flex w-full max-w-(--tk-content-width) flex-col items-start gap-3 px-(--tk-content-padding-x-min) pt-24" role="alert">
        <p className="text-lg text-fg">{state.kind === 'missing' ? t.editor.frame.missing : t.editor.frame.openFailed}</p>
        {state.kind === 'error' ? <p className="text-sm text-muted">{state.message}</p> : null}
        <button type="button" className="h-(--tk-control-md) rounded-md border border-border-input px-3 text-sm text-fg hover:bg-surface-hover" onClick={() => void openPage(null)}>
          {t.editor.frame.closePage}
        </button>
      </div>
    );
  }
  if (state.loaded.page.kind === 'database') return <DatabasePage key={generation} initial={state.loaded.page} />;
  return <PageBody key={generation} loaded={state.loaded} reload={reload} foreign={foreign} />;
}

/** Read-only copy of a page another window writes: it is drawn again whenever that window saves. */
function useFollowWriter(pageId: string, foreign: boolean, reload: () => Promise<void>): void {
  const reloadRef = useRef(reload);
  reloadRef.current = reload;
  useEffect(() => {
    if (!foreign) return undefined;
    let timer: number | null = null;
    const off = onEvent('page.changed', (event) => {
      if (event.pageId !== pageId) return;
      if (timer !== null) window.clearTimeout(timer);
      timer = window.setTimeout(() => void reloadRef.current(), 150);
    });
    const offTree = onEvent('tree.changed', ({ pageIds }) => {
      if (pageIds.includes(pageId)) void reloadRef.current();
    });
    return () => {
      off();
      offTree();
      if (timer !== null) window.clearTimeout(timer);
    };
  }, [pageId, foreign]);
}

type PageFields = { iconEmoji?: string | null; coverFileId?: string | null; font?: Page['font']; smallText?: boolean; fullWidth?: boolean };
/** One empty line and nothing else: the new-page starter row is still offered. */
function isEmptyDoc(doc: EditorBlock[]): boolean {
  if (doc.length === 0) return true;
  const first = doc[0];
  if (doc.length !== 1 || first === undefined || first.type !== 'paragraph') return false;
  const noText = !Array.isArray(first.content) || first.content.length === 0;
  const noKids = !Array.isArray(first.children) || first.children.length === 0;
  return noText && noKids;
}

function isoDay(offset: number): string {
  const d = new Date();
  d.setDate(d.getDate() + offset);
  const pad = (n: number): string => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** Dates offered after "@": today, tomorrow, yesterday, or a date typed as YYYY-MM-DD. */
function dateItems(query: string): { label: string; date: string }[] {
  const q = query.trim().toLowerCase();
  const d = t.editor.date;
  const fixed = [
    { label: d.today, date: isoDay(0) },
    { label: d.tomorrow, date: isoDay(1) },
    { label: d.yesterday, date: isoDay(-1) },
  ];
  if (/^\d{4}-\d{2}-\d{2}$/.test(q) && !Number.isNaN(Date.parse(q))) return [{ label: q, date: q }];
  if (q === '') return fixed.slice(0, 2);
  return fixed.filter((f) => f.label.toLowerCase().startsWith(q));
}

/**
 * The sidebar row last pressed by mouse. Kept outside the component, because the click that
 * sets it also opens another page, which builds the page view anew.
 */
let mouseRow: Element | null = null;
/**
 * The button last pressed by mouse: Space after it goes to the page (see the key guard). Kept here,
 * not in the page view, because the click may come before the page is opened (Trash, then Restore).
 */
let pointerButton: Element | null = null;
window.addEventListener(
  'pointerdown',
  (e) => {
    // a click inside a panel says nothing about the button that opened it and gets focus back
    if (e.target instanceof Element && e.target.closest('[role="dialog"], [role="alertdialog"], [role="menu"]')) return;
    pointerButton = e.target instanceof Element ? e.target.closest('button') : null;
  },
  true,
);
window.addEventListener(
  'keydown',
  (e) => {
    if (e.key.length !== 1 && e.key !== 'Escape') pointerButton = null; // Escape only closes what the click opened
  },
  true,
);
// Listened for all the time, not only while a page is shown: a row clicked in an empty tab
// (no page open yet) must count too.
if (typeof window !== 'undefined') {
  window.addEventListener(
    'pointerdown',
    (e) => {
      mouseRow = e.target instanceof Element ? e.target.closest('[role="treeitem"]') : null;
    },
    true,
  );
}

/**
 * The grip and "+" beside a block go away at once, without a fade. While it fades, BlockNote shows a
 * dead copy of them: a click in that quarter of a second (just after a scroll) did nothing.
 */
const GRIP_AT_ONCE = { useTransitionStylesProps: { duration: 0 }, useTransitionStatusProps: { duration: 0 } };

function saveLabel(status: SaveStatus): string {
  switch (status) {
    case 'saved':
      return t.editor.frame.saved;
    case 'saving':
      return t.editor.frame.saving;
    case 'unsaved':
      return t.editor.frame.unsaved;
    case 'failed':
      return t.editor.frame.failed;
  }
}

/** Runs outside changes on the editor, outside the user's undo history. */
function applyRemoteOps(editor: NotesEditor, ops: RemoteOp[]): void {
  editor.transact((tr) => {
    tr.setMeta('addToHistory', false);
    for (const op of ops) {
      if (op.kind === 'remove') {
        if (editor.getBlock(op.id)) editor.removeBlocks([op.id]);
      } else if (op.kind === 'update') {
        if (!editor.getBlock(op.block.id)) continue;
        const { type, props, content } = op.block;
        editor.updateBlock(op.block.id, { type, props, content } as NotesPartialBlock);
      } else {
        const block = op.block as NotesPartialBlock;
        if (op.afterId !== null && editor.getBlock(op.afterId)) editor.insertBlocks([block], op.afterId, 'after');
        else if (op.parentId !== null && editor.getBlock(op.parentId)) editor.insertBlocks([block], op.parentId, 'first-child');
        else {
          const first = editor.document[0];
          if (first) editor.insertBlocks([block], first.id, 'before');
        }
      }
    }
  });
}

function PageBody({ loaded, reload, foreign }: { loaded: Loaded; reload: () => Promise<void>; foreign: boolean }) {
  const [page, setPage] = useState<Page>(loaded.page);
  const readOnly = loaded.page.trashedAt !== null || loaded.page.isLocked || foreign;
  useFollowWriter(loaded.page.id, foreign, reload);
  const initial = useMemo(() => toEditorBlocks(loaded.blocks), [loaded]);
  const editor = useCreateBlockNote({
    schema,
    initialContent: initial.blocks.length > 0 ? (initial.blocks as NotesPartialBlock[]) : undefined,
    dictionary: blockNoteDictionary() as never,
    dropCursor: multiColumnDropCursor,
    // of the rules that change text while it is pasted, only the one that makes links stays: the
    // others read "2 * 3 * 4" as italics and drop the stars
    _tiptapOptions: { enablePasteRules: ['link'] },
    tables: { headers: true, splitCells: true, cellBackgroundColor: true, cellTextColor: true },
    // pasted and dropped files: stored by the main process, the block keeps the file's id
    uploadFile,
    // links to pages of this app (notesapp://page/<id>) are links too; the main process opens them here
    links: { isValidLink },
    // plain text: one block per line and every character kept (see lib/plainPaste.ts)
    pasteHandler: ({ event, editor: ed, defaultPasteHandler }) => {
      const data = event.clipboardData;
      const types = data ? [...data.types] : [];
      if (data && types.includes('text/plain') && !types.includes('text/html') && !types.includes('Files') && !types.includes('blocknote/html') && !types.includes('vscode-editor-data')) {
        const text = data.getData('text/plain');
        const at = ed.getTextCursorPosition().block.type;
        const linked = at === 'codeBlock' ? null : pageOfLink(text);
        if (linked !== null) {
          // "Copy link" of a page: over selected words it makes them a link, else it names the page
          event.preventDefault();
          if (ed.getSelectedText() !== '') ed.createLink(pageLink(linked));
          else ed.insertInlineContent([{ type: 'pageMention', props: { pageId: linked } }, ' '], { updateSelection: true });
          return true;
        }
        if (at !== 'codeBlock' && !isBareAddress(text)) {
          event.preventDefault();
          const kind = pasteKind(text);
          // a table cell holds lines, not blocks
          if (at === 'table') ed.insertInlineContent(text.replace(/\r\n?/g, '\n').trimEnd(), { updateSelection: true });
          else if (kind === 'markdown') ed.pasteMarkdown(splitLines(text));
          else if (kind === 'list') ed.pasteMarkdown(listAsMarkdown(text));
          else ed.pasteText(text);
          return true;
        }
      }
      // the formatting of a web page wins over how its plain text happens to look
      return defaultPasteHandler({ prioritizeMarkdownOverHTML: false });
    },
  });

  const [status, setStatus] = useState<SaveStatus>('saved');
  const [saveFailure, setSaveFailure] = useState<string | null>(null);
  const [titleFailure, setTitleFailure] = useState<string | null>(null);
  const failure = saveFailure ?? titleFailure;
  /** Something other than saving went wrong (a cover, a move, a duplicate). Stays until dismissed. */
  const [actionError, setActionError] = useState<string | null>(null);
  // a save refused because the page was locked elsewhere: stop taking typing, say why (second hunt)
  const [lockedOut, setLockedOut] = useState(false);
  const lastSaveCode = useRef<string | null>(null);
  const [copied, setCopied] = useState(false);
  /** When this page was last saved from here (the page menu shows it). */
  const editedAt = useRef(0);
  const [title, setTitle] = useState(page.title);
  const titleRef = useRef<HTMLTextAreaElement>(null);
  const titleTimer = useRef<number | null>(null);
  const titleMaxTimer = useRef<number | null>(null);
  const titleSaved = useRef(page.title);
  const titleNow = useRef(page.title);
  const titleChain = useRef<Promise<boolean>>(Promise.resolve(true));

  // ----- title: saved a moment after typing stops, and before the page is left -----
  const flushTitle = (): Promise<boolean> => {
    if (titleTimer.current !== null) window.clearTimeout(titleTimer.current);
    if (titleMaxTimer.current !== null) window.clearTimeout(titleMaxTimer.current);
    titleTimer.current = null;
    titleMaxTimer.current = null;
    titleChain.current = titleChain.current.then(async () => {
      const wanted = titleNow.current;
      if (wanted === titleSaved.current) return true;
      try {
        await call('page.update', { pageId: page.id, title: wanted });
        titleSaved.current = wanted;
        editedAt.current = Date.now();
        setTitleFailure(null);
        return true;
      } catch (err) {
        setTitleFailure(err instanceof Error ? err.message : String(err));
        return false;
      }
    });
    return titleChain.current;
  };
  const flushTitleRef = useRef(flushTitle);
  flushTitleRef.current = flushTitle;

  const onTitleChange = (value: string): void => {
    const clean = value.replace(/[\r\n]+/g, ' ');
    setTitle(clean);
    titleNow.current = clean;
    rememberTitle(page.id, clean);
    if (titleTimer.current !== null) window.clearTimeout(titleTimer.current);
    titleTimer.current = window.setTimeout(() => void flushTitleRef.current(), TITLE_SAVE_MS);
    if (titleMaxTimer.current === null) titleMaxTimer.current = window.setTimeout(() => void flushTitleRef.current(), TITLE_MAX_WAIT_MS);
  };

  /** True for a block the caret can type into (a sub-page, picture or divider cannot hold text). */
  const holdsText = (b: { type?: string; content?: unknown } | undefined): boolean => b !== undefined && (Array.isArray(b.content) || b.type === 'table');

  const focusBody = (): void => {
    const first = editor.document[0];
    if (first && !holdsText(first)) {
      // Enter in the title over a page that starts with a sub-page block (or a picture): give the
      // typing a line of its own at the top instead of letting it fall on a block without text.
      const [made] = editor.insertBlocks([{ type: 'paragraph' } as NotesPartialBlock], first.id, 'before');
      if (made) editor.setTextCursorPosition(made.id, 'start');
    } else if (first) editor.setTextCursorPosition(first.id, 'start');
    editor.focus();
  };

  /** A click in the empty space under the last block: write at the end, on a new line if needed. */
  const focusEnd = (): void => {
    const doc = editor.document;
    const last = doc[doc.length - 1];
    if (!last) return;
    const lastIsEmptyLine = last.type === 'paragraph' && Array.isArray(last.content) && last.content.length === 0;
    if (lastIsEmptyLine) editor.setTextCursorPosition(last.id, 'end');
    else {
      const [made] = editor.insertBlocks([{ type: 'paragraph' } as NotesPartialBlock], last.id, 'after');
      if (made) editor.setTextCursorPosition(made.id, 'start');
    }
    editor.focus();
  };
  const onContentMouseDown = (e: ReactMouseEvent<HTMLDivElement>): void => {
    if (readOnly || e.button !== 0 || e.target !== e.currentTarget) return;
    const editorEl = e.currentTarget.querySelector('.bn-editor');
    if (!editorEl || e.clientY <= editorEl.getBoundingClientRect().bottom) return;
    e.preventDefault();
    focusEnd();
  };

  const onTitleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>): void => {
    if ((e.key === 'Enter' || e.key === 'ArrowDown') && !readOnly) {
      e.preventDefault();
      focusBody();
    }
  };

  // a brand-new page starts with the caret in its title
  useEffect(() => {
    if (page.title === '' && loaded.blocks.length === 0 && !readOnly) titleRef.current?.focus();
  }, [page.id, page.title, loaded.blocks.length, readOnly]);

  // Second bug hunt: Escape in the editor (BlockNote blurs it) or a closed menu or dialog can leave
  // nothing focused while the caret is still drawn; the next keys then went nowhere. A key that
  // types (or Enter, Backspace, Delete) pressed while nothing has focus goes back to the editor,
  // at the caret it had, before the key is handled. The same when the editor has focus but no caret
  // (a dialog that gives focus back to the editor after a to-do box was ticked by mouse).
  const caretPending = useRef<(() => void) | null>(null);
  // The block a search result pointed at, from the moment the page opens until the caret has been
  // put there. Keys typed in between (before the search window has fully closed) used to land at
  // the end of the page, or half there and half in the found block.
  const jumpTarget = useRef<string | null>(null);
  const caretAtJumpTarget = (): boolean => {
    const blockId = jumpTarget.current;
    if (blockId === null) return false;
    try {
      const b = editor.getBlock(blockId);
      if (b && Array.isArray(b.content)) {
        editor.setTextCursorPosition(blockId, 'end');
        return true;
      }
    } catch {
      // the editor is not drawn yet or was taken down
    }
    return false;
  };
  useEffect(() => {
    if (readOnly) return undefined;
    const onKey = (e: globalThis.KeyboardEvent): void => {
      const active = document.activeElement;
      const nothing = active === null || active === document.body || active === document.documentElement;
      const sel = window.getSelection();
      const view = editor.domElement;
      const noCaret = view !== undefined && active === view && (sel === null || sel.rangeCount === 0 || !view.contains(sel.anchorNode));
      // Third hunt: after a click on the back arrow, a breadcrumb or the star, or the icon picker
      // closed with Escape, focus stays on that button and letters typed next were lost. A letter
      // (not Space or Enter, which press the button) goes to the page instead.
      // Fourth hunt: the same for a button outside the page view that keeps focus after it is used
      // (the sidebar's Trash button once the trash panel is closed, the tab strip's "+"): a letter
      // does nothing on a button, so it goes to the open page. Tree rows and text boxes keep theirs.
      // Space after a button clicked by mouse (" more" after a click on the star) pressed it again
      // and sent the words into whatever it opened; it now goes to the page too. A button reached by
      // the keyboard (Tab, arrows) still takes Space, as it should.
      const clickedButton = active !== null && active === pointerButton;
      // A sidebar row clicked by mouse keeps focus, so the words typed next went nowhere, and
      // Delete would have moved the page just opened to the trash. After a mouse click the typing
      // keys belong to the page. Once an arrow or another non-typing key is used, the keyboard
      // belongs to the sidebar again (arrows, Enter, F2 and Delete work there as before).
      const typingKey = e.key.length === 1 || e.key === 'Enter' || e.key === 'Backspace' || e.key === 'Delete';
      const onClickedRow = active !== null && active === mouseRow && typingKey && !e.ctrlKey && !e.altKey && !e.metaKey;
      // A row focused another way (after a rename, its menu, a drag) has no use for letters either:
      // they go to the page. Space, Enter, Delete and the arrows still act on the row.
      const letterOnRow = active instanceof Element && active.matches('[role="treeitem"]') && e.key.length === 1 && e.key !== ' ';
      if (!typingKey) mouseRow = null;
      const onTopBarButton = active instanceof HTMLButtonElement && e.key.length === 1 && (e.key !== ' ' || clickedButton);
      // Phase 2: keys typed inside a database (its cells, menus and toolbar) belong to the database.
      // One exception: on a row's own page a ticked checkbox keeps focus and has no use for letters
      // (only Space and Enter), so they were lost. They go to the page, as on a button.
      const onRowCheckbox =
        active instanceof Element && active.matches('[data-testid="row-cell"][data-type="checkbox"]') && e.key.length === 1 && e.key !== ' ';
      if (!onRowCheckbox && active instanceof Element && active.closest('[data-db-root]')) return;
      if (!nothing && !noCaret && !onTopBarButton && !onClickedRow && !letterOnRow && !onRowCheckbox) return;
      if (e.ctrlKey || e.altKey || e.metaKey || e.isComposing) return;
      if (e.key.length !== 1 && e.key !== 'Enter' && e.key !== 'Backspace' && e.key !== 'Delete') return;
      if (document.querySelector('[role="dialog"], [role="alertdialog"], [role="menu"]')) return;
      caretPending.current?.();
      caretAtJumpTarget();
      editor.focus();
      if (onClickedRow) {
        e.stopPropagation(); // the row must not act on this key (Enter opens, Delete trashes)
        mouseRow = null;
        if (e.key.length !== 1) {
          e.preventDefault(); // Enter, Backspace, Delete: the page has the caret now; the key itself is dropped
          return;
        }
      }
      if ((onTopBarButton || onClickedRow) && e.key === ' ') {
        // the browser keeps a Space that began on a button for the button, so the editor would
        // never see it: put the space in by hand
        e.preventDefault();
        try {
          const view = editor._tiptapEditor.view;
          view.dispatch(view.state.tr.insertText(' '));
        } catch {
          // taken down
        }
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('keydown', onKey, true);
    };
  }, [editor, readOnly]);

  /** Puts the caret at a document position without focusing; false when it is not a place for text. */
  const placeCaret = (pos: number): boolean => {
    try {
      const doc = editor.prosemirrorState.doc;
      if (pos < 1 || pos >= doc.content.size || !doc.resolve(pos).parent.isTextblock) return false;
      editor._tiptapEditor.commands.setTextSelection(pos);
      return true;
    } catch {
      return false;
    }
  };
  /** The end of the page's last block that holds text (a fallback for a page with no caret yet). */
  const caretAtLastText = (): void => {
    const doc = editor.document;
    for (let i = doc.length - 1; i >= 0; i--) {
      const b = doc[i];
      if (b && Array.isArray(b.content)) {
        editor.setTextCursorPosition(b.id, 'end');
        return;
      }
    }
  };

  // Third hunt: a page opened again had its caret at the very top, so typing after the back arrow,
  // a breadcrumb, Home or a tab switch landed in front of the first line. The caret now comes back
  // where it was on this page in this session, or at the end of the last line of text.
  useEffect(() => {
    if (readOnly) return undefined;
    const isNew = page.title === '' && loaded.blocks.length === 0;
    const restore = (): void => {
      caretPending.current = null;
      if (!isNew && caretAtJumpTarget()) return;
      if (isNew || document.activeElement === editor.domElement) return;
      try {
        const pos = caretMemory.get(page.id);
        if (pos === undefined || !placeCaret(pos)) caretAtLastText();
      } catch {
        // the editor is not drawn yet or was taken down
      }
    };
    // also run by the key guard above when a key comes before the next frame
    caretPending.current = restore;
    const frame = window.requestAnimationFrame(restore);
    const off = editor.onSelectionChange(() => {
      try {
        caretMemory.set(page.id, editor.prosemirrorState.selection.from);
      } catch {
        // taken down
      }
    });
    return () => {
      window.cancelAnimationFrame(frame);
      off();
    };
  }, [editor, readOnly]);

  // Third hunt (second hunt H8): ticking a to-do box by mouse moved the caret to the start of that
  // line, so the next words landed in front of its text. The caret goes back where it was, or (when
  // the editor was not being typed in) to the end of the ticked line.
  useEffect(() => {
    if (readOnly) return undefined;
    let pending: { had: boolean; pos: number; blockId: string | null } | null = null;
    const isBox = (t: EventTarget | null): t is HTMLInputElement =>
      t instanceof HTMLInputElement && t.type === 'checkbox' && editor.domElement !== undefined && editor.domElement.contains(t);
    const onDown = (e: PointerEvent): void => {
      if (!isBox(e.target)) return;
      pending = {
        had: document.activeElement === editor.domElement,
        pos: editor.prosemirrorState.selection.from,
        blockId: e.target.closest('[data-id]')?.getAttribute('data-id') ?? null,
      };
    };
    const onChange = (e: Event): void => {
      if (!isBox(e.target) || pending === null) return;
      const was = pending;
      pending = null;
      window.setTimeout(() => {
        try {
          if (!(was.had && placeCaret(was.pos)) && was.blockId !== null && editor.getBlock(was.blockId)) editor.setTextCursorPosition(was.blockId, 'end');
          editor.focus();
        } catch {
          // taken down
        }
      }, 0);
    };
    document.addEventListener('pointerdown', onDown, true);
    document.addEventListener('change', onChange, true);
    return () => {
      document.removeEventListener('pointerdown', onDown, true);
      document.removeEventListener('change', onChange, true);
    };
  }, [editor, readOnly]);

  // ----- body: autosave -----
  const autosaveRef = useRef<Autosave | null>(null);
  useEffect(() => {
    if (readOnly) return undefined;
    let mounted = true;
    const autosave = new Autosave(page.id, loaded.revision, loaded.blocks, {
      getDoc: () => {
        try {
          return editor.document as unknown as EditorBlock[];
        } catch {
          return null; // the editor has been taken down
        }
      },
      save: async (request) => {
        try {
          const saved = await call('blocks.save', request);
          lastSaveCode.current = null;
          editedAt.current = Date.now();
          return { ok: true, revision: saved.revision };
        } catch (err) {
          if (isCommandError(err)) {
            lastSaveCode.current = err.code;
            return { ok: false, code: err.code, message: err.message };
          }
          throw err;
        }
      },
      fetchPage: async () => {
        const fresh = await call('page.get', { pageId: page.id });
        return { revision: fresh.revision, blocks: fresh.blocks };
      },
      applyRemote: (ops) => applyRemoteOps(editor, ops),
      onStatus: (next, message) => {
        if (!mounted) return;
        setStatus(next);
        setSaveFailure(next === 'failed' ? (message ?? t.editor.frame.saveFailedFallback) : null);
        if (next === 'failed' && lastSaveCode.current === 'locked') setLockedOut(true);
      },
      setTimer: (fn, ms) => window.setTimeout(fn, ms),
      clearTimer: (handle) => window.clearTimeout(handle as number),
    });
    autosaveRef.current = autosave;

    const offChange = editor.onChange((_editor, context) => {
      // A sub-page block exists once, where the pages module put it. A copy made in the editor
      // (copy and paste) becomes a line that mentions the page instead.
      const strays = context
        .getChanges()
        .filter((change) => change.type === 'insert' && (change.block.type === 'childPage' || change.block.type === 'childDatabase') && !autosave.knowsSubPage(change.block.id))
        .map((change) => change.block);
      if (strays.length > 0) {
        queueMicrotask(() => {
          for (const stray of strays) {
            if (!editor.getBlock(stray.id)) continue;
            const pageId = (stray.props as { pageId?: string; databaseId?: string }).pageId ?? (stray.props as { databaseId?: string }).databaseId ?? '';
            editor.replaceBlocks([stray.id], pageId === '' ? [] : [{ type: 'paragraph', content: [{ type: 'pageMention', props: { pageId } }] }]);
          }
        });
      }
      autosave.noteChange();
    });
    const offRemote = onEvent('page.changed', (event) => {
      if (event.pageId === page.id) void autosave.remoteChanged(event.revision);
    });
    const onBlur = (): void => void autosave.flush();
    window.addEventListener('blur', onBlur);
    const offLeave = onBeforeLeavePage(async () => {
      const titleOk = await flushTitleRef.current();
      return (await autosave.flush()) && titleOk;
    });

    return () => {
      mounted = false;
      offChange();
      offRemote();
      offLeave();
      window.removeEventListener('blur', onBlur);
      void autosave.flush().finally(() => autosave.dispose());
      void flushTitleRef.current();
      if (autosaveRef.current === autosave) autosaveRef.current = null;
    };
  }, [editor, loaded, page.id, readOnly]);

  const suggest = useSuggest(editor);
  const getMentionItems = async (query: string): Promise<DefaultReactSuggestionItem[]> => {
    const pages = await call('page.suggest', { text: query, limit: 8 });
    const dates = dateItems(query).map(({ label, date }) => ({
      title: label,
      subtext: formatDate(date),
      group: t.editor.date.group,
      icon: <CalendarDays size={16} strokeWidth={1.75} />,
      onItemClick: () => {
        editor.insertInlineContent([{ type: 'dateMention', props: { date } }, ' ']);
      },
    }));
    return [...dates, ...pages.map((p) => ({
      group: t.editor.date.pagesGroup,
      title: p.title === '' ? UNTITLED : p.title,
      icon: <span aria-hidden="true">{p.iconEmoji ?? <FileText size={16} strokeWidth={1.75} />}</span>,
      onItemClick: () => {
        editor.insertInlineContent([{ type: 'pageMention', props: { pageId: p.id } }, ' ']);
      },
    }))];
  };

  const getSlashItems = async (query: string): Promise<DefaultReactSuggestionItem[]> => {
    const c = t.editor.custom;
    const hidden = new Set(['heading_4', 'heading_5', 'heading_6', 'page_break', 'image', 'video', 'audio', 'file']);
    const ours: DefaultReactSuggestionItem[] = [
      { ...c.callout, icon: <MessageSquareText size={18} strokeWidth={1.75} />, onItemClick: () => void insertOrUpdateBlockForSlashMenu(editor, { type: 'callout' }) },
      {
        title: t.db.slash.title,
        subtext: t.db.slash.subtext,
        aliases: t.db.slash.aliases,
        group: c.callout.group,
        icon: <Database size={18} strokeWidth={1.75} />,
        onItemClick: () => void addInlineDatabase(),
      },
      {
        ...c.equation,
        icon: <Sigma size={18} strokeWidth={1.75} />,
        onItemClick: () => {
          const block = insertOrUpdateBlockForSlashMenu(editor, { type: 'equation' });
          queueMicrotask(() => (document.querySelector(`[data-id="${block.id}"] [data-testid="equation"] button`) as HTMLButtonElement | null)?.click());
        },
      },
      { ...c.toc, icon: <ListTree size={18} strokeWidth={1.75} />, onItemClick: () => void insertOrUpdateBlockForSlashMenu(editor, { type: 'tableOfContents' }) },
      { ...c.subPage, icon: <FilePlus size={18} strokeWidth={1.75} />, onItemClick: () => void addSubPage() },
      { ...c.linkToPage, icon: <Link2 size={18} strokeWidth={1.75} />, onItemClick: () => markFreshPicker(insertOrUpdateBlockForSlashMenu(editor, { type: 'linkToPage' }).id) },
      { ...c.image, icon: <ImageIcon size={18} strokeWidth={1.75} />, onItemClick: () => void insertOrUpdateBlockForSlashMenu(editor, { type: 'image' }) },
      { ...c.video, icon: <Film size={18} strokeWidth={1.75} />, onItemClick: () => void insertOrUpdateBlockForSlashMenu(editor, { type: 'video' }) },
      { ...c.audio, icon: <Music size={18} strokeWidth={1.75} />, onItemClick: () => void insertOrUpdateBlockForSlashMenu(editor, { type: 'audio' }) },
      { ...c.file, icon: <FileIcon size={18} strokeWidth={1.75} />, onItemClick: () => void insertOrUpdateBlockForSlashMenu(editor, { type: 'file' }) },
      { ...c.pdf, icon: <FileText size={18} strokeWidth={1.75} />, onItemClick: () => void insertOrUpdateBlockForSlashMenu(editor, { type: 'pdf' }) },
      { ...c.bookmark, icon: <Globe size={18} strokeWidth={1.75} />, onItemClick: () => markFreshPicker(insertOrUpdateBlockForSlashMenu(editor, { type: 'bookmark' }).id) },
    ];
    const builtIn = getDefaultReactSlashMenuItems(editor).filter((item) => !hidden.has((item as { key?: string }).key ?? ''));
    return filterSuggestionItems([...builtIn, ...ours, ...getMultiColumnSlashMenuItems(editor)], query);
  };

  /** "/database": an inline database after the line the caret is on (made by the main process). */
  const addInlineDatabase = async (): Promise<void> => {
    const autosave = autosaveRef.current;
    if (!autosave) return;
    let after: string | null = null;
    try {
      after = editor.getTextCursorPosition().block.id;
    } catch {
      after = null;
    }
    await autosave.flush();
    try {
      await call('database.create', { parentId: page.id, inline: true, afterBlockId: after, names: { title: t.db.defaults.title, tags: t.db.defaults.tags, view: t.db.defaults.view } });
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    }
  };

  /** "/page": a new page inside this one, its line after the line the caret is on, opened at once. */
  const addSubPage = async (): Promise<void> => {
    const autosave = autosaveRef.current;
    if (!autosave) return;
    let after: string | null = null;
    try {
      after = editor.getTextCursorPosition().block.id;
    } catch {
      after = null;
    }
    if (!(await mayLeavePage())) return;
    try {
      const made = await call('page.create', { parentId: page.id, afterBlockId: after });
      await openCreatedPage(made.page);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    }
  };

  const moveToPage = async (blockIds: string[], targetPageId: string): Promise<void> => {
    const autosave = autosaveRef.current;
    if (!autosave || blockIds.length === 0) return;
    if (!(await autosave.flush())) return; // the message about saving is on screen
    try {
      await call('blocks.moveToPage', { blockIds, targetPageId });
    } catch (err) {
      setActionError(err instanceof Error ? err.message : t.editor.blockMenu.moveFailed);
      return;
    }
    // take the moved blocks out of this editor now (the page.changed event may come later)
    await autosave.remoteChanged(Number.MAX_SAFE_INTEGER);
  };
  const moveRef = useRef(moveToPage);
  moveRef.current = moveToPage;
  const blockMenu = useMemo(() => makeBlockMenu({ pageId: page.id, moveToPage: (ids, target) => moveRef.current(ids, target) }), [page.id]);
  // One component for the whole life of the page: a new one on every render (each save-status
  // change) would close an open block menu.
  const sideMenu = useMemo(() => {
    const NotesSideMenu = (props: SideMenuProps) => <SideMenu {...props} dragHandleMenu={blockMenu} />;
    return NotesSideMenu;
  }, [blockMenu]);

  /** F6 leaves the editor for the sidebar; Shift+F6 goes back to the title. */
  const onEditorKeyDown = (e: KeyboardEvent<HTMLDivElement>): void => {
    if (suggest.hold(e)) return;
    // On a Mac, Command and an arrow go to the end or start of the line. With the caret there already,
    // the editor would select a picture next to it, and what is typed next would be lost.
    if (isMac && e.metaKey && !e.shiftKey && !e.altKey && (e.key === 'ArrowRight' || e.key === 'ArrowLeft')) {
      const view = editor._tiptapEditor.view;
      const { empty, $from } = view.state.selection;
      if (document.activeElement === view.dom && empty && $from.parent.isTextblock && view.endOfTextblock(e.key === 'ArrowRight' ? 'forward' : 'backward')) {
        e.preventDefault();
        e.stopPropagation();
      }
      return;
    }
    if (e.key !== 'F6') return;
    e.preventDefault();
    e.stopPropagation();
    if (e.shiftKey) {
      titleRef.current?.focus();
      return;
    }
    const target = document.querySelector<HTMLElement>('[data-testid="sidebar"] [aria-current="page"], [data-testid="sidebar"] button');
    target?.focus();
  };

  const copyMyChanges = async (): Promise<void> => {
    try {
      await navigator.clipboard.writeText(`${titleNow.current}\n\n${editor.blocksToMarkdownLossy()}`);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };

  // ----- a rename made elsewhere (sidebar) reaches the title box when it is not being typed in -----
  const label = usePageLabel(page.id);
  useEffect(() => {
    if (!label || !label.exists) return;
    const next = label.title;
    if (next === titleNow.current || next === titleSaved.current || document.activeElement === titleRef.current) return;
    titleNow.current = next;
    titleSaved.current = next;
    setTitle(next);
  }, [label]);

  // ----- page fields: icon, cover, style, favourite, lock -----
  const update = async (fields: PageFields): Promise<void> => {
    try {
      const res = await call('page.update', { pageId: page.id, ...fields });
      setPage(res.page);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    }
  };
  const [picker, setPicker] = useState<HTMLElement | null>(null);
  const [menuAnchor, setMenuAnchor] = useState<HTMLElement | null>(null);
  const [coverUrl, setCoverUrl] = useState<string | null>(null);
  const [coverFailed, setCoverFailed] = useState(false);
  useEffect(() => {
    setCoverFailed(false);
    if (page.coverFileId === null) {
      setCoverUrl(null);
      return undefined;
    }
    let alive = true;
    call('file.url', { fileId: page.coverFileId })
      .then((url) => {
        if (alive) setCoverUrl(url);
      })
      .catch(() => {
        if (alive) setCoverFailed(true);
      });
    return () => {
      alive = false;
    };
  }, [page.coverFileId]);
  const pickCover = async (): Promise<void> => {
    try {
      const file = await call('file.pickImage');
      if (file) await update({ coverFileId: file.id });
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    }
  };
  const setFavourite = async (on: boolean): Promise<void> => {
    try {
      await toggleFavourite(page.id, on);
      setPage((p) => ({ ...p, isFavourite: on }));
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    }
  };
  const setLocked = async (on: boolean): Promise<void> => {
    // Locking needs the text saved first. Unlocking comes before the save: a page locked from
    // another window refuses the save until it is unlocked.
    if (on && !(await saveOpenPage())) return;
    try {
      await call('page.update', { pageId: page.id, isLocked: on });
      await reload();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    }
  };

  // The same page changed from somewhere else in the app (the sidebar's menu, the Trash panel, another
  // window): its star, icon and style follow, and a page that came back from the trash or was locked
  // or unlocked is drawn again, because that decides whether it can be typed in.
  const reloadRef = useRef(reload);
  reloadRef.current = reload;
  useEffect(() => {
    let alive = true;
    const off = onEvent('tree.changed', ({ pageIds }) => {
      if (!pageIds.includes(page.id) || foreign) return;
      void call('page.get', { pageId: page.id })
        .then(({ page: fresh }) => {
          if (!alive) return;
          if ((fresh.trashedAt === null) !== (loaded.page.trashedAt === null) || fresh.isLocked !== loaded.page.isLocked) void reloadRef.current();
          else setPage(fresh);
        })
        .catch(() => undefined); // deleted for good: the tabs say so
    });
    return () => {
      alive = false;
      off();
    };
  }, [page.id, foreign, loaded]);

  // ----- outline of headings, and whether the body is still empty (starter row) -----
  const [headings, setHeadings] = useState<Heading[]>([]);
  const [empty, setEmpty] = useState(loaded.blocks.length === 0);
  const [outlineHidden, setOutlineHidden] = useState(false);
  useEffect(() => {
    let timer: number | null = null;
    const scan = (): void => {
      timer = null;
      let doc: EditorBlock[];
      try {
        doc = editor.document as unknown as EditorBlock[];
      } catch {
        return;
      }
      const found = headingsOf(doc as never);
      setHeadings((prev) => (JSON.stringify(prev) === JSON.stringify(found) ? prev : found));
      setEmpty(isEmptyDoc(doc));
    };
    scan();
    // reading the whole page on every key made typing in very long pages slow: the headings follow
    // a moment later, only the starter row (one block at most) is looked at at once
    const off = editor.onChange(() => {
      if ((editor.prosemirrorState.doc.firstChild?.childCount ?? 0) > 1) setEmpty(false);
      else setEmpty(isEmptyDoc(editor.document as unknown as EditorBlock[]));
      if (timer === null) timer = window.setTimeout(scan, SCAN_MS);
    });
    return () => {
      off();
      if (timer !== null) window.clearTimeout(timer);
    };
  }, [editor]);
  useEffect(() => {
    call('settings.get', { key: 'outline.hidden', fallback: [] as string[] })
      .then((v) => setOutlineHidden(Array.isArray(v) && v.includes(page.id)))
      .catch(() => undefined);
  }, [page.id]);
  const toggleOutline = async (): Promise<void> => {
    const list = await call('settings.get', { key: 'outline.hidden', fallback: [] as string[] });
    const cur = Array.isArray(list) ? list.filter((x): x is string => typeof x === 'string') : [];
    const next = outlineHidden ? cur.filter((x) => x !== page.id) : [...cur, page.id];
    await call('settings.set', { key: 'outline.hidden', value: next });
    setOutlineHidden(!outlineHidden);
  };
  const goToHeading = (id: string): void => {
    document.querySelector(`.bn-editor [data-id="${CSS.escape(id)}"]`)?.scrollIntoView({ block: 'start' });
    if (!readOnly) {
      editor.setTextCursorPosition(id, 'end');
      editor.focus();
    }
  };

  const startWith = (kind: 'empty' | 'todo' | 'table'): void => {
    const first = editor.document[0];
    if (kind === 'todo' && first) editor.updateBlock(first.id, { type: 'checkListItem' } as NotesPartialBlock);
    if (kind === 'table' && first) {
      editor.replaceBlocks([first.id], [
        { type: 'table', content: { type: 'tableContent', rows: [{ cells: ['', '', ''] }, { cells: ['', '', ''] }, { cells: ['', '', ''] }] } } as unknown as NotesPartialBlock,
        { type: 'paragraph' } as NotesPartialBlock,
      ]);
    }
    const target = editor.document[0];
    if (target) editor.setTextCursorPosition(target.id, 'start');
    editor.focus();
  };

  /** The "Database" starter: this empty page becomes a full-page database (database.create fromPageId). */
  const startDatabase = async (): Promise<void> => {
    try {
      if (!(await saveOpenPage())) return;
      await call('database.create', { parentId: null, inline: false, fromPageId: page.id, names: { title: t.db.defaults.title, tags: t.db.defaults.tags, view: t.db.defaults.view } });
      await reload();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    }
  };

  const [historyOpen, setHistoryOpen] = useState(false);

  const wordCount = (): number => {
    const parts = [...document.querySelectorAll('[data-testid="page-view"] .bn-editor .bn-inline-content')].map((el) => el.textContent ?? '');
    return `${titleNow.current} ${parts.join(' ')}`.split(/\s+/).filter((w) => w !== '').length;
  };

  // ----- in the trash: Restore and Delete for good (the page is read-only meanwhile) -----
  const [confirmDelete, setConfirmDelete] = useState(false);
  const trashRoot = loaded.page.trashedRootId ?? loaded.page.id;
  // This page went to the trash because a page above it did. Restore brings back that page and all
  // of it, so the button names it; deleting for good is only offered on the page that was trashed.
  const withParent = trashRoot !== page.id;
  const rootLabel = usePageLabel(trashRoot);
  const rootName = rootLabel === undefined || rootLabel.title === '' ? UNTITLED : rootLabel.title;
  const restoreThis = async (): Promise<void> => {
    try {
      const top = await restoreFromTrash(trashRoot);
      if (top && trashRoot === page.id) setPageNotice({ pageId: page.id, text: t.shell.banner.restoredTop });
      await reload();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    }
  };
  const deleteThis = async (): Promise<void> => {
    setConfirmDelete(false);
    try {
      await deleteForever(page.id);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    }
  };
  const { pageNotice, jump, searchOpen, trashOpen } = useAppState();
  const notice = pageNotice !== null && pageNotice.pageId === page.id ? pageNotice.text : null;

  // ----- find on the page (Ctrl+F) -----
  const [find, setFind] = useState<{ initial: string } | null>(null);
  const [docVersion, setDocVersion] = useState(0);
  const finding = find !== null;
  useEffect(() => (finding ? editor.onChange(() => setDocVersion((v) => v + 1)) : undefined), [editor, finding]);
  const modalOpen = searchOpen || trashOpen;
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent): void => {
      if (!(mainKey(e) && !e.altKey && !e.shiftKey && e.code === 'KeyF')) return;
      if (getAppState().searchOpen || getAppState().trashOpen || dialogOpen() || document.querySelector('[data-testid="confirm-dialog"]')) return;
      e.preventDefault();
      e.stopPropagation();
      const picked = window.getSelection()?.toString() ?? '';
      const initial = picked.includes('\n') || picked.length > 100 ? '' : picked;
      setFind((cur) => {
        if (cur !== null) {
          // already open: just go back to its box
          document.querySelector<HTMLInputElement>('[data-testid="find-input"]')?.focus();
          return cur;
        }
        return { initial };
      });
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);
  const closeFind = (current: Range | null): void => {
    setFind(null);
    if (current && !readOnly) {
      const sel = window.getSelection();
      sel?.removeAllRanges();
      sel?.addRange(current);
      (current.startContainer.parentElement?.closest('[contenteditable="true"]') as HTMLElement | null)?.focus();
    }
  };
  const findRoot = useRef(() => document.querySelector<HTMLElement>('[data-testid="page-content"]')).current;

  // ----- a search result or backlink asked for one block: scroll to it and mark it briefly -----
  // The mark is a frame drawn over the block from outside the editor (the editor's own DOM is
  // not touched: ProseMirror would undo the change), plus a text highlight.
  const viewRef = useRef<HTMLDivElement>(null);
  const [mark, setMark] = useState<{ blockId: string; top: number; left: number; width: number; height: number } | null>(null);
  const markTimer = useRef(0);
  useEffect(() => () => window.clearTimeout(markTimer.current), []);
  useEffect(() => {
    if (jump === null || jump.pageId !== page.id) return undefined;
    const seq = jump.seq;
    let tries = 0;
    let timer = 0;
    if (!readOnly) jumpTarget.current = jump.blockId;
    const attempt = (): void => {
      const el = document.querySelector<HTMLElement>(`.bn-editor [data-id="${CSS.escape(jump.blockId)}"] .bn-block-content`);
      if (!el) {
        tries += 1;
        if (tries < 40) timer = window.setTimeout(attempt, 50);
        else {
          jumpTarget.current = null;
          clearJump(seq);
        }
        return;
      }
      el.scrollIntoView({ block: 'center' });
      const range = document.createRange();
      range.selectNodeContents(el);
      paint('jump-mark', [range]);
      const box = el.getBoundingClientRect();
      const frame = viewRef.current?.getBoundingClientRect();
      if (frame) setMark({ blockId: jump.blockId, top: box.top - frame.top, left: box.left - frame.left, width: box.width, height: box.height });
      clearJump(seq);
      // Third hunt: the search window gave focus back to whatever had it before (a sidebar row),
      // so typing after opening a result was lost. The caret goes to the end of the found block.
      if (!readOnly) {
        const blockId = jump.blockId;
        let waits = 0;
        const place = (): void => {
          // the search window closes after the page is saved; it hands focus back as it goes
          if ((getAppState().searchOpen || document.querySelector('[role="dialog"]')) && waits < 40) {
            waits += 1;
            window.setTimeout(place, 50);
            return;
          }
          try {
            const b = editor.getBlock(blockId);
            if (b && Array.isArray(b.content)) {
              editor.setTextCursorPosition(blockId, 'end');
              editor.focus();
            }
          } catch {
            // taken down
          }
          if (jumpTarget.current === blockId) jumpTarget.current = null;
        };
        window.setTimeout(place, 0);
      }
      // its own timer: clearing the jump re-runs this effect, which must not cancel the hiding
      window.clearTimeout(markTimer.current);
      markTimer.current = window.setTimeout(() => {
        paint('jump-mark', []);
        setMark(null);
      }, 2000);
    };
    attempt();
    return () => window.clearTimeout(timer);
  }, [jump, page.id]);

  // Keys typed while this page was loading (lib/earlyKeys.ts), typed in once the editor is drawn.
  // Declared after the caret and jump effects, so the caret is where typing belongs.
  useEffect(() => {
    if (readOnly) {
      takeEarlyKeys();
      return undefined;
    }
    let tries = 0;
    let frame = 0;
    const attempt = (): void => {
      const drawn = editor.domElement?.isConnected === true;
      if (!drawn && tries < 120) {
        tries += 1;
        frame = window.requestAnimationFrame(attempt);
        return;
      }
      const keys = takeEarlyKeys();
      if (!drawn || keys.length === 0) return;
      try {
        caretPending.current?.();
        caretAtJumpTarget();
        editor.focus();
        for (const key of keys) {
          if (key === 'Enter') editor._tiptapEditor.commands.keyboardShortcut('Enter');
          else editor._tiptapEditor.view.dispatch(editor._tiptapEditor.view.state.tr.insertText(key));
        }
      } catch {
        // taken down
      }
    };
    attempt();
    return () => window.cancelAnimationFrame(frame);
  }, [editor, readOnly]);

  const pm = t.shell.pageMenu;
  const live = loaded.page.trashedAt === null;
  const pageMenuItems = (): MenuItem[] => [
    { kind: 'action', id: 'favourite', label: page.isFavourite ? pm.favouriteOff : pm.favouriteOn, onRun: () => void setFavourite(!page.isFavourite) },
    { kind: 'action', id: 'copyLink', label: pm.copyLink, shortcut: pm.copyLinkShortcut, onRun: () => void attempt(() => copyPageLink(page.id)) },
    { kind: 'action', id: 'duplicate', label: pm.duplicate, onRun: () => void duplicatePage(page.id).catch((err: unknown) => setActionError(err instanceof Error ? err.message : String(err))) },
    { kind: 'action', id: 'moveTo', label: pm.moveTo, onRun: () => openMoveTo(page.id) },
    { kind: 'action', id: 'history', label: t.exchange.history.menu, onRun: () => setHistoryOpen(true) },
    { kind: 'action', id: 'export', label: t.exchange.exporting.menu, onRun: () => setExchange({ kind: 'export', pageId: page.id }) },
    { kind: 'separator' },
    { kind: 'label', label: pm.styleGroup },
    { kind: 'radio', id: 'font-default', label: pm.fontDefault, checked: page.font === 'default', onRun: () => void update({ font: 'default' }) },
    { kind: 'radio', id: 'font-serif', label: pm.fontSerif, checked: page.font === 'serif', onRun: () => void update({ font: 'serif' }) },
    { kind: 'radio', id: 'font-mono', label: pm.fontMono, checked: page.font === 'mono', onRun: () => void update({ font: 'mono' }) },
    { kind: 'check', id: 'smallText', label: pm.smallText, checked: page.smallText, onRun: () => void update({ smallText: !page.smallText }) },
    { kind: 'check', id: 'fullWidth', label: pm.fullWidth, checked: page.fullWidth, onRun: () => void update({ fullWidth: !page.fullWidth }) },
    { kind: 'check', id: 'outline', label: pm.outline, checked: !outlineHidden, onRun: () => void attempt(toggleOutline) },
    { kind: 'separator' },
    { kind: 'check', id: 'lock', label: pm.lock, checked: page.isLocked, onRun: () => void setLocked(!page.isLocked) },
    { kind: 'action', id: 'trash', label: pm.trash, danger: true, onRun: () => void attempt(() => trashPage(page.id)) },
  ];

  const h = t.shell.header;
  const canEditHeader = live && !page.isLocked;
  const hasCover = coverUrl !== null || coverFailed;
  const fontVar = page.font === 'serif' ? 'var(--tk-font-serif)' : page.font === 'mono' ? 'var(--tk-font-mono)' : 'var(--tk-font-sans)';
  const showOutline = !outlineHidden && headings.length >= 2;
  const smallBtn = 'flex h-(--tk-control-sm) items-center gap-1 rounded-md px-2 text-sm text-muted hover:bg-surface-hover';

  return (
    <div
      ref={viewRef}
      className="relative flex min-h-full flex-col"
      data-testid="page-view"
      data-page-id={page.id}
      data-revision-status={status}
      data-font={page.font}
      data-small-text={page.smallText}
      data-full-width={page.fullWidth}
      data-locked={page.isLocked}
    >
      <PageTopBar pageId={page.id}>
        <span data-testid="save-status" role="status" className={`px-2 text-xs ${status === 'failed' ? 'font-semibold text-danger' : 'text-faint'}`}>
          {readOnly ? t.editor.frame.readOnly : saveLabel(status)}
        </span>
        {live ? (
          <>
            <button
              type="button"
              data-testid="page-star"
              aria-pressed={page.isFavourite}
              aria-label={page.isFavourite ? t.shell.topBar.favouriteOff : t.shell.topBar.favouriteOn}
              title={page.isFavourite ? t.shell.topBar.favouriteOff : t.shell.topBar.favouriteOn}
              className="flex h-7 w-7 items-center justify-center rounded-md text-muted hover:bg-surface-hover"
              onClick={() => void setFavourite(!page.isFavourite)}
            >
              <Star size={16} strokeWidth={1.75} aria-hidden="true" className={page.isFavourite ? 'fill-current text-warning' : ''} />
            </button>
            <button
              type="button"
              data-testid="page-menu-button"
              aria-haspopup="menu"
              aria-label={t.shell.topBar.pageMenu}
              className="flex h-7 w-7 items-center justify-center rounded-md text-muted hover:bg-surface-hover"
              onClick={(e) => setMenuAnchor(e.currentTarget)}
            >
              <MoreHorizontal size={16} strokeWidth={1.75} aria-hidden="true" />
            </button>
          </>
        ) : null}
      </PageTopBar>
      {menuAnchor !== null ? (
        <Menu
          label={pm.label}
          testId="page-menu"
          anchor={menuAnchor}
          onClose={() => setMenuAnchor(null)}
          items={pageMenuItems()}
          footer={
            <>
              <p data-testid="word-count">{pm.words(wordCount())}</p>
              <p>{pm.edited(new Date(Math.max(editedAt.current, Date.parse(page.updatedAt))).toLocaleString())}</p>
            </>
          }
        />
      ) : null}

      {historyOpen ? <PageHistory pageId={page.id} canRestore={!readOnly && !lockedOut} onClose={() => setHistoryOpen(false)} onRestored={reload} /> : null}

      {hasCover ? (
        <div className="group/cover relative h-(--tk-cover-height) w-full shrink-0 bg-surface" data-testid="page-cover">
          {coverFailed ? (
            <p className="flex h-full items-center justify-center text-sm text-muted">{h.coverFailed}</p>
          ) : (
            <img src={coverUrl ?? ''} alt="" data-testid="cover-img" className="h-full w-full object-cover" onError={() => setCoverFailed(true)} />
          )}
          {canEditHeader ? (
            <div className="absolute right-4 bottom-3 flex gap-1 opacity-0 group-hover/cover:opacity-100 focus-within:opacity-100">
              <button type="button" data-testid="cover-change" className={`${smallBtn} bg-bg`} onClick={() => void pickCover()}>
                {h.changeCover}
              </button>
              <button type="button" data-testid="cover-remove" className={`${smallBtn} bg-bg`} onClick={() => void update({ coverFileId: null })}>
                {h.removeCover}
              </button>
            </div>
          ) : null}
        </div>
      ) : null}

      {page.trashedAt !== null ? (
        <div role="status" data-testid="trash-banner" className="flex min-h-(--tk-control-lg) w-full shrink-0 items-center gap-2 bg-danger-soft px-4 py-1 text-sm text-fg">
          <Trash2 size={16} strokeWidth={1.75} aria-hidden="true" className="shrink-0 text-danger" />
          <span className="flex-1">{withParent ? t.shell.banner.inTrashWith(rootName) : t.shell.banner.inTrash}</span>
          <button
            type="button"
            data-testid="banner-restore"
            className="flex h-(--tk-control-sm) items-center gap-1 rounded-md border border-border-input bg-bg px-2 text-sm text-fg hover:bg-surface-hover"
            onClick={() => void restoreThis()}
          >
            <RotateCcw size={14} strokeWidth={1.75} aria-hidden="true" />
            {withParent ? t.shell.banner.restoreParent(rootName) : t.shell.banner.restore}
          </button>
          {withParent ? null : (
            <button
              type="button"
              data-testid="banner-delete"
              className="flex h-(--tk-control-sm) items-center rounded-md bg-danger px-2 text-sm text-on-danger hover:bg-danger-hover"
              onClick={() => setConfirmDelete(true)}
            >
              {t.shell.banner.deleteForever}
            </button>
          )}
        </div>
      ) : null}
      {notice !== null ? (
        <div role="status" data-testid="restore-notice" className="flex min-h-(--tk-control-lg) w-full shrink-0 items-center gap-2 bg-surface px-4 py-1 text-sm text-fg">
          <Info size={16} strokeWidth={1.75} aria-hidden="true" className="shrink-0 text-muted" />
          <span className="flex-1">{notice}</span>
          <button
            type="button"
            aria-label={t.shell.banner.dismiss}
            title={t.shell.banner.dismiss}
            className="flex h-(--tk-control-sm) w-(--tk-control-sm) items-center justify-center rounded-md text-muted hover:bg-surface-hover"
            onClick={() => setPageNotice(null)}
          >
            <X size={14} strokeWidth={1.75} aria-hidden="true" />
          </button>
        </div>
      ) : null}
      {confirmDelete ? (
        <ConfirmDialog
          title={t.shell.trash.confirmDeleteTitle(title === '' ? UNTITLED : title)}
          body={t.shell.trash.confirmDeleteBody}
          confirmLabel={t.shell.trash.confirmDelete}
          onConfirm={() => void deleteThis()}
          onCancel={() => setConfirmDelete(false)}
        />
      ) : null}
      {mark !== null ? (
        <div
          aria-hidden="true"
          data-testid="jump-mark"
          data-block-id={mark.blockId}
          className="pointer-events-none absolute z-(--tk-z-sticky) rounded-sm outline-2 outline-offset-2 outline-accent"
          style={{ top: mark.top, left: mark.left, width: mark.width, height: mark.height }}
        />
      ) : null}
      {find !== null && !modalOpen ? <FindBar root={findRoot} initial={find.initial} docVersion={docVersion} onClose={closeFind} /> : null}

      {failure !== null ? (
        <div role="alert" data-testid="save-failed" className="mx-auto mb-2 flex w-full max-w-(--tk-content-width) items-start gap-2 rounded-md border border-danger bg-danger-soft px-3 py-2 text-sm text-fg">
          <AlertTriangle size={16} strokeWidth={1.75} aria-hidden="true" className="mt-0.5 shrink-0 text-danger" />
          <div className="min-w-0 flex-1">
            <p className="font-semibold">{t.editor.frame.notSavedTitle}</p>
            <p className="text-muted">
              {failure} {lockedOut ? t.editor.frame.lockedHint : t.editor.frame.notSavedHint}
            </p>
          </div>
          <button type="button" className="h-(--tk-control-sm) shrink-0 rounded-md border border-border-input bg-bg px-2 text-sm hover:bg-surface-hover" onClick={() => void copyMyChanges()}>
            {copied ? t.editor.frame.copied : t.editor.frame.copyMine}
          </button>
        </div>
      ) : null}

      {actionError !== null ? (
        <div role="alert" data-testid="action-error" className="mx-auto mb-2 flex w-full max-w-(--tk-content-width) items-start gap-2 rounded-md border border-danger bg-danger-soft px-3 py-2 text-sm text-fg">
          <AlertTriangle size={16} strokeWidth={1.75} aria-hidden="true" className="mt-0.5 shrink-0 text-danger" />
          <p className="min-w-0 flex-1">
            <span className="font-semibold">{t.editor.frame.actionFailed}.</span> {actionError}
          </p>
          <button type="button" aria-label={t.editor.frame.dismiss} title={t.editor.frame.dismiss} className="flex h-(--tk-control-sm) w-(--tk-control-sm) shrink-0 items-center justify-center rounded-md text-muted hover:bg-surface-hover" onClick={() => setActionError(null)}>
            <X size={14} strokeWidth={1.75} aria-hidden="true" />
          </button>
        </div>
      ) : null}

      <div
        className={`mx-auto w-full flex-1 px-(--tk-content-padding-x-min) pb-24 wide:px-(--tk-content-padding-x) ${page.fullWidth ? 'max-w-none' : 'max-w-(--page-max)'} ${showOutline ? 'beside-outline' : ''}`}
        style={{ ['--page-font' as string]: fontVar, ['--page-max' as string]: page.fullWidth ? '100%' : 'calc(var(--tk-content-width) + 2 * var(--tk-content-padding-x))' }}
        data-testid="page-content"
        onMouseDown={onContentMouseDown}
      >
        {page.isLocked && live ? (
          <p role="note" data-testid="locked-note" className="mt-4 flex items-center gap-2 text-sm text-muted">
            <Lock size={14} strokeWidth={1.75} aria-hidden="true" />
            {h.locked}
          </p>
        ) : null}
        {foreign && live ? (
          <p role="note" data-testid="foreign-note" className="mt-4 flex items-center gap-2 text-sm text-muted">
            <Lock size={14} strokeWidth={1.75} aria-hidden="true" />
            {t.desktop.windows.readOnlyNote}
          </p>
        ) : null}
        <div className={`group/header ${hasCover ? '' : 'pt-10'}`}>
          {page.iconEmoji !== null ? (
            <button
              type="button"
              data-testid="page-icon"
              aria-label={h.iconButton(page.iconEmoji)}
              disabled={!canEditHeader}
              className={`relative block rounded-md leading-none hover:bg-surface-hover ${hasCover ? '-mt-10' : ''}`}
              style={{ fontSize: 'var(--tk-page-icon-size)' }}
              onClick={(e) => setPicker(e.currentTarget)}
            >
              {page.iconEmoji}
            </button>
          ) : null}
          {canEditHeader ? (
            <div className="mt-2 flex h-(--tk-control-sm) gap-1 opacity-0 group-hover/header:opacity-100 focus-within:opacity-100">
              {page.iconEmoji === null ? (
                <button type="button" data-testid="add-icon" className={smallBtn} onClick={(e) => setPicker(e.currentTarget)}>
                  <SmilePlus size={14} strokeWidth={1.75} aria-hidden="true" />
                  {h.addIcon}
                </button>
              ) : null}
              {page.coverFileId === null ? (
                <button type="button" data-testid="add-cover" className={smallBtn} onClick={() => void pickCover()}>
                  <ImagePlus size={14} strokeWidth={1.75} aria-hidden="true" />
                  {h.addCover}
                </button>
              ) : null}
            </div>
          ) : null}
        </div>
        {picker !== null ? (
          <EmojiPicker
            anchor={picker}
            onClose={() => setPicker(null)}
            onPick={(emoji) => {
              setPicker(null);
              void update({ iconEmoji: emoji });
            }}
            {...(page.iconEmoji !== null
              ? {
                  onRemove: () => {
                    setPicker(null);
                    void update({ iconEmoji: null });
                  },
                }
              : {})}
          />
        ) : null}
        <h1 className="mb-2 mt-4">
          <textarea
            ref={titleRef}
            data-testid="page-title"
            aria-label={t.editor.frame.titleLabel}
            rows={1}
            value={title}
            readOnly={readOnly}
            placeholder={UNTITLED}
            spellCheck={false}
            onChange={(e) => onTitleChange(e.target.value)}
            onKeyDown={onTitleKeyDown}
            onBlur={() => void flushTitle()}
            className="block w-full resize-none overflow-hidden bg-transparent text-display [field-sizing:content] text-fg placeholder:text-faint focus-visible:outline-none"
          />
        </h1>
        {page.dataSourceId !== null && page.parentId !== null ? <RowProperties pageId={page.id} databaseId={page.parentId} readOnly={readOnly} /> : null}
        <Backlinks pageId={page.id} />
        <BlockNoteView
          editor={editor}
          theme="light"
          editable={!readOnly && !lockedOut}
          data-testid="editor"
          aria-label={t.editor.editorLabel}
          slashMenu={false}
          sideMenu={false}
          onKeyDownCapture={onEditorKeyDown}
        >
          <SuggestList suggest={suggest} trigger="/" getItems={getSlashItems} />
          <SuggestList suggest={suggest} trigger="@" getItems={getMentionItems} />
          <SideMenuController sideMenu={sideMenu} floatingUIOptions={GRIP_AT_ONCE} />
        </BlockNoteView>
        {empty && !readOnly ? (
          <div role="group" aria-label={t.shell.starter.group} data-testid="starter-row" className="mt-4">
            <p className="mb-2 text-xs text-faint">{t.shell.starter.hint}</p>
            <div className="flex gap-2">
              <button type="button" data-testid="starter-empty" className={`${smallBtn} border border-border-input`} onClick={() => startWith('empty')}>
                <FileText size={14} strokeWidth={1.75} aria-hidden="true" />
                {t.shell.starter.empty}
              </button>
              <button type="button" data-testid="starter-todo" className={`${smallBtn} border border-border-input`} onClick={() => startWith('todo')}>
                <CheckSquare size={14} strokeWidth={1.75} aria-hidden="true" />
                {t.shell.starter.todo}
              </button>
              <button type="button" data-testid="starter-table" className={`${smallBtn} border border-border-input`} onClick={() => startWith('table')}>
                <Table size={14} strokeWidth={1.75} aria-hidden="true" />
                {t.shell.starter.table}
              </button>
              {page.dataSourceId === null ? (
                <button type="button" data-testid="starter-database" className={`${smallBtn} border border-border-input`} onClick={() => void startDatabase()}>
                  <Database size={14} strokeWidth={1.75} aria-hidden="true" />
                  {t.db.starter}
                </button>
              ) : null}
            </div>
          </div>
        ) : null}
      </div>
      {showOutline ? (
        <nav
          aria-label={t.shell.outline.label}
          data-testid="outline"
          className="fixed top-[calc(var(--tk-tabstrip-height)+var(--tk-topbar-height)+var(--tk-space-48))] right-4 z-(--tk-z-sticky) hidden w-48 wide:block"
        >
          <ul className="flex flex-col gap-0.5 text-xs">
            {headings.map((hd) => (
              <li key={hd.id}>
                <button
                  type="button"
                  data-testid="outline-item"
                  className="block w-full truncate rounded-sm px-1 py-0.5 text-left text-faint hover:bg-surface-hover hover:text-fg"
                  style={{ paddingInlineStart: `calc(var(--tk-space-unit) * ${(hd.level - 1) * 3 + 1})` }}
                  onClick={() => goToHeading(hd.id)}
                >
                  {hd.text === '' ? UNTITLED : hd.text}
                </button>
              </li>
            ))}
          </ul>
        </nav>
      ) : null}
    </div>
  );
}
