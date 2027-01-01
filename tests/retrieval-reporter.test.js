import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { COMPANION_URL, companionStatus, createRetrievalReporter, createChromeRetrievalControl } from '../extension/companion-client.js';

const execFileAsync = promisify(execFile);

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

test('H13: background confirms verified resume promptly during a slow 5s worker reconnect', { timeout: 15000 }, async () => {
  const bgUrl = new URL('../extension/background.js', import.meta.url).href;
  const ctrlUrl = new URL('../companion/retrieval-control.js', import.meta.url).href;
  const script = `
    import assert from 'node:assert/strict';
    import { createRetrievalControl } from ${JSON.stringify(ctrlUrl)};

    const makeArea = () => {
      const store = new Map();
      return {
        store,
        async get(keys) {
          if (keys == null) return Object.fromEntries(store);
          const names = typeof keys === 'string' ? [keys] : Array.isArray(keys) ? keys : Object.keys(keys);
          return Object.fromEntries(names.filter(k => store.has(k)).map(k => [k, structuredClone(store.get(k))]));
        },
        async set(values) {
          for (const [k, v] of Object.entries(values)) store.set(k, structuredClone(v));
        },
        async remove(keys) {
          for (const k of Array.isArray(keys) ? keys : [keys]) store.delete(k);
        },
        setAccessLevel: async () => {},
      };
    };

    const local = makeArea();
    const session = makeArea();
    const token = 'a'.repeat(64);
    const credential = 'synthetic-credential';
    const storageKey = Buffer.alloc(32, 7).toString('base64');
    await local.set({ companionPairing: { credential }, automaticRetrieval: false });
    await session.set({ vaultSession: { token, storageKey, credential } });

    const listeners = { alarm: [], startup: [], installed: [], message: [], changed: [], downloads: [] };
    globalThis.chrome = {
      storage: {
        local,
        session,
        onChanged: { addListener: fn => listeners.changed.push(fn) },
      },
      alarms: {
        create: async () => {},
        onAlarm: { addListener: fn => listeners.alarm.push(fn) },
      },
      runtime: {
        id: 'abcdefghijklmnopabcdefghijklmnop',
        getURL: p => 'chrome-extension://abcdefghijklmnopabcdefghijklmnop/' + p,
        onStartup: { addListener: fn => listeners.startup.push(fn) },
        onInstalled: { addListener: fn => listeners.installed.push(fn) },
        onMessage: { addListener: fn => listeners.message.push(fn) },
      },
      downloads: {
        onChanged: { addListener: fn => listeners.downloads.push(fn) },
      },
    };

    const serverControl = createRetrievalControl({ timeoutMs: 3500 });
    let controlWs = null;
    const releaseSlowConnects = [];
    let statusCalls = 0;
    const workerSockets = [];

    class FakeSocket {
      readyState = 1;
      constructor(url) {
        this.url = url;
        if (url.endsWith('/v1/retrieval-control')) {
          controlWs = this;
          this.serverSide = {
            readyState: 1,
            send: (raw, cb) => {
              const msg = JSON.parse(raw);
              queueMicrotask(() => this.onmessage?.({ data: JSON.stringify(msg) }));
              cb?.(null);
            },
          };
          queueMicrotask(() => {
            this.onopen?.();
            this.onmessage?.({ data: JSON.stringify({ type: 'ready' }) });
            serverControl.attach(this.serverSide);
          });
        } else {
          workerSockets.push(this);
          queueMicrotask(() => {
            this.onopen?.();
            this.onmessage?.({ data: JSON.stringify({ type: 'ready' }) });
          });
        }
      }
      send(raw) {
        const msg = JSON.parse(raw);
        if (this.url.endsWith('/v1/retrieval-control') && msg.type === 'retrieval-result') {
          serverControl.confirm(this.serverSide, msg);
        }
      }
      close() { this.readyState = 3; }
    }

    globalThis.WebSocket = FakeSocket;
    globalThis.fetch = async (url, init) => {
      const path = new URL(url).pathname;
      if (path === '/v1/retrieval-state') {
        return Response.json({ ok: true, control: true });
      }
      if (path === '/v1/sync-schedule/handover') {
        return Response.json({ error: 'Not found.' }, { status: 404 });
      }
      if (path === '/v1/status' || path === '/demo-api/v1/status') {
        statusCalls += 1;
        await new Promise(resolve => {
          const timer = setTimeout(resolve, 5000);
          releaseSlowConnects.push(() => { clearTimeout(timer); resolve(); });
        });
        return Response.json({ ok: true, capabilities: [] });
      }
      if (path === '/v1/requests/claim' || path === '/demo-api/v1/requests/claim') {
        return Response.json({ job: null });
      }
      return Response.json({ error: 'Unexpected ' + path }, { status: 404 });
    };

    await import(${JSON.stringify(bgUrl)});
    const waitControl = Date.now() + 2000;
    while (!controlWs?.serverSide && Date.now() < waitControl) {
      await new Promise(r => setTimeout(r, 10));
    }
    assert.ok(controlWs?.serverSide, 'control socket should attach');

    const started = Date.now();
    const confirmed = await serverControl.request(true);
    const elapsed = Date.now() - started;
    const storedAfterResume = (await local.get('automaticRetrieval')).automaticRetrieval;
    assert.equal(storedAfterResume, true, 'storage should persist resume');
    assert.equal(confirmed, true, 'resume must confirm verified storage before 3.5s timeout despite 5s connect delay');
    assert.ok(elapsed < 2000, 'resume confirmation should be fast, got ' + elapsed + 'ms');

    // Rapid pause, resume, pause must leave workers stopped with no stale socket opened.
    const pausedConfirmed = await serverControl.request(false);
    assert.equal(pausedConfirmed, false);
    assert.equal(await serverControl.request(true), true);
    assert.equal(await serverControl.request(false), false);
    assert.equal((await local.get('automaticRetrieval')).automaticRetrieval, false);
    while (releaseSlowConnects.length) releaseSlowConnects.pop()();
    await new Promise(r => setTimeout(r, 50));
    assert.equal(workerSockets.length, 0, 'stale slow reconnect must not open a worker socket after pause');
  `;
  await execFileAsync(process.execPath, ['--input-type=module', '-e', script], {
    timeout: 12000,
    windowsHide: true,
  });
});

test('H13: createRetrievalController rejects failed persistence and pairing change without false confirmation', async () => {
  const { createRetrievalController } = await import('../extension/companion-client.js');
  const store = { automaticRetrieval: true };
  let token = 'tok-1';
  let current = true;
  let failSet = false;
  let verifyWrong = false;
  let connects = 0;
  let stops = 0;
  const controller = createRetrievalController({
    storage: {
      set: async (v) => { if (failSet) throw new Error('disk full'); Object.assign(store, v); },
      get: async (k) => ({ [k]: verifyWrong ? !store[k] : store[k] }),
    },
    getSettings: async () => ({ token, enabled: store.automaticRetrieval }),
    workers: { nyu: { connect: async () => { connects += 1; }, stop: () => { stops += 1; } } },
  });

  failSet = true;
  await assert.rejects(() => controller.setRetrieval(false, 'tok-1', () => current), /disk full/);
  assert.equal(stops, 0);

  failSet = false;
  verifyWrong = true;
  await assert.rejects(() => controller.setRetrieval(false, 'tok-1', () => current), /Could not verify/);
  assert.equal(stops, 0);

  verifyWrong = false;
  token = 'tok-2';
  await assert.rejects(() => controller.setRetrieval(false, 'tok-1', () => current), /Pairing changed/);
  assert.equal(stops, 0);

  token = 'tok-1';
  current = false;
  await assert.rejects(() => controller.setRetrieval(false, 'tok-1', () => current), /Pairing changed/);
  assert.equal(stops, 0);

  current = true;
  assert.equal(await controller.setRetrieval(false, 'tok-1', () => current), false);
  assert.equal(stops, 1);
  assert.equal(connects, 0);

  // If the control socket closes after storage verification succeeds, workers must still stop.
  let checks = 0;
  const flipOnSecondCheck = () => ++checks < 2;
  await assert.rejects(() => controller.setRetrieval(false, 'tok-1', flipOnSecondCheck), /Pairing changed/);
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(stops, 2);
  assert.equal(connects, 0);

  // If the post-verification getSettings() rejects, workers must still stop.
  let settingsReads = 0;
  const controllerReject = createRetrievalController({
    storage: { set: async (v) => Object.assign(store, v), get: async (k) => ({ [k]: store[k] }) },
    getSettings: async () => {
      if (++settingsReads === 2) throw new Error('settings read failed');
      return { token: 'tok-1', enabled: store.automaticRetrieval };
    },
    workers: { nyu: { connect: async () => { connects++; }, stop: () => { stops++; } } },
  });
  await assert.rejects(() => controllerReject.setRetrieval(false, 'tok-1', () => true), /settings read failed/);
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(stops, 3);
  assert.equal(connects, 0);

  // If the post-write storage.get() verification read rejects, workers must still stop.
  const controllerVerifyReject = createRetrievalController({
    storage: {
      set: async (v) => Object.assign(store, v),
      get: async () => { throw new Error('storage read failed'); },
    },
    getSettings: async () => ({ token: 'tok-1', enabled: store.automaticRetrieval }),
    workers: { nyu: { connect: async () => { connects++; }, stop: () => { stops++; } } },
  });
  await assert.rejects(() => controllerVerifyReject.setRetrieval(false, 'tok-1', () => true), /storage read failed/);
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(stops, 4);
  assert.equal(connects, 0);

  // Pairing disconnect serialized through runPairingChange waits for in-flight write, stops workers,
  // and blocks any subsequent stale setting write without persisting or refreshing.
  let releaseWrite;
  let disconnectRan = false;
  let workerRunning = false;
  const events = [];
  const controller2 = createRetrievalController({
    storage: {
      set: async (v) => {
        if (v.automaticRetrieval === true) await new Promise((r) => { releaseWrite = r; });
        Object.assign(store, v);
      },
      get: async (k) => ({ [k]: store[k] }),
    },
    getSettings: async () => ({ token, enabled: store.automaticRetrieval }),
    workers: {
      nyu: {
        connect: async () => { workerRunning = true; events.push('connect'); },
        stop: () => { workerRunning = false; events.push('stop'); },
      },
    },
  });
  const pendingResume = controller2.setRetrieval(true, 'tok-1', () => true);
  while (!releaseWrite) await new Promise((r) => setTimeout(r, 5));
  const pendingDisconnect = controller2.runPairingChange(async () => {
    disconnectRan = true;
    events.push('disconnect');
    token = null;
  });
  const queuedStale = controller2.setRetrieval(true, 'tok-1', () => true);
  assert.equal(disconnectRan, false);
  releaseWrite();
  assert.equal(await pendingResume, true);
  await pendingDisconnect;
  assert.equal(disconnectRan, true);
  await assert.rejects(() => queuedStale, /Pairing changed/);
  assert.equal(workerRunning, false);
  assert.ok(events.lastIndexOf('stop') > events.lastIndexOf('connect'));
  assert.equal(events.filter((e) => e === 'connect').length <= 1, true);
});
