// The autosave rules, run against the REAL data layer on an in-memory database, with a
// stand-in for the editor (a plain tree of blocks) and a clock the test moves by hand.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Autosave, IDLE_MS, MAX_WAIT_MS } from './autosave.ts';
import type { AutosaveDeps, RemoteOp, SaveAnswer, SaveRequest, SaveStatus } from './autosave.ts';
import { toEditorBlocks } from './adapter.ts';
import type { EditorBlock } from './adapter.ts';
import { createCommands } from '../../../data/commands.ts';
import type { Commands } from '../../../data/commands.ts';
import type { Ctx } from '../../../data/context.ts';
import { openDatabase } from '../../../data/db.ts';
import { isDataError } from '../../../data/errors.ts';
import { uuidv7 } from '../../../data/ids.ts';

const DEFAULTS = { textColor: 'default', backgroundColor: 'default', textAlignment: 'left' };

/** What BlockNote does to a loaded document: fills in default props and keeps an empty paragraph at the end. */
function normalise(blocks: EditorBlock[]): EditorBlock[] {
  return blocks.map((b) => (b.type === 'childPage' ? { ...b, children: [] } : { ...b, props: { ...DEFAULTS, ...b.props }, children: normalise(b.children ?? []) }));
}

class FakeEditor {
  doc: EditorBlock[] = [];
  gone = false;
  applied: RemoteOp[] = [];

  load(blocks: EditorBlock[]): void {
    this.doc = normalise(blocks);
    this.trail();
  }
  private trail(): void {
    const last = this.doc[this.doc.length - 1];
    const empty = last && last.type === 'paragraph' && Array.isArray(last.content) && last.content.length === 0;
    if (!empty) this.doc.push({ id: uuidv7(), type: 'paragraph', props: { ...DEFAULTS }, content: [], children: [] });
  }
  private find(id: string, list: EditorBlock[] = this.doc): { list: EditorBlock[]; index: number } | null {
    for (let i = 0; i < list.length; i += 1) {
      if (list[i]!.id === id) return { list, index: i };
      const inner = this.find(id, list[i]!.children ?? []);
      if (inner) return inner;
    }
    return null;
  }
  block(id: string): EditorBlock {
    const at = this.find(id);
    assert.ok(at, `block ${id} is in the editor`);
    return at.list[at.index]!;
  }
  has(id: string): boolean {
    return this.find(id) !== null;
  }
  /** Types into the empty paragraph at the end (the editor then adds a new empty one). Returns the block id. */
  typeNew(text: string): string {
    const last = this.doc[this.doc.length - 1]!;
    last.content = [{ type: 'text', text, styles: {} }];
    this.trail();
    return last.id;
  }
  setText(id: string, text: string): void {
    this.block(id).content = [{ type: 'text', text, styles: {} }];
  }
  text(id: string): string {
    return ((this.block(id).content as { text: string }[]) ?? []).map((n) => n.text).join('');
  }
  insertAfter(afterId: string, text: string): string {
    const at = this.find(afterId)!;
    const id = uuidv7();
    at.list.splice(at.index + 1, 0, { id, type: 'paragraph', props: { ...DEFAULTS }, content: [{ type: 'text', text, styles: {} }], children: [] });
    return id;
  }
  remove(id: string): EditorBlock {
    const at = this.find(id)!;
    const [gone] = at.list.splice(at.index, 1);
    this.trail();
    return gone!;
  }
  apply(ops: RemoteOp[]): void {
    this.applied.push(...ops);
    for (const op of ops) {
      if (op.kind === 'remove') {
        if (this.has(op.id)) this.remove(op.id);
      } else if (op.kind === 'update') {
        const b = this.block(op.block.id);
        b.type = op.block.type;
        b.props = normalise([op.block])[0]!.props;
        b.content = op.block.content;
      } else {
        const list = op.parentId === null ? this.doc : (this.block(op.parentId).children ??= []);
        const index = op.afterId === null ? 0 : list.findIndex((b) => b.id === op.afterId) + 1;
        list.splice(index, 0, normalise([op.block])[0]!);
      }
    }
    this.trail();
  }
}

class Clock {
  now = 0;
  private timers: { at: number; fn: () => void; id: number }[] = [];
  private next = 1;
  set = (fn: () => void, ms: number): unknown => {
    const id = this.next++;
    this.timers.push({ at: this.now + ms, fn, id });
    return id;
  };
  clear = (handle: unknown): void => {
    this.timers = this.timers.filter((t) => t.id !== handle);
  };
  /** Moves time forward, running due timers in order, and lets pending promises settle after each. */
  async advance(ms: number): Promise<void> {
    const end = this.now + ms;
    for (;;) {
      const due = this.timers.filter((t) => t.at <= end).sort((a, b) => a.at - b.at)[0];
      if (!due) break;
      this.timers = this.timers.filter((t) => t !== due);
      this.now = due.at;
      due.fn();
      await settle();
    }
    this.now = end;
    await settle();
  }
}

async function settle(): Promise<void> {
  for (let i = 0; i < 20; i += 1) await Promise.resolve();
}

interface Rig {
  commands: Commands;
  pageId: string;
  editor: FakeEditor;
  clock: Clock;
  saves: SaveRequest[];
  answers: SaveAnswer[];
  statuses: { status: SaveStatus; message?: string }[];
  autosave: Autosave;
  /** Replace to change how a save reaches the data layer (to break it, or delay it). */
  hooks: { save: (req: SaveRequest) => Promise<SaveAnswer> };
  realSave: (req: SaveRequest) => Promise<SaveAnswer>;
  storedTexts(): string[];
}

function rig(seed: string[] = []): Rig {
  const ctx: Ctx = { db: openDatabase(':memory:'), now: () => new Date(), dataDir: null };
  const commands = createCommands(ctx);
  const page = commands['page.create']({ parentId: null, title: 'Test page' }).page;
  const pageId = page.id;
  if (seed.length > 0) {
    const keys = ['a0', 'a1', 'a2', 'a3', 'a4', 'a5', 'a6', 'a7', 'a8', 'a9'];
    commands['blocks.save']({
      pageId,
      baseRevision: page.revision,
      // stored the way an older writer might have: no default props at all
      upserts: seed.map((t, i) => ({ id: uuidv7(), parentBlockId: null, type: 'paragraph' as const, props: {}, content: [{ type: 'text' as const, text: t }], position: keys[i]! })),
      deletes: [],
    });
  }
  const loaded = commands['page.get']({ pageId });
  const editor = new FakeEditor();
  editor.load(toEditorBlocks(loaded.blocks).blocks);
  const clock = new Clock();
  const saves: SaveRequest[] = [];
  const answers: SaveAnswer[] = [];
  const statuses: { status: SaveStatus; message?: string }[] = [];
  const realSave = async (req: SaveRequest): Promise<SaveAnswer> => {
    try {
      return { ok: true, revision: commands['blocks.save'](req).revision };
    } catch (err) {
      if (isDataError(err)) return { ok: false, code: err.code, message: err.message };
      throw err;
    }
  };
  const hooks = { save: realSave };
  const deps: AutosaveDeps = {
    getDoc: () => (editor.gone ? null : editor.doc),
    save: async (req) => {
      saves.push(structuredClone(req));
      const answer = await hooks.save(req);
      answers.push(answer);
      return answer;
    },
    fetchPage: async () => {
      const got = commands['page.get']({ pageId });
      return { revision: got.revision, blocks: got.blocks };
    },
    applyRemote: (ops) => editor.apply(ops),
    onStatus: (status, message) => statuses.push(message === undefined ? { status } : { status, message }),
    setTimer: clock.set,
    clearTimer: clock.clear,
  };
  const autosave = new Autosave(pageId, loaded.revision, loaded.blocks, deps);
  const storedTexts = (): string[] =>
    commands['page.get']({ pageId }).blocks.map((b) => (b.type === 'child_page' ? `<sub-page ${b.refPageId}>` : (b.content as { text?: string }[]).map((n) => n.text ?? '').join('')));
  return { commands, pageId, editor, clock, saves, answers, statuses, autosave, hooks, realSave, storedTexts };
}

test('saves 500 ms after typing stops, not before', async () => {
  const r = rig();
  r.editor.typeNew('hello');
  r.autosave.noteChange();
  await r.clock.advance(IDLE_MS - 1);
  assert.equal(r.saves.length, 0);
  assert.equal(r.autosave.currentStatus, 'unsaved');
  await r.clock.advance(1);
  assert.equal(r.saves.length, 1);
  assert.equal(r.autosave.currentStatus, 'saved');
  assert.deepEqual(r.storedTexts(), ['hello']);
  // nothing more happens on its own
  await r.clock.advance(10_000);
  assert.equal(r.saves.length, 1);
});

test('while typing never stops, a save still goes out at least every 2 seconds', async () => {
  const r = rig();
  const id = r.editor.typeNew('');
  assert.ok(MAX_WAIT_MS <= 2000 && IDLE_MS === 500);
  const saveTimes: number[] = [];
  const real = r.hooks.save;
  r.hooks.save = async (req) => {
    saveTimes.push(r.clock.now);
    return real(req);
  };
  let typed = '';
  for (let ms = 0; ms < 10_000; ms += 100) {
    typed += 'x';
    r.editor.setText(id, typed); // a key every 100 ms: the 500 ms quiet time never comes
    r.autosave.noteChange();
    await r.clock.advance(100);
  }
  assert.ok(saveTimes.length >= 5, `saves at ${saveTimes.join(', ')}`);
  let last = 0;
  for (const t of saveTimes) {
    assert.ok(t - last <= 2000, `gap ${t - last} ms`);
    last = t;
  }
  // at every moment, what is stored is at most 2 seconds of typing behind
  assert.ok(10_000 - last <= 2000);
  await r.clock.advance(IDLE_MS);
  assert.deepEqual(r.storedTexts(), [typed]);
});

test('only changed blocks are sent', async () => {
  const r = rig(['one', 'two', 'three', 'four', 'five']);
  const ids = r.editor.doc.slice(0, 5).map((b) => b.id);

  // Opening a page changes nothing, although the editor's form of the blocks differs from storage.
  await r.autosave.flush();
  assert.equal(r.saves.length, 0);

  r.editor.setText(ids[2]!, 'three, edited');
  r.autosave.noteChange();
  await r.clock.advance(IDLE_MS);
  assert.equal(r.saves.length, 1);
  assert.deepEqual(r.saves[0]!.upserts.map((u) => u.id), [ids[2]]);
  assert.deepEqual(r.saves[0]!.deletes, []);

  const added = r.editor.insertAfter(ids[0]!, 'between one and two');
  r.autosave.noteChange();
  await r.clock.advance(IDLE_MS);
  assert.deepEqual(r.saves[1]!.upserts.map((u) => u.id), [added]);
  assert.deepEqual(r.saves[1]!.deletes, []);

  r.editor.remove(ids[3]!);
  r.autosave.noteChange();
  await r.clock.advance(IDLE_MS);
  assert.deepEqual(r.saves[2]!.upserts, []);
  assert.deepEqual(r.saves[2]!.deletes, [ids[3]]);

  assert.deepEqual(r.storedTexts(), ['one', 'between one and two', 'two', 'three, edited', 'five']);
  // a flush with nothing new sends nothing
  await r.autosave.flush();
  assert.equal(r.saves.length, 3);
  assert.ok(r.answers.every((a) => a.ok));
});

test('one save at a time, and typing during a save is saved by the next one', async () => {
  const r = rig();
  const id = r.editor.typeNew('first');
  let inFlight = 0;
  let most = 0;
  const release: (() => void)[] = [];
  r.hooks.save = async (req) => {
    inFlight += 1;
    most = Math.max(most, inFlight);
    await new Promise<void>((resolve) => release.push(resolve));
    inFlight -= 1;
    return r.realSave(req);
  };
  r.autosave.noteChange();
  const a = r.autosave.flush();
  await settle();
  r.editor.setText(id, 'first and more'); // typed while the save is on its way
  r.autosave.noteChange();
  const b = r.autosave.flush();
  const c = r.autosave.flush();
  await settle();
  assert.equal(release.length, 1, 'the second save waits for the first');
  assert.equal(r.autosave.currentStatus, 'saving');
  release.shift()!();
  await settle();
  release.shift()?.();
  await Promise.all([a, b, c]);
  assert.equal(most, 1);
  assert.deepEqual(r.storedTexts(), ['first and more']);
  assert.equal(r.autosave.currentStatus, 'saved');
});

test('stale: a sub-page added from outside and unsaved typing both survive', async () => {
  const r = rig(['kept']);
  const typedId = r.editor.typeNew('typed before the save');
  r.autosave.noteChange();
  // The sidebar adds a sub-page to this page; no event reaches the editor (it was missed).
  const sub = r.commands['page.create']({ parentId: r.pageId, title: 'Child' }).page;
  await r.clock.advance(IDLE_MS);

  assert.equal(r.saves.length, 2, 'the stale save and one retry');
  assert.deepEqual(r.answers.map((a) => (a.ok ? 'ok' : a.code)), ['stale', 'ok']);
  assert.deepEqual(r.saves[1]!.upserts.map((u) => u.id), [typedId]);
  assert.equal(r.autosave.currentStatus, 'saved');
  // the editor now shows the sub-page block, and the typed text is still there
  const subBlock = r.editor.doc.find((b) => b.type === 'childPage');
  assert.equal(subBlock?.props.pageId, sub.id);
  assert.equal(r.editor.text(typedId), 'typed before the save');
  const storedNow = r.storedTexts();
  assert.deepEqual([...storedNow].sort(), ['kept', 'typed before the save', `<sub-page ${sub.id}>`].sort());
  // and the sub-page block is not sent back or deleted by the next save
  r.editor.setText(typedId, 'typed more');
  r.autosave.noteChange();
  await r.clock.advance(IDLE_MS);
  assert.deepEqual(r.saves[2]!.upserts.map((u) => u.id), [typedId]);
  assert.deepEqual(r.saves[2]!.deletes, []);
});

test('page.changed event: the outside change is taken in, unsaved typing in other blocks is kept', async () => {
  const r = rig(['kept']);
  const keptId = r.editor.doc[0]!.id;
  r.editor.setText(keptId, 'kept, and edited but not saved yet');
  r.autosave.noteChange();
  const created = r.commands['page.create']({ parentId: r.pageId, title: 'Child' });
  const body = created.changes.bodies.find((b) => b.pageId === r.pageId)!;
  await r.autosave.remoteChanged(body.revision);

  assert.equal(r.saves.length, 0, 'taking in an event is not a save');
  assert.equal(r.autosave.currentRevision, body.revision);
  assert.ok(r.editor.doc.some((b) => b.type === 'childPage' && b.props.pageId === created.page.id));
  assert.equal(r.editor.text(keptId), 'kept, and edited but not saved yet');
  assert.deepEqual(r.editor.applied.map((op) => op.kind), ['insert']);

  await r.clock.advance(IDLE_MS);
  assert.deepEqual(r.answers.map((a) => (a.ok ? 'ok' : a.code)), ['ok'], 'no stale answer after the event');
  assert.deepEqual(r.saves[0]!.upserts.map((u) => u.id), [keptId]);
  assert.deepEqual(r.storedTexts(), ['kept, and edited but not saved yet', `<sub-page ${created.page.id}>`]);
  // an event for a revision we already have does nothing
  await r.autosave.remoteChanged(body.revision);
  assert.equal(r.editor.applied.length, 1);
});

test('a block changed outside is refreshed, unless we changed it too', async () => {
  const r = rig(['alpha', 'beta']);
  const [a, b] = r.editor.doc.slice(0, 2).map((x) => x.id) as [string, string];
  const now = r.commands['page.get']({ pageId: r.pageId });
  const outside = now.blocks.map((x) => ({ id: x.id, parentBlockId: null, type: x.type, props: x.props, content: [{ type: 'text' as const, text: x.id === a ? 'alpha (outside)' : 'beta (outside)' }], position: x.position }));
  r.editor.setText(b, 'beta (mine)');
  r.autosave.noteChange();
  const saved = r.commands['blocks.save']({ pageId: r.pageId, baseRevision: now.revision, upserts: outside, deletes: [] });
  await r.autosave.remoteChanged(saved.revision);
  assert.equal(r.editor.text(a), 'alpha (outside)');
  assert.equal(r.editor.text(b), 'beta (mine)');
  await r.clock.advance(IDLE_MS);
  assert.deepEqual(r.storedTexts(), ['alpha (outside)', 'beta (mine)']);
  assert.deepEqual(r.saves[0]!.upserts.map((u) => u.id), [b]);
});

test('if the retry fails too, the text stays in the editor and a later save writes it', async () => {
  const r = rig();
  const id = r.editor.typeNew('must not be lost');
  r.hooks.save = async () => ({ ok: false, code: 'stale', message: 'This page changed since it was loaded.' });
  r.autosave.noteChange();
  await r.clock.advance(IDLE_MS);
  assert.equal(r.saves.length, 2);
  assert.equal(r.autosave.currentStatus, 'failed');
  assert.equal(r.statuses.at(-1)!.message, 'This page changed since it was loaded.');
  assert.equal(r.editor.text(id), 'must not be lost');
  assert.deepEqual(r.storedTexts(), []);

  r.hooks.save = r.realSave; // the problem goes away
  r.editor.setText(id, 'must not be lost, and more');
  r.autosave.noteChange();
  await r.clock.advance(IDLE_MS);
  assert.equal(r.autosave.currentStatus, 'saved');
  assert.deepEqual(r.storedTexts(), ['must not be lost, and more']);
});

test('a save that throws is reported as failed and tried again by the next save', async () => {
  const r = rig();
  r.editor.typeNew('still here');
  r.hooks.save = async () => {
    throw new Error('the main process did not answer');
  };
  r.autosave.noteChange();
  await r.clock.advance(IDLE_MS);
  assert.equal(r.autosave.currentStatus, 'failed');
  r.hooks.save = r.realSave;
  await r.autosave.flush();
  assert.equal(r.autosave.currentStatus, 'saved');
  assert.deepEqual(r.storedTexts(), ['still here']);
});

test('the editor closing in the middle of a stale save does not lose the text', async () => {
  const r = rig();
  r.editor.typeNew('typed just before leaving the page');
  r.autosave.noteChange();
  r.commands['page.create']({ parentId: r.pageId, title: 'Child' }); // makes the save stale
  r.hooks.save = async (req) => {
    const answer = await r.realSave(req);
    r.editor.gone = true; // the page view unmounts while the save is on its way
    return answer;
  };
  await r.autosave.flush();
  assert.deepEqual(r.answers.map((a) => (a.ok ? 'ok' : a.code)), ['stale', 'ok']);
  assert.ok(r.storedTexts().includes('typed just before leaving the page'));
  assert.equal(r.storedTexts().length, 2);
});

test('deleting a sub-page block trashes the sub-page, and putting it back restores it', async () => {
  const r = rig(['text']);
  const sub = r.commands['page.create']({ parentId: r.pageId, title: 'Child' });
  await r.autosave.remoteChanged(sub.changes.bodies[0]!.revision);
  const block = r.editor.doc.find((b) => b.type === 'childPage')!;
  assert.ok(r.autosave.knowsSubPage(block.id));

  const removed = r.editor.remove(block.id);
  r.autosave.noteChange();
  await r.clock.advance(IDLE_MS);
  assert.deepEqual(r.saves[0]!.deletes, [block.id]);
  assert.notEqual(r.commands['page.get']({ pageId: sub.page.id }).page.trashedAt, null);
  assert.deepEqual(r.storedTexts(), ['text']);

  r.editor.doc.splice(1, 0, removed); // undo
  r.autosave.noteChange();
  await r.clock.advance(IDLE_MS);
  assert.ok(r.answers.every((a) => a.ok));
  assert.equal(r.commands['page.get']({ pageId: sub.page.id }).page.trashedAt, null);
  assert.deepEqual(r.storedTexts(), ['text', `<sub-page ${sub.page.id}>`]);
});

test('a pasted copy of a sub-page block is never sent, so it cannot break saving', async () => {
  const r = rig(['text']);
  const sub = r.commands['page.create']({ parentId: r.pageId, title: 'Child' });
  await r.autosave.remoteChanged(sub.changes.bodies[0]!.revision);
  const copyId = uuidv7();
  r.editor.doc.splice(0, 0, { id: copyId, type: 'childPage', props: { pageId: sub.page.id }, children: [] });
  assert.equal(r.autosave.knowsSubPage(copyId), false);
  const typed = r.editor.typeNew('typed after the paste');
  r.autosave.noteChange();
  await r.clock.advance(IDLE_MS);
  assert.ok(r.answers.every((a) => a.ok));
  assert.deepEqual(r.saves[0]!.upserts.map((u) => u.id), [typed]);
  assert.equal(r.storedTexts().filter((t) => t.startsWith('<sub-page')).length, 1);
});

test('dispose stops the timers', async () => {
  const r = rig();
  r.editor.typeNew('x');
  r.autosave.noteChange();
  r.autosave.dispose();
  await r.clock.advance(5000);
  assert.equal(r.saves.length, 0);
});
