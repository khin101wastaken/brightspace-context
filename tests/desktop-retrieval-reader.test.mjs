import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import { createRetrievalReader } from '../packaging/desktop/retrieval-reader.mjs';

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
  for (const event of ['message', 'disconnect', 'error']) assert.equal(child.listenerCount(event), 0);
};

test('reads true, false, null with extra fields, increasing ids, and falsy cb', async () => {
  const child = makeChild((_, cb) => cb(null));
  const read = createRetrievalReader(child);
  const expected = [true, false, null];
  for (let i = 0; i < expected.length; i += 1) {
    const pending = read();
    const sent = child.sent.at(-1);
    assert.deepEqual(sent, { action: 'retrieval-state', id: i + 1 });
    assert.ok(Number.isSafeInteger(sent.id) && sent.id > 0);
    child.emit('message', { id: sent.id, enabled: expected[i], extra: 'ignored' });
    assert.strictEqual(await pending, expected[i]);
    child.emit('message', { id: sent.id, enabled: !expected[i] });
    assertClean(child);
  }
});

test('ignores malformed and unrelated replies until valid match', async () => {
  const child = makeChild();
  const read = createRetrievalReader(child);
  const pending = read();
  const { id } = child.sent[0];
  for (const bad of [null, 'ready', [], { id: id + 1, enabled: true }, { id, enabled: 'true' }, { id, enabled: 1 }, { id }])
    child.emit('message', bad);
  child.emit('message', { id, enabled: true, extra: 42 });
  assert.strictEqual(await pending, true);
  assertClean(child);
});

test('coalesces concurrent calls and retries with fresh id after settle', async () => {
  const child = makeChild();
  const read = createRetrievalReader(child);
  const [first, second] = [read(), read()];
  assert.equal(first, second);
  assert.equal(child.sent.length, 1);
  child.emit('message', { id: child.sent[0].id, enabled: false });
  assert.deepEqual(await Promise.all([first, second]), [false, false]);
  assertClean(child);
  const retry = read();
  assert.notEqual(retry, first);
  assert.equal(child.sent[1].id, child.sent[0].id + 1);
  child.emit('message', { id: child.sent[1].id, enabled: true });
  assert.strictEqual(await retry, true);
  assertClean(child);
});

test('a write requires a matching reply and cannot reuse another operation', async () => {
  const child = makeChild();
  const read = createRetrievalReader(child);
  const pause = read(false);
  assert.deepEqual(child.sent, [{ action: 'retrieval-change', id: 1, enabled: false }]);
  assert.equal(await read(true), null);
  assert.equal(await read(), null);
  child.emit('message', { id: 1, enabled: true });
  assert.equal(await pause, null);
  const resume = read(true);
  child.emit('message', { id: 2, enabled: true });
  assert.equal(await resume, true);
  assert.equal(await read('false'), null);
  assertClean(child);
});

test('a late reply cannot fill a newer read after a timeout', async () => {
  const child = makeChild();
  const read = createRetrievalReader(child, 20);
  assert.equal(await read(), null);
  const next = read();
  child.emit('message', { id: child.sent[0].id, enabled: true });
  child.emit('message', { id: child.sent[1].id, enabled: false });
  assert.equal(await next, false);
  assertClean(child);
});

test('resolves null on timeout, disconnect, error, send failure, or bad child', async () => {
  const cases = [
    ['disconnected', () => Object.assign(makeChild(), { connected: false }), false],
    ['missing off', () => ({ connected: true, send() {}, on() {} }), false],
    ['timeout', () => makeChild(), true, (c) => c.emit('message', { id: 1, enabled: true })],
    ['disconnect', () => makeChild((_, __, c) => queueMicrotask(() => c.emit('disconnect'))), true],
    ['error', () => makeChild((_, __, c) => queueMicrotask(() => c.emit('error', Error('boom')))), true],
    ['send throw', () => makeChild((m, _, c) => { if (m.id === 1) throw Error('sync'); queueMicrotask(() => c.emit('message', { id: m.id, enabled: true })); }), true],
    ['send cb error', () => makeChild((_, cb) => cb(Error('async'))), true],
  ];
  for (const [name, create, sends, after] of cases) {
    const child = create();
    const read = createRetrievalReader(child, 20);
    assert.strictEqual(await read(), null, name);
    assert.equal(child.sent?.length ?? 0, sends ? 1 : 0, name);
    after?.(child);
    if (child instanceof EventEmitter) assertClean(child);
    if (name === 'send throw') { assert.strictEqual(await read(), true); assertClean(child); }
  }
});
