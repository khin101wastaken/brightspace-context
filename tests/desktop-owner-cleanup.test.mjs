import test from 'node:test';
import assert from 'node:assert/strict';
import { acquire } from '../packaging/desktop/lifecycle.mjs';

function assertUnavailable(err, ...secrets) {
  assert.ok(err instanceof Error);
  assert.equal(Object.getPrototypeOf(err), Error.prototype);
  assert.equal(err.name, 'Error');
  assert.equal(err.message, 'Companion unavailable');
  assert.equal('cause' in err, false);
  assert.deepEqual(Object.getOwnPropertyNames(err).filter((k) => k !== 'stack'), ['message']);
  for (const s of secrets) {
    assert.equal(err.message.includes(s), false);
    assert.equal(String(err.stack ?? '').includes(s), false);
  }
}

const expectUnavailable = (fn, ...secrets) =>
  assert.rejects(async () => fn(), (err) => { assertUnavailable(err, ...secrets); return true; });

const invalidHandles = [
  () => ({}),
  () => Object.create(null),
  () => ({ status: 'bad' }),
  () => Object.defineProperty({}, 'status', { get() { throw new Error('status-secret'); } }),
];

test('invalid owned handle with callable stop awaits stop once with receiver', async () => {
  for (const make of invalidHandles) {
    const handle = make();
    let stopCalls = 0, stopGets = 0, settled = false, receiver, release;
    const gate = new Promise((res) => { release = res; });
    Object.defineProperty(handle, 'stop', {
      get() {
        stopGets += 1;
        return async function () { receiver = this; stopCalls += 1; await gate; };
      },
    });
    const pending = expectUnavailable(() => acquire({ probe: async () => null, start: async () => handle }), 'status-secret')
      .finally(() => { settled = true; });
    for (let i = 0; i < 10; i += 1) await Promise.resolve();
    assert.deepEqual([stopGets, stopCalls, settled], [1, 1, false]);
    release();
    await pending;
    assert.strictEqual(receiver, handle);
    assert.deepEqual([stopGets, stopCalls, settled], [1, 1, true]);
  }
  const arr = [];
  let arrStopCalls = 0;
  arr.stop = async () => { arrStopCalls += 1; };
  await expectUnavailable(() => acquire({ probe: async () => null, start: async () => arr }));
  assert.equal(arrStopCalls, 0);
});

test('invalid owned handle masks stop errors and throwing stop getter', async () => {
  for (const stop of [async () => { throw new Error('reject-stop-secret'); }, () => { throw new Error('sync-stop-secret'); }]) {
    let stopCalls = 0, receiver;
    const handle = Object.defineProperties({}, {
      status: { get() { throw new Error('init-status-secret'); } },
      stop: { value() { receiver = this; stopCalls += 1; return stop(); } },
    });
    await expectUnavailable(
      () => acquire({ probe: async () => null, start: async () => handle }),
      'reject-stop-secret', 'sync-stop-secret', 'init-status-secret',
    );
    assert.strictEqual(receiver, handle);
    assert.equal(stopCalls, 1);
  }
  const badGetter = Object.defineProperties({}, {
    status: { value: 'bad' },
    stop: { get() { throw new Error('stop-getter-secret'); } },
  });
  await expectUnavailable(() => acquire({ probe: async () => null, start: async () => badGetter }), 'stop-getter-secret');
});

test('probed and re-probed invalid handles never access or stop', async () => {
  for (const reprobe of [false, true]) {
    for (const make of invalidHandles) {
      let stopGets = 0, stopCalls = 0, probeCalls = 0;
      const existing = Object.defineProperty(make(), 'stop', {
        get() { stopGets += 1; return async () => { stopCalls += 1; }; },
      });
      const probe = async () => { probeCalls += 1; return !reprobe || probeCalls > 1 ? existing : null; };
      const start = async () => { throw Object.assign(new Error('eaddr-secret'), { code: 'EADDRINUSE' }); };
      await expectUnavailable(() => acquire({ probe, start }), 'status-secret', 'eaddr-secret');
      assert.deepEqual([stopGets, stopCalls], [0, 0]);
    }
  }
});
