import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import { createRetrievalReader } from '../packaging/desktop/retrieval-reader.mjs';

const EVENTS = ['message', 'disconnect', 'error', 'exit', 'close'];

const makeChild = (sendImpl) => {
  const child = new EventEmitter();
  child.connected = true;
  child.sent = [];
  child.send = (message, callback) => {
    child.sent.push(message);
    sendImpl?.(message, callback, child);
  };
  return child;
};

const assertClean = (child) => {
  for (const event of EVENTS) assert.equal(child.listenerCount(event), 0, event);
};

const assertListening = (child) => {
  for (const event of EVENTS) assert.equal(child.listenerCount(event), 1, event);
};

const withTimerSpy = async (fn) => {
  const realSet = globalThis.setTimeout;
  const realClear = globalThis.clearTimeout;
  const scheduled = [];
  const cleared = new Set();
  globalThis.setTimeout = (...args) => {
    const timer = realSet(...args);
    scheduled.push(timer);
    return timer;
  };
  globalThis.clearTimeout = (timer) => {
    cleared.add(timer);
    return realClear(timer);
  };
  try {
    await fn({ scheduled, cleared });
  } finally {
    globalThis.setTimeout = realSet;
    globalThis.clearTimeout = realClear;
    for (const timer of scheduled) if (!cleared.has(timer)) realClear(timer);
  }
};

const assertSettledTimers = ({ scheduled, cleared }, expected) => {
  assert.equal(scheduled.length, expected);
  assert.ok(cleared.has(scheduled[expected - 1]));
};

for (const event of ['exit', 'close']) {
  test(`${event} settles coalesced pending reads promptly, clears timers, cleans listeners, ignores late replies, and recovers`, async () => {
    await withTimerSpy(async (timers) => {
      const child = makeChild();
      const read = createRetrievalReader(child, 60_000);
      const start = Date.now();
      const [first, second] = [read(), read()];
      assert.equal(first, second);
      assert.equal(child.sent.length, 1);
      assertListening(child);
      queueMicrotask(() => child.emit(event, 1));
      assert.deepEqual(await Promise.all([first, second]), [null, null]);
      assert.ok(Date.now() - start < 1000);
      assertSettledTimers(timers, 1);
      assertClean(child);

      child.emit('message', { id: child.sent[0].id, enabled: true });
      const retry = read();
      assert.equal(child.sent[1].id, child.sent[0].id + 1);
      child.emit('message', { id: child.sent[0].id, enabled: true });
      child.emit('message', { id: child.sent[1].id, enabled: false });
      assert.strictEqual(await retry, false);
      assertSettledTimers(timers, 2);
      assertClean(child);
    });
  });

  test(`${event} settles pending writes promptly, clears timers, cleans listeners, ignores late replies, and recovers`, async () => {
    await withTimerSpy(async (timers) => {
      const child = makeChild((message, _, emitter) => {
        if (message.id === 1) queueMicrotask(() => emitter.emit(event, 0));
      });
      const read = createRetrievalReader(child, 60_000);
      const start = Date.now();
      const pending = read(true);
      assert.deepEqual(child.sent[0], { action: 'retrieval-change', id: 1, enabled: true });
      assertListening(child);
      assert.strictEqual(await pending, null);
      assert.ok(Date.now() - start < 1000);
      assertSettledTimers(timers, 1);
      assertClean(child);

      child.emit('message', { id: 1, enabled: true });
      const retry = read(false);
      assert.deepEqual(child.sent[1], { action: 'retrieval-change', id: 2, enabled: false });
      child.emit('message', { id: 1, enabled: true });
      child.emit('message', { id: 2, enabled: false });
      assert.strictEqual(await retry, false);
      assertSettledTimers(timers, 2);
      assertClean(child);
    });
  });

  test(`synchronous ${event} during send cleans up immediately and allows recovery`, async () => {
    await withTimerSpy(async (timers) => {
      const child = makeChild((message, _, emitter) => {
        if (message.id === 1) emitter.emit(event, 1);
        else queueMicrotask(() => emitter.emit('message', { id: message.id, enabled: true }));
      });
      const read = createRetrievalReader(child, 60_000);
      assert.strictEqual(await read(true), null);
      assertSettledTimers(timers, 1);
      assertClean(child);
      child.emit('message', { id: 1, enabled: true });
      assert.strictEqual(await read(true), true);
      assertSettledTimers(timers, 2);
      assertClean(child);
    });
  });
}
