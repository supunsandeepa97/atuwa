// Autosave for one open page.
//
//  - saves 500 ms after typing stops, and at least every 2 seconds while typing goes on
//  - sends only the blocks that differ from the last saved copy (compared by block id)
//  - one save at a time; a "stale" answer is merged and retried once, and text is never dropped
//
// Pure: the editor, the command channel and the clock are passed in, so every rule is unit tested.
import type { Block, BlockInput } from '../../../data/types.ts';
import { diffBlocks, fingerprint, toBlockInputs, toEditorBlocks } from './adapter.ts';
import type { Diff, EditorBlock } from './adapter.ts';

/** Quiet time after the last keystroke before a save. */
export const IDLE_MS = 500;
/**
 * Longest time unsaved typing may wait while the typing goes on. The promise is "at most the
 * last 2 seconds are lost if the app is killed"; the save itself takes a moment to reach the
 * disk, so the timer fires earlier than 2000 ms to keep the whole trip inside the promise.
 */
export const MAX_WAIT_MS = 1500;

export type SaveStatus = 'saved' | 'unsaved' | 'saving' | 'failed';

export interface SaveRequest {
  pageId: string;
  baseRevision: number;
  upserts: BlockInput[];
  deletes: string[];
}

export type SaveAnswer = { ok: true; revision: number } | { ok: false; code: string; message: string };

/** A change made outside this editor that the editor must take in. */
export type RemoteOp =
  | { kind: 'insert'; block: EditorBlock; parentId: string | null; afterId: string | null } // afterId null = first under the parent
  | { kind: 'update'; block: EditorBlock } // type, props and text; the block's nested blocks are left alone
  | { kind: 'remove'; id: string };

export interface AutosaveDeps {
  /** The editor's document now, or null once the editor is gone. */
  getDoc(): EditorBlock[] | null;
  save(request: SaveRequest): Promise<SaveAnswer>;
  fetchPage(): Promise<{ revision: number; blocks: Block[] }>;
  /** Applies outside changes to the editor (not part of the user's undo history). */
  applyRemote(ops: RemoteOp[]): void;
  onStatus(status: SaveStatus, message?: string): void;
  setTimer(fn: () => void, ms: number): unknown;
  clearTimer(handle: unknown): void;
}

function storedFingerprint(b: Block): string {
  return fingerprint({ parentBlockId: b.parentBlockId, type: b.type, props: b.props, content: b.content, refPageId: b.refPageId, position: b.position });
}

function isEmpty(diff: Diff): boolean {
  return diff.upserts.length === 0 && diff.deletes.length === 0;
}

export class Autosave {
  readonly pageId: string;
  private readonly deps: AutosaveDeps;
  private revision: number;
  /** Block id -> fingerprint of the stored block, in the form the editor gives it. */
  private base = new Map<string, string>();
  /** Block id -> fingerprint of the stored row exactly as the database returned it. */
  private raw = new Map<string, string>();
  /** Block id -> order key of the stored block. */
  private positions = new Map<string, string>();
  /** Ids of the sub-page blocks this page has had in storage while it was open. */
  private subPages = new Set<string>();
  private idleTimer: unknown = null;
  private maxTimer: unknown = null;
  private chain: Promise<void> = Promise.resolve();
  private dirty = false;
  private disposed = false;
  private status: SaveStatus = 'saved';

  /**
   * `stored` is what page.get returned and the editor was filled from. The editor must already
   * hold that document: its own form of each stored block becomes the copy to compare against.
   */
  constructor(pageId: string, revision: number, stored: Block[], deps: AutosaveDeps) {
    this.pageId = pageId;
    this.revision = revision;
    this.deps = deps;
    this.adopt(stored, null);
  }

  get currentRevision(): number {
    return this.revision;
  }

  get currentStatus(): SaveStatus {
    return this.status;
  }

  /**
   * True for a sub-page block that came from storage. Only the pages module creates sub-page
   * blocks; a copy made inside the editor (copy and paste) is not one and is never sent to a save.
   */
  knowsSubPage(blockId: string): boolean {
    return this.subPages.has(blockId);
  }

  private inputs(doc: EditorBlock[]): BlockInput[] {
    return toBlockInputs(doc, this.positions).filter((b) => (b.type !== 'child_page' && b.type !== 'child_database') || this.subPages.has(b.id));
  }

  /** The editor's content changed. */
  noteChange(): void {
    if (this.disposed) return;
    this.dirty = true;
    if (this.status !== 'saving') this.setStatus('unsaved');
    if (this.idleTimer !== null) this.deps.clearTimer(this.idleTimer);
    this.idleTimer = this.deps.setTimer(() => {
      this.idleTimer = null;
      void this.flush();
    }, IDLE_MS);
    if (this.maxTimer === null) {
      this.maxTimer = this.deps.setTimer(() => {
        this.maxTimer = null;
        void this.flush();
      }, MAX_WAIT_MS);
    }
  }

  /** Saves now (tab switch, window blur, before quit). Resolves when done: false when it could not save. */
  flush(): Promise<boolean> {
    this.clearTimers();
    this.chain = this.chain.then(() => this.saveOnce()).catch((err: unknown) => this.fail(err));
    return this.chain.then(() => this.status !== 'failed');
  }

  /** The main process says this page changed outside this editor. */
  remoteChanged(revision: number): Promise<void> {
    this.chain = this.chain
      .then(async () => {
        if (this.disposed || revision <= this.revision) return;
        await this.reconcile(null);
      })
      .catch((err: unknown) => this.fail(err));
    return this.chain;
  }

  /** Stops the timers. Call flush() first if unsaved text should still be written. */
  dispose(): void {
    this.disposed = true;
    this.clearTimers();
  }

  private clearTimers(): void {
    if (this.idleTimer !== null) this.deps.clearTimer(this.idleTimer);
    if (this.maxTimer !== null) this.deps.clearTimer(this.maxTimer);
    this.idleTimer = null;
    this.maxTimer = null;
  }

  private setStatus(status: SaveStatus, message?: string): void {
    this.status = status;
    this.deps.onStatus(status, message);
  }

  private fail(err: unknown): void {
    this.dirty = true; // the next change, blur or close tries again
    this.setStatus('failed', err instanceof Error ? err.message : String(err));
  }

  private async saveOnce(): Promise<void> {
    const doc = this.deps.getDoc();
    if (doc === null) return;
    this.dirty = false; // anything typed from here on sets it again
    const inputs = this.inputs(doc);
    let diff = diffBlocks(this.base, inputs);
    if (isEmpty(diff)) {
      this.setStatus(this.dirty ? 'unsaved' : 'saved');
      return;
    }
    this.setStatus('saving');
    let answer = await this.deps.save({ pageId: this.pageId, baseRevision: this.revision, upserts: diff.upserts, deletes: diff.deletes });
    if (!answer.ok && answer.code === 'stale') {
      // An event was missed. Take the stored page, keep our own version of what we changed,
      // and save once more on top of it.
      diff = await this.reconcile({ inputs, diff });
      if (isEmpty(diff)) {
        this.setStatus(this.dirty ? 'unsaved' : 'saved');
        return;
      }
      answer = await this.deps.save({ pageId: this.pageId, baseRevision: this.revision, upserts: diff.upserts, deletes: diff.deletes });
    }
    if (!answer.ok) {
      this.dirty = true;
      this.setStatus('failed', answer.message);
      return;
    }
    this.revision = answer.revision;
    for (const u of diff.upserts) {
      const print = fingerprint(u);
      this.base.set(u.id, print);
      this.raw.set(u.id, print);
      this.positions.set(u.id, u.position);
    }
    for (const id of diff.deletes) {
      this.base.delete(id);
      this.raw.delete(id);
      this.positions.delete(id);
    }
    this.setStatus(this.dirty ? 'unsaved' : 'saved');
  }

  /**
   * Brings the editor and the bookkeeping up to the stored page, keeping our own unsaved changes.
   * `sent` is the save that came back stale (null when called for an event). Returns what is
   * still to be saved on top of the stored page.
   */
  private async reconcile(sent: { inputs: BlockInput[]; diff: Diff } | null): Promise<Diff> {
    const stored = await this.deps.fetchPage();
    // Known before the editor is touched: the editor asks knowsSubPage() while blocks are put in.
    for (const b of stored.blocks) if (b.type === 'child_page' || b.type === 'child_database') this.subPages.add(b.id);
    const doc = this.deps.getDoc();
    const current = doc !== null ? this.inputs(doc) : (sent?.inputs ?? []);
    const mine = doc !== null ? diffBlocks(this.base, current) : (sent?.diff ?? { upserts: [], deletes: [] });
    const mineUp = new Set(mine.upserts.map((u) => u.id));
    const mineDel = new Set(mine.deletes);
    const inDoc = new Map(current.map((c) => [c.id, c]));
    const storedById = new Map(stored.blocks.map((b) => [b.id, b]));

    if (doc !== null) {
      const ops: RemoteOp[] = [];
      const placed = new Set<string>(inDoc.keys());

      // 1. Blocks added outside (a sub-page block from the sidebar, for one): put them in.
      const insertFrom = (siblings: EditorBlock[], parentId: string | null): void => {
        let afterId: string | null = null;
        for (const block of siblings) {
          if (placed.has(block.id)) {
            afterId = block.id;
            insertFrom(block.children ?? [], block.id);
          } else if (!mineDel.has(block.id) && (parentId === null || placed.has(parentId))) {
            ops.push({ kind: 'insert', block, parentId, afterId });
            const mark = (b: EditorBlock): void => {
              placed.add(b.id);
              for (const child of b.children ?? []) mark(child);
            };
            mark(block);
            afterId = block.id;
          }
        }
      };
      insertFrom(toEditorBlocks(stored.blocks).blocks, null);

      // 2. Blocks removed outside: take them out, unless we changed them or something inside them.
      const childrenOf = new Map<string, string[]>();
      for (const c of current) {
        if (c.parentBlockId === null) continue;
        const list = childrenOf.get(c.parentBlockId);
        if (list) list.push(c.id);
        else childrenOf.set(c.parentBlockId, [c.id]);
      }
      const holdsMine = (id: string): boolean => mineUp.has(id) || (childrenOf.get(id) ?? []).some(holdsMine);
      for (const c of current) {
        if (storedById.has(c.id) || !this.raw.has(c.id) || holdsMine(c.id)) continue;
        if (c.parentBlockId !== null && !storedById.has(c.parentBlockId) && this.raw.has(c.parentBlockId) && !holdsMine(c.parentBlockId)) continue; // goes with its parent
        ops.push({ kind: 'remove', id: c.id });
      }

      // 3. Blocks changed outside that we did not touch: take the stored text and settings.
      for (const b of stored.blocks) {
        if (!inDoc.has(b.id) || mineUp.has(b.id)) continue;
        const before = this.raw.get(b.id);
        if (before === undefined || before === storedFingerprint(b)) continue;
        const [fresh] = toEditorBlocks([{ ...b, parentBlockId: null }]).blocks;
        if (fresh) ops.push({ kind: 'update', block: fresh });
      }

      if (ops.length > 0) this.deps.applyRemote(ops);
    }

    this.revision = stored.revision;
    this.adopt(stored.blocks, { up: mineUp, del: mineDel });
    const after = this.deps.getDoc();
    if (after !== null) return diffBlocks(this.base, this.inputs(after));
    // The editor is gone: resend what was on its way, on top of the stored page.
    return { upserts: mine.upserts, deletes: mine.deletes.filter((id) => storedById.has(id)) };
  }

  /**
   * Takes `stored` as the new saved copy. Blocks we have not changed are recorded in the
   * editor's own form (so only real edits show up as differences later). `mine` lists our
   * unsaved changes: those keep differing from the saved copy, so the next save sends them.
   */
  private adopt(stored: Block[], mine: { up: ReadonlySet<string>; del: ReadonlySet<string> } | null): void {
    const oldBase = this.base;
    this.raw = new Map(stored.map((b) => [b.id, storedFingerprint(b)]));
    this.positions = new Map(stored.map((b) => [b.id, b.position]));
    for (const b of stored) if (b.type === 'child_page' || b.type === 'child_database') this.subPages.add(b.id);
    this.base = new Map();
    const doc = this.deps.getDoc();
    const inDoc = new Set<string>();
    if (doc !== null) {
      for (const input of this.inputs(doc)) {
        inDoc.add(input.id);
        if (!this.raw.has(input.id)) continue; // not stored: stays new, the next save sends it
        if (mine?.up.has(input.id)) this.base.set(input.id, oldBase.get(input.id) ?? this.raw.get(input.id)!);
        else this.base.set(input.id, fingerprint(input));
      }
    }
    // Stored blocks the editor does not hold: ours to delete if we deleted them; otherwise they
    // are blocks the editor cannot show, which stay out of every save.
    if (mine) for (const id of mine.del) if (this.raw.has(id) && !inDoc.has(id)) this.base.set(id, this.raw.get(id)!);
  }
}
