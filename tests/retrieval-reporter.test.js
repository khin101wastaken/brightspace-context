import test from 'node:test';
import assert from 'node:assert/strict';
import { COMPANION_URL, companionStatus, createRetrievalReporter, createChromeRetrievalControl } from '../extension/companion-client.js';

const deferred = () => {
  let resolve;
  return { promise: new Promise(r => { resolve = r; }), resolve };
};

test('Chrome confirms only after verification and ignores a retired control socket', async () => {
  const sockets = [];
  class Socket {
    readyState = 1;
    sent = [];
    constructor(url) { this.url = url; sockets.push(this); }
    send(raw) { this.sent.push(JSON.parse(raw)); }
    close() { this.readyState = 3; }
    receive(message) { return this.onmessage({ data: JSON.stringify(message) }); }
  }
  const saved = deferred();
  const control = createChromeRetrievalControl(async enabled => {
    if (enabled) throw new Error('Storage failed');
    return saved.promise;
  }, Socket);
  const command = { type: 'retrieval-change', id: '12345678-1234-1234-1234-123456789012', enabled: false };
  control.connect('synthetic-token');
  const socket = sockets[0];
  assert.equal(socket.url, 'ws://127.0.0.1:47653/v1/retrieval-control');
  socket.onopen();
  await socket.receive(command);
  assert.deepEqual(socket.sent, [{ type: 'authenticate', token: 'synthetic-token' }]);
  await socket.receive({ type: 'ready' });
  await socket.receive({ type: 'ping' });
  assert.deepEqual(socket.sent.at(-1), { type: 'pong' });
  const pending = socket.receive(command);
  assert.equal(socket.sent.length, 2);
  saved.resolve(false);
  await pending;
  assert.deepEqual(socket.sent.at(-1), { type: 'retrieval-result', id: command.id, enabled: false });
  await socket.receive({ ...command, enabled: true });
  assert.equal(socket.sent.at(-1).enabled, null);
  const stale = socket.receive(command);
  control.connect('replacement');
  await stale;
  assert.equal(socket.sent.length, 4);
  control.close();
});

test('posts enabled and paused states with expected request options', async () => {
  const calls = [];
  let state = { token: 'tok-1', enabled: true };
  const report = createRetrievalReporter(() => state, async (url, init) => {
    calls.push({ url, init });
    return Response.json({ ok: true });
  });
  await report();
  state = { token: 'tok-2', enabled: false };
  await report();
  assert.equal(calls.length, 2);
  for (const [i, [token, enabled]] of [['tok-1', true], ['tok-2', false]].entries()) {
    const { url, init } = calls[i];
    assert.equal(url, `${COMPANION_URL}/v1/retrieval-state`);
    assert.equal(init.method, 'POST');
    assert.deepEqual(init.headers, { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` });
    assert.equal(init.body, JSON.stringify({ enabled }));
    assert.equal(init.redirect, 'error');
    assert.ok(init.signal instanceof AbortSignal);
    assert.equal(init.signal.aborted, false);
  }
  let statusInit;
  await companionStatus('tok-1', async (_url, init) => { statusInit = init; return Response.json({ ok: true }); });
  assert.equal('redirect' in statusInit, false);
});

test('skips fetch for invalid settings', async () => {
  let fetches = 0;
  const invalid = [undefined, null, {}, { enabled: true }, { token: 123, enabled: true }, { token: '', enabled: true }, { token: '   ', enabled: false }, { token: 'tok', enabled: 'true' }, { token: 'tok', enabled: 1 }, { token: 'tok', enabled: null }, { token: 'tok' }];
  for (const value of invalid) {
    await createRetrievalReporter(async () => value, async () => { fetches += 1; return Response.json({ ok: true }); })();
  }
  assert.equal(fetches, 0);
});

test('resolves on settings, network, redirect, 404, and non-JSON failures and recovers', async () => {
  const valid = async () => ({ token: 'tok', enabled: true });
  const outcomes = [() => { throw new Error('sync'); }, async () => { throw new Error('async'); }, valid, valid, valid, valid, async () => ({ token: 'tok', enabled: false })];
  const responses = [
    () => { throw new TypeError('network down'); },
    async () => { throw new TypeError('redirect blocked'); },
    async () => Response.json({ error: 'Not found' }, { status: 404 }),
    async () => new Response('not json', { status: 200 }),
    async () => Response.json({ ok: true }),
  ];
  let step = 0, fetchCount = 0, lastBody;
  const report = createRetrievalReporter(() => outcomes[step++](), (_url, init) => {
    lastBody = init.body;
    return responses[fetchCount++]();
  });
  for (let i = 0; i < outcomes.length; i += 1) await report();
  assert.deepEqual([step, fetchCount, lastBody], [outcomes.length, responses.length, JSON.stringify({ enabled: false })]);
});

test('serializes reads and coalesces overlapping calls into one trailing read', async () => {
  const reads = [deferred(), deferred(), deferred()], fetches = [deferred(), deferred(), deferred()];
  const readStarted = [deferred(), deferred(), deferred()], fetchStarted = [deferred(), deferred(), deferred()];
  const events = [];
  let readIndex = 0, fetchIndex = 0;
  const report = createRetrievalReporter(
    () => { const idx = readIndex++; events.push(`read:${idx}`); readStarted[idx].resolve(); return reads[idx].promise; },
    (_url, init) => { const idx = fetchIndex++; events.push(`fetch:${idx}:${JSON.parse(init.body).enabled}`); fetchStarted[idx].resolve(); return fetches[idx].promise; },
  );
  const p1 = report(), p2 = report();
  assert.equal(p2, p1);
  assert.deepEqual(events, ['read:0']);
  reads[0].resolve({ token: 'tok', enabled: true });
  await fetchStarted[0].promise;
  assert.equal(report(), p1);
  fetches[0].resolve(Response.json({ ok: true }));
  await readStarted[1].promise;
  assert.deepEqual(events, ['read:0', 'fetch:0:true', 'read:1']);
  reads[1].resolve({ token: 'tok', enabled: false });
  await fetchStarted[1].promise;
  fetches[1].resolve(Response.json({ ok: true }));
  await p1;
  assert.deepEqual([readIndex, fetchIndex], [2, 2]);
  const p4 = report();
  assert.notEqual(p4, p1);
  reads[2].resolve({ token: 'tok', enabled: true });
  await fetchStarted[2].promise;
  fetches[2].resolve(Response.json({ ok: true }));
  await p4;
  assert.deepEqual(events, ['read:0', 'fetch:0:true', 'read:1', 'fetch:1:false', 'read:2', 'fetch:2:true']);
});
