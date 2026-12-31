import test from 'node:test';
import assert from 'node:assert/strict';
import { createRetrievalControl } from '../companion/retrieval-control.js';

function makeSocket(sendImpl) {
  const sent = [];
  return { readyState: 1, sent, send: (raw, cb) => { sent.push(raw); sendImpl ? sendImpl(raw, cb) : cb?.(null); } };
}
const last = (s) => JSON.parse(s.sent.at(-1));
const reply = (id, enabled) => ({ type: 'retrieval-result', id, enabled });
const pending = async (p) => (await Promise.race([p, Promise.resolve('pending')])) === 'pending';

test('confirms true/false without optimistic success or duplicates', async () => {
  const c = createRetrievalControl(), s = makeSocket();
  c.attach(s);
  const p1 = c.request(true), m1 = last(s);
  assert.deepEqual([s.sent.length, m1.type, m1.enabled], [1, 'retrieval-change', true]);
  assert.match(m1.id, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
  assert.equal(await pending(p1), true);
  assert.equal(c.confirm(s, reply(m1.id, true)), true);
  assert.equal(await p1, true);
  assert.equal(c.confirm(s, reply(m1.id, true)), false);
  const p2 = c.request(false); assert.equal(last(s).enabled, false);
  assert.equal(c.confirm(s, reply(last(s).id, false)), true);
  assert.equal(await p2, false);
});

test('guards invalid state, overlap, and timeout with late reply', async () => {
  const c = createRetrievalControl({ timeoutMs: 40 }), s = makeSocket();
  assert.equal(await c.request(true), null);
  s.readyState = 3; c.attach(s);
  assert.equal(await c.request(true), null);
  s.readyState = 1;
  assert.equal(await c.request('true'), null);
  assert.equal(s.sent.length, 0);
  const p1 = c.request(true), id1 = last(s).id;
  assert.equal(await c.request(false), null);
  assert.equal(s.sent.length, 1);
  assert.equal(await p1, null);
  const p2 = c.request(false), id2 = last(s).id;
  assert.notEqual(id1, id2);
  assert.equal(c.confirm(s, reply(id1, true)), false);
  assert.equal(await pending(p2), true);
  assert.equal(c.confirm(s, reply(id2, false)), true);
  assert.equal(await p2, false);
});

test('handles detach, replacement, and malformed/mismatched replies', async () => {
  const c = createRetrievalControl(), s1 = makeSocket(), s2 = makeSocket();
  c.attach(s1);
  const p1 = c.request(true), id1 = last(s1).id;
  c.detach(s2); c.attach(s1);
  assert.equal(await pending(p1), true);
  c.detach(s1);
  assert.equal(await p1, null);
  assert.equal(c.confirm(s1, reply(id1, true)), false);
  c.attach(s1);
  const p2 = c.request(true), id2 = last(s1).id;
  c.attach(s2);
  assert.equal(await p2, null);
  assert.equal(c.confirm(s1, reply(id2, true)), false);
  const p3 = c.request(true), id3 = last(s2).id;
  for (const bad of [null, 'x', { type: 'other', id: id3, enabled: true }, reply('bad', true), reply(id3, 'yes')]) {
    assert.equal(c.confirm(s2, bad), false);
  }
  assert.equal(c.confirm(s1, reply(id3, true)), false);
  assert.equal(c.confirm(s2, reply(id3, null)), false);
  assert.equal(await p3, null);
  const p4 = c.request(true);
  assert.equal(c.confirm(s2, reply(last(s2).id, false)), false);
  assert.equal(await p4, null);
});

test('fails on send throw or callback error and recovers', async () => {
  const c = createRetrievalControl();
  let mode = 'throw';
  const s = makeSocket((_raw, cb) => {
    if (mode === 'throw') throw new Error('boom');
    cb(mode === 'error' ? new Error('send failed') : null);
  });
  c.attach(s);
  assert.equal(await c.request(true), null);
  mode = 'error';
  assert.equal(await c.request(true), null);
  mode = 'ok';
  const p = c.request(true);
  assert.equal(c.confirm(s, reply(last(s).id, true)), true);
  assert.equal(await p, true);
});
