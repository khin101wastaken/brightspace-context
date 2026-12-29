import test from 'node:test';
import assert from 'node:assert/strict';
import { acquire } from '../packaging/desktop/lifecycle.mjs';

const VALID = Object.freeze({ version: '1.2.3', connectionState: 'connected' });

function deferred() {
  let resolve, reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

async function flush() {
  for (let i = 0; i < 10; i += 1) await Promise.resolve();
}

function assertUnavailable(err, ...secrets) {
  assert.ok(err instanceof Error);
  assert.equal(Object.getPrototypeOf(err), Error.prototype);
  assert.equal(err.name, 'Error');
  assert.equal(err.message, 'Companion unavailable');
  assert.equal('cause' in err, false);
  assert.deepEqual(Object.keys(err), []);
  assert.deepEqual(Object.getOwnPropertyNames(err).filter((k) => k !== 'stack'), ['message']);
  const stack = String(err.stack ?? '');
  for (const s of secrets) {
    assert.equal(err.message.includes(s), false);
    assert.equal(stack.includes(s), false);
  }
}

function expectUnavailable(fnOrPromise, ...secrets) {
  return assert.rejects(
    typeof fnOrPromise === 'function' ? async () => fnOrPromise() : fnOrPromise,
    (err) => { assertUnavailable(err, ...secrets); return true; },
  );
}

function createHandle({ status = async () => ({ ...VALID }), stop, withStop = true } = {}) {
  const state = { statusCalls: 0, stopCalls: 0, handle: null };
  class ReadOnlyHandle {
    async status() {
      assert.strictEqual(this, state.handle);
      state.statusCalls += 1;
      return status(state.statusCalls);
    }
  }
  class OwnedHandle extends ReadOnlyHandle {
    async stop() {
      assert.strictEqual(this, state.handle);
      state.stopCalls += 1;
      if (stop) return stop(state.stopCalls);
    }
  }
  state.handle = withStop ? new OwnedHandle() : new ReadOnlyHandle();
  return { handle: state.handle, state };
}

function eaddrinuse(secret = 'port-secret') {
  return Object.assign(new Error(secret), { code: 'EADDRINUSE' });
}

test('existing probe never starts and never stops even if stop exists', async () => {
  for (const withStop of [true, false]) {
    const probed = createHandle({ withStop });
    let startCalls = 0;
    const session = await acquire({
      probe: async () => probed.handle,
      start: async () => { startCalls += 1; return createHandle().handle; },
    });
    assert.equal(Object.isFrozen(session), true);
    assert.equal(startCalls, 0);
    assert.equal(probed.state.statusCalls, 1);
    assert.deepEqual(await session.status(), VALID);
    assert.equal(probed.state.statusCalls, 2);
    await session.close();
    assert.equal(probed.state.stopCalls, 0);
  }
});

test('owned start validates initial health once, keeps handle identity/this, and stops once', async () => {
  const owned = createHandle();
  let probeCalls = 0, startCalls = 0;
  const session = await acquire({
    probe: async () => { probeCalls += 1; return null; },
    start: async () => { startCalls += 1; return owned.handle; },
  });
  assert.equal(Object.isFrozen(session), true);
  assert.deepEqual([probeCalls, startCalls, owned.state.statusCalls], [1, 1, 1]);
  const { status, close } = session;
  assert.deepEqual(await status(), VALID);
  assert.equal(owned.state.statusCalls, 2);
  await close();
  assert.equal(owned.state.stopCalls, 1);
});

test('probe throw, undefined, or invalid values fail closed and never start', async () => {
  const badProbes = [
    () => { throw new Error('sync-probe-secret'); },
    async () => { throw new Error('async-probe-secret'); },
    async () => undefined,
    async () => false,
    async () => 0,
    async () => 'ok',
    async () => [],
    async () => ({}),
    async () => ({ status: 'bad' }),
  ];
  for (const probe of badProbes) {
    let startCalls = 0;
    await expectUnavailable(
      () => acquire({ probe, start: async () => { startCalls += 1; return createHandle().handle; } }),
      'sync-probe-secret',
      'async-probe-secret',
    );
    assert.equal(startCalls, 0);
  }
});

test('missing or invalid options and owned handles fail closed', async () => {
  const probe = async () => null;
  const start = async () => createHandle().handle;
  const badOptions = [
    undefined, null, 'invalid', {}, { probe }, { start },
    { probe: 'invalid', start }, { probe, start: 'invalid' },
  ];
  for (const options of badOptions) {
    await expectUnavailable(() => acquire(options));
  }
  const badHandles = [
    null, undefined, true, 'handle', [], {},
    { status: async () => ({ ...VALID }) },
    { stop: async () => {} },
    { status: 'bad', stop: async () => {} },
    { status: async () => ({ ...VALID }), stop: 'bad' },
  ];
  for (const handle of badHandles) {
    await expectUnavailable(() => acquire({ probe, start: async () => handle }));
  }
});

test('EADDRINUSE re-probes once without second start and re-probed handle is not stopped', async () => {
  const existing = createHandle({ withStop: true });
  let probeCalls = 0, startCalls = 0;
  const session = await acquire({
    probe: async () => { probeCalls += 1; return probeCalls === 1 ? null : existing.handle; },
    start: async () => { startCalls += 1; throw eaddrinuse(); },
  });
  assert.deepEqual([probeCalls, startCalls, existing.state.statusCalls], [2, 1, 1]);
  assert.deepEqual(await session.status(), VALID);
  await session.close();
  assert.equal(existing.state.stopCalls, 0);
});

test('other start error never re-probes and failed re-probe after EADDRINUSE fails closed', async () => {
  const otherErrors = [
    Object.assign(new Error('eacces-secret'), { code: 'EACCES' }),
    new Error('spawn-secret'),
  ];
  for (const err of otherErrors) {
    let probeCalls = 0, startCalls = 0;
    await expectUnavailable(
      () => acquire({
        probe: async () => { probeCalls += 1; return null; },
        start: async () => { startCalls += 1; throw err; },
      }),
      'eacces-secret',
      'spawn-secret',
    );
    assert.deepEqual([probeCalls, startCalls], [1, 1]);
  }
  const unhealthy = createHandle({ status: async () => { throw new Error('reprobe-health-secret'); } });
  const failedReprobes = [
    async () => null,
    async () => undefined,
    async () => ({}),
    async () => { throw new Error('reprobe-throw-secret'); },
    async () => unhealthy.handle,
  ];
  for (const second of failedReprobes) {
    let probeCalls = 0, startCalls = 0;
    await expectUnavailable(
      () => acquire({
        probe: async () => { probeCalls += 1; return probeCalls === 1 ? null : second(); },
        start: async () => { startCalls += 1; throw eaddrinuse('eaddrinuse-secret'); },
      }),
      'eaddrinuse-secret',
      'reprobe-throw-secret',
      'reprobe-health-secret',
    );
    assert.deepEqual([probeCalls, startCalls], [2, 1]);
  }
  assert.equal(unhealthy.state.stopCalls, 0);
});

test('version and connectionState validation and extra secret field stripping', async () => {
  const validVersions = ['0.0.0', '1.2.3', '12345.0.99999', '1.2.3.4', '12345.6789.0.1'];
  for (const version of validVersions) {
    const owned = createHandle({
      status: async () => ({ version, connectionState: 'connected', token: 'top-secret', apiKey: 'secret-key' }),
    });
    const session = await acquire({ probe: async () => null, start: async () => owned.handle });
    const snap = await session.status();
    assert.deepEqual(snap, { version, connectionState: 'connected' });
    assert.deepEqual(Object.keys(snap).sort(), ['connectionState', 'version']);
    assert.equal(JSON.stringify(snap).includes('secret'), false);
    for (const key of Reflect.ownKeys(session)) {
      assert.equal(String(key).includes('secret'), false);
      const val = session[key];
      if (typeof val !== 'function' && typeof val !== 'symbol') {
        assert.equal(String(val).includes('secret'), false);
      }
    }
    await session.close();
  }
  const invalidVersions = [
    '', '1.2', '1.2.3.4.5', '123456.1.1', '1.123456.1', '1.1.123456', '1.1.1.123456',
    'v1.2.3', '1.2.3-beta', '1.2.a', '1..3', ' 1.2.3', '1.2.3 ', '1.2.3\n', 123, null, undefined,
  ];
  for (const version of invalidVersions) {
    const owned = createHandle({ status: async () => ({ version, connectionState: 'connected' }) });
    await expectUnavailable(() => acquire({ probe: async () => null, start: async () => owned.handle }));
    assert.equal(owned.state.stopCalls, 1);
  }
  for (const connectionState of ['unpaired', 'disconnected', 'connected']) {
    const owned = createHandle({ status: async () => ({ version: '1.2.3', connectionState }) });
    const session = await acquire({ probe: async () => null, start: async () => owned.handle });
    assert.deepEqual(await session.status(), { version: '1.2.3', connectionState });
    await session.close();
  }
  const invalidStates = ['', 'CONNECTED', 'connecting', 'paired', ' connected', null, undefined, true];
  for (const connectionState of invalidStates) {
    const owned = createHandle({ status: async () => ({ version: '1.2.3', connectionState }) });
    await expectUnavailable(() => acquire({ probe: async () => null, start: async () => owned.handle }));
    assert.equal(owned.state.stopCalls, 1);
  }
});

test('failed later status never restarts or replaces handle', async () => {
  const owned = createHandle({
    status: async (call) => {
      if (call === 2) throw new Error('later-status-secret');
      if (call === 3) return { version: 'bad', connectionState: 'connected' };
      return { ...VALID };
    },
  });
  let probeCalls = 0, startCalls = 0;
  const session = await acquire({
    probe: async () => { probeCalls += 1; return null; },
    start: async () => { startCalls += 1; return owned.handle; },
  });
  await expectUnavailable(() => session.status(), 'later-status-secret');
  await expectUnavailable(() => session.status());
  assert.deepEqual(await session.status(), VALID);
  assert.deepEqual([probeCalls, startCalls, owned.state.stopCalls], [1, 1, 0]);
  await session.close();
  assert.equal(owned.state.stopCalls, 1);
});

test('unhealthy initial owned stops once and sanitizes stop failures on cleanup and close', async () => {
  const initThrow = createHandle({ status: async () => { throw new Error('init-secret'); } });
  await expectUnavailable(() => acquire({ probe: async () => null, start: async () => initThrow.handle }), 'init-secret');
  assert.equal(initThrow.state.stopCalls, 1);

  const cleanupStopFail = createHandle({
    status: async () => ({ version: 'bad', connectionState: 'connected' }),
    stop: async () => { throw new Error('cleanup-stop-secret'); },
  });
  await expectUnavailable(
    () => acquire({ probe: async () => null, start: async () => cleanupStopFail.handle }),
    'cleanup-stop-secret',
  );
  assert.equal(cleanupStopFail.state.stopCalls, 1);

  const probedUnhealthy = createHandle({ status: async () => { throw new Error('probed-init-secret'); } });
  await expectUnavailable(
    () => acquire({ probe: async () => probedUnhealthy.handle, start: async () => createHandle().handle }),
    'probed-init-secret',
  );
  assert.equal(probedUnhealthy.state.stopCalls, 0);

  const closeStopFail = createHandle({ stop: async () => { throw new Error('close-stop-secret'); } });
  const session = await acquire({ probe: async () => null, start: async () => closeStopFail.handle });
  await expectUnavailable(() => session.close(), 'close-stop-secret');
  assert.equal(closeStopFail.state.stopCalls, 1);
});

test('concurrent and double close await in-flight reads before one owned stop and reject new reads', async () => {
  const d1 = deferred(), d2 = deferred(), dStop = deferred();
  const owned = createHandle({
    status: async (call) => {
      if (call === 1) return { ...VALID };
      if (call === 2) return d1.promise;
      if (call === 3) return d2.promise;
      return { ...VALID };
    },
    stop: async () => dStop.promise,
  });
  const session = await acquire({ probe: async () => null, start: async () => owned.handle });
  const r1 = session.status();
  const r2 = session.status();
  await flush();
  assert.equal(owned.state.statusCalls, 3);

  const c1 = session.close();
  const c2 = session.close();
  let c1Done = false, c2Done = false;
  c1.then(() => { c1Done = true; });
  c2.then(() => { c2Done = true; });

  await expectUnavailable(() => session.status());
  assert.equal(owned.state.statusCalls, 3);
  await flush();
  assert.deepEqual([owned.state.stopCalls, c1Done], [0, false]);

  d1.reject(new Error('inflight-read-secret'));
  await expectUnavailable(r1, 'inflight-read-secret');
  await flush();
  assert.deepEqual([owned.state.stopCalls, c1Done], [0, false]);

  d2.resolve({ ...VALID, token: 'inflight-token-secret' });
  assert.deepEqual(await r2, VALID);
  await flush();
  assert.deepEqual([owned.state.stopCalls, c1Done, c2Done], [1, false, false]);

  dStop.resolve();
  await Promise.all([c1, c2]);
  assert.deepEqual([c1Done, c2Done], [true, true]);
  await session.close();
  assert.equal(owned.state.stopCalls, 1);
  await expectUnavailable(() => session.status());
  assert.equal(owned.state.statusCalls, 3);
});
