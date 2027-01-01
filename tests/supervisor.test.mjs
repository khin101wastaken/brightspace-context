import test from 'node:test';
import assert from 'node:assert/strict';
import { supervise } from '../orchestration/supervisor.mjs';

function makeIo(states, scripts = {}) {
  const calls = [];
  const cursors = new Map();
  const next = (kind, id) => {
    const key = `${id}:${kind}`;
    const i = cursors.get(key) ?? 0;
    cursors.set(key, i + 1);
    const list = scripts[id]?.[kind] ?? [''];
    const val = i < list.length ? list[i] : list[list.length - 1];
    if (val instanceof Error) throw val;
    return val;
  };
  const io = {
    async load(id) {
      calls.push(['load', id]);
      if (states[id] instanceof Error) throw states[id];
      return states[id];
    },
    async build(id, feedback) {
      calls.push(['build', id, feedback]);
      if (scripts[id]?.build instanceof Error) throw scripts[id].build;
    },
    async test(id) {
      calls.push(['test', id]);
      return next('test', id);
    },
    async review(id) {
      calls.push(['review', id]);
      return next('review', id);
    },
    async accept(id) {
      calls.push(['accept', id]);
      if (scripts[id]?.accept instanceof Error) throw scripts[id].accept;
    },
  };
  return { io, calls };
}

test('validates queue and io before loading any id', async () => {
  const badQueues = [null, [1, 0], [1, -2], [1, 1.5], [1, '2'], [1, 2, 1], [1, NaN], [1, Infinity]];
  for (const queue of badQueues) {
    const { io, calls } = makeIo({ 1: { done: false, exists: true, repairs: 0 } });
    await assert.rejects(() => supervise(queue, io));
    assert.deepEqual(calls, []);
  }
  const { io, calls } = makeIo({});
  await assert.rejects(() => supervise([1], { ...io, accept: null }), TypeError);
  assert.deepEqual(calls, []);
  await supervise([], io);
  assert.deepEqual(calls, []);
});

test('skips done items, builds missing candidates once, and runs sequentially', async () => {
  const { io, calls } = makeIo({
    1: { done: true, exists: false, repairs: 0 },
    2: { done: false, exists: false, repairs: 0 },
    3: { done: false, exists: true, repairs: 0 },
  });
  await supervise([1, 2, 3], io);
  assert.deepEqual(calls, [
    ['load', 1],
    ['load', 2], ['build', 2, ''], ['test', 2], ['review', 2], ['accept', 2],
    ['load', 3], ['test', 3], ['review', 3], ['accept', 3],
  ]);
});

test('repairs test failure without calling review until tests pass', async () => {
  const { io, calls } = makeIo(
    { 1: { done: false, exists: false, repairs: 0 } },
    { 1: { test: ['test fail', ''], review: [''] } },
  );
  await supervise([1], io);
  assert.deepEqual(calls, [
    ['load', 1], ['build', 1, ''], ['test', 1],
    ['build', 1, 'test fail'], ['test', 1], ['review', 1], ['accept', 1],
  ]);
});

test('repairs review feedback and retests before accepting', async () => {
  const { io, calls } = makeIo(
    { 1: { done: false, exists: true, repairs: 0 } },
    { 1: { test: ['', ''], review: ['fix style', ''] } },
  );
  await supervise([1], io);
  assert.deepEqual(calls, [
    ['load', 1], ['test', 1], ['review', 1],
    ['build', 1, 'fix style'], ['test', 1], ['review', 1], ['accept', 1],
  ]);
});

test('allows 2 total correction builds across test and review feedback', async () => {
  const { io, calls } = makeIo(
    { 1: { done: false, exists: false, repairs: 0 } },
    { 1: { test: ['t1', '', ''], review: ['r1', ''] } },
  );
  await supervise([1], io);
  assert.deepEqual(calls, [
    ['load', 1], ['build', 1, ''], ['test', 1],
    ['build', 1, 't1'], ['test', 1], ['review', 1],
    ['build', 1, 'r1'], ['test', 1], ['review', 1], ['accept', 1],
  ]);
});

test('enforces repair limit including prior repairs', async () => {
  const fromZero = makeIo(
    { 1: { done: false, exists: true, repairs: 0 } },
    { 1: { test: ['f1', 'f2', 'f3'] } },
  );
  await assert.rejects(() => supervise([1], fromZero.io), /limit/i);
  assert.deepEqual(fromZero.calls, [
    ['load', 1], ['test', 1], ['build', 1, 'f1'], ['test', 1], ['build', 1, 'f2'], ['test', 1],
  ]);

  const fromOne = makeIo(
    { 1: { done: false, exists: true, repairs: 1 } },
    { 1: { test: ['', ''], review: ['r1', 'r2'] } },
  );
  await assert.rejects(() => supervise([1], fromOne.io), /limit/i);
  assert.deepEqual(fromOne.calls, [
    ['load', 1], ['test', 1], ['review', 1], ['build', 1, 'r1'], ['test', 1], ['review', 1],
  ]);

  const atLimitPass = makeIo({ 1: { done: false, exists: true, repairs: 2 } });
  await supervise([1], atLimitPass.io);
  assert.deepEqual(atLimitPass.calls, [['load', 1], ['test', 1], ['review', 1], ['accept', 1]]);

  const atLimitFail = makeIo(
    { 1: { done: false, exists: true, repairs: 2 } },
    { 1: { test: ['still failing'] } },
  );
  await assert.rejects(() => supervise([1], atLimitFail.io), /limit/i);
  assert.deepEqual(atLimitFail.calls, [['load', 1], ['test', 1]]);
});

test('throws on malformed state or feedback', async () => {
  const badState = makeIo({ 1: { done: false, exists: true, repairs: -1 } });
  await assert.rejects(() => supervise([1], badState.io), TypeError);
  for (const bad of [null, undefined, 42, '   ']) {
    const t = makeIo({ 1: { done: false, exists: true, repairs: 0 } }, { 1: { test: [bad] } });
    await assert.rejects(() => supervise([1], t.io));
    assert.deepEqual(t.calls, [['load', 1], ['test', 1]]);
  }
  for (const bad of [false, {}, '\t\n']) {
    const r = makeIo({ 1: { done: false, exists: true, repairs: 0 } }, { 1: { test: [''], review: [bad] } });
    await assert.rejects(() => supervise([1], r.io));
    assert.deepEqual(r.calls, [['load', 1], ['test', 1], ['review', 1]]);
  }
});

test('never retries thrown errors from io callbacks', async () => {
  const err = new Error('boom');
  const cases = [
    [makeIo({ 1: err }), [['load', 1]]],
    [makeIo({ 1: { done: false, exists: false, repairs: 0 } }, { 1: { build: err } }), [['load', 1], ['build', 1, '']]],
    [makeIo({ 1: { done: false, exists: true, repairs: 0 } }, { 1: { test: [err] } }), [['load', 1], ['test', 1]]],
    [makeIo({ 1: { done: false, exists: true, repairs: 0 } }, { 1: { test: [''], review: [err] } }), [['load', 1], ['test', 1], ['review', 1]]],
    [makeIo({ 1: { done: false, exists: true, repairs: 0 } }, { 1: { accept: err } }), [['load', 1], ['test', 1], ['review', 1], ['accept', 1]]],
  ];
  for (const [{ io, calls }, expected] of cases) {
    await assert.rejects(() => supervise([1], io), (e) => e === err);
    assert.deepEqual(calls, expected);
  }
});
