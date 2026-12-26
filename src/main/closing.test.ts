import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createCloser } from './closing.ts';

function setup() {
  const win = {};
  const log: string[] = [];
  let timer: (() => void) | null = null;
  let choose: (close: boolean) => void = () => undefined;
  let round = 0;
  const closer = createCloser<object>({
    save: (_w, r) => {
      round = r;
      log.push('save');
    },
    ask: (_w, late, signal) => {
      log.push(late ? 'ask late' : 'ask failed');
      return new Promise((resolve) => {
        choose = resolve;
        signal.addEventListener('abort', () => {
          log.push('question gone');
          resolve(false);
        });
      });
    },
    close: () => log.push('close'),
    setTimer: (fn) => {
      timer = fn;
      return fn;
    },
    clearTimer: (h) => {
      if (h === timer) timer = null;
    },
    waitMs: 1,
  });
  const settle = (): Promise<void> => new Promise((r) => setImmediate(r));
  return { win, log, closer, settle, fire: () => timer?.(), choose: (c: boolean) => choose(c), round: () => round, hasTimer: () => timer !== null };
}

test('everything saved: the window closes, once', () => {
  const s = setup();
  assert.equal(s.closer.request(s.win), false);
  assert.equal(s.closer.request(s.win), false, 'a second click on the X changes nothing');
  s.closer.answer(s.win, s.round(), true);
  s.closer.answer(s.win, s.round(), true);
  assert.deepEqual(s.log, ['save', 'close']);
  assert.equal(s.closer.request(s.win), true);
  assert.equal(s.hasTimer(), false);
});

test('could not save: asked once; keep open, then close again and close anyway', async () => {
  const s = setup();
  s.closer.request(s.win);
  s.closer.answer(s.win, s.round(), false);
  s.closer.answer(s.win, s.round(), false);
  assert.deepEqual(s.log, ['save', 'ask failed']);
  s.choose(false);
  await s.settle();
  assert.equal(s.closer.request(s.win), false);
  s.closer.answer(s.win, s.round(), false);
  s.choose(true);
  await s.settle();
  assert.deepEqual(s.log.filter((x) => x !== 'question gone'), ['save', 'ask failed', 'save', 'ask failed', 'close']);
});

test('slow save: the question goes away by itself when the save arrives', async () => {
  const s = setup();
  s.closer.request(s.win);
  s.fire();
  s.closer.answer(s.win, s.round(), true);
  await s.settle();
  assert.deepEqual(s.log, ['save', 'ask late', 'question gone', 'close']);
});

test('slow save that then fails: no second question', async () => {
  const s = setup();
  s.closer.request(s.win);
  s.fire();
  s.closer.answer(s.win, s.round(), false);
  assert.deepEqual(s.log, ['save', 'ask late']);
  s.choose(false);
  await s.settle();
  assert.deepEqual(s.log, ['save', 'ask late']);
});

test('the answer to an earlier close does not close the window during the next one', async () => {
  const s = setup();
  s.closer.request(s.win);
  const first = s.round();
  s.fire();
  s.choose(false);
  await s.settle();
  s.closer.answer(s.win, first, true); // kept open: ignored
  s.closer.request(s.win);
  s.closer.answer(s.win, first, true);
  assert.deepEqual(s.log, ['save', 'ask late', 'save']);
  s.closer.answer(s.win, s.round(), true);
  assert.deepEqual(s.log, ['save', 'ask late', 'save', 'close']);
});

test('a window that lives on after a restore saves again at its next close', () => {
  const s = setup();
  s.closer.force(s.win);
  s.closer.reset(s.win);
  assert.equal(s.closer.request(s.win), false);
  assert.deepEqual(s.log, ['close', 'save']);
});
