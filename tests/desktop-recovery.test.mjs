import test from 'node:test';
import assert from 'node:assert/strict';
import { createRecovery } from '../packaging/desktop/chrome/recovery.mjs';

const VALID_CODE = '  0A1B2c3D4e\t\n ';
const NORMALIZED_CODE = '0a1b2c3d4e';
const STAGES = {
  pair: ['pair', 'connect', 'probe'],
  resume: ['resume', 'connect', 'probe'],
  check: ['resume', 'connect', 'probe'],
  retry: ['resume', 'connect', 'probe', 'retry'],
};
const METHODS = ['pair', 'resume', 'check', 'retry'];

function createDeferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function createFakeOps() {
  const calls = [];
  const pending = [];
  const ops = {};
  const disconnect = { count: 0, error: null };

  for (const name of ['pair', 'resume', 'connect', 'probe', 'retry']) {
    ops[name] = (...args) => {
      calls.push(args.length ? [name, ...args] : [name]);
      const deferred = createDeferred();
      pending.push({ name, args, ...deferred });
      return deferred.promise;
    };
  }

  ops.disconnect = () => {
    calls.push(['disconnect']);
    disconnect.count += 1;
    if (disconnect.error !== null) throw disconnect.error;
  };

  return {
    ops,
    calls,
    disconnect,
    names: () => calls.map(([name]) => name),
    next(expectedName) {
      const entry = pending.shift();
      assert.ok(entry, `expected pending op ${expectedName}`);
      assert.equal(entry.name, expectedName);
      return entry;
    },
    assertNoPending() {
      assert.equal(pending.length, 0);
    },
  };
}

function errWithCode(code, message = `raw-${code}-secret`) {
  return Object.assign(new Error(message), { code });
}

async function flush() {
  for (let i = 0; i < 6; i += 1) {
    await Promise.resolve();
  }
}

async function advanceTo(recovery, method, targetIndex, fake) {
  const stages = STAGES[method];
  const promise = method === 'pair' ? recovery.pair(VALID_CODE) : recovery[method]();
  for (let i = 0; i < targetIndex; i += 1) {
    await flush();
    const step = fake.next(stages[i]);
    step.resolve(stages[i] === 'resume' ? true : undefined);
  }
  await flush();
  const active = fake.next(stages[targetIndex]);
  return { promise, active, expectedCalls: stages.slice(0, targetIndex + 1) };
}

async function completeFrom(promise, method, startIndex, fake) {
  const stages = STAGES[method];
  for (let i = startIndex; i < stages.length; i += 1) {
    await flush();
    const step = fake.next(stages[i]);
    step.resolve(stages[i] === 'resume' ? true : undefined);
  }
  const result = await promise;
  await flush();
  fake.assertNoPending();
  return result;
}

test('returns frozen API with exact public methods', () => {
  const fake = createFakeOps();
  const recovery = createRecovery(fake.ops);

  assert.equal(Object.isFrozen(recovery), true);
  assert.deepEqual(
    Object.getOwnPropertyNames(recovery).sort(),
    ['check', 'close', 'pair', 'resume', 'retry'],
  );
  for (const name of ['pair', 'resume', 'check', 'retry', 'close']) {
    assert.equal(typeof recovery[name], 'function');
  }
  assert.deepEqual(fake.calls, []);
});

test('pair trims and lowercases code and runs pair -> connect -> probe strictly in order', async () => {
  const fake = createFakeOps();
  const recovery = createRecovery(fake.ops);

  const p = recovery.pair(VALID_CODE);
  await flush();
  const pairOp = fake.next('pair');
  assert.deepEqual(pairOp.args, [NORMALIZED_CODE]);
  assert.deepEqual(fake.names(), ['pair']);

  pairOp.resolve();
  await flush();
  const connectOp = fake.next('connect');
  assert.deepEqual(fake.names(), ['pair', 'connect']);

  connectOp.resolve();
  await flush();
  const probeOp = fake.next('probe');
  assert.deepEqual(fake.names(), ['pair', 'connect', 'probe']);

  probeOp.resolve();
  assert.equal(await p, 'ready');
  await flush();
  assert.deepEqual(fake.names(), ['pair', 'connect', 'probe']);
  fake.assertNoPending();
});

test('pair rejects malformed codes as invalid without calling ops and stays usable', async () => {
  const fake = createFakeOps();
  const recovery = createRecovery(fake.ops);
  const badCodes = [
    '',
    '   ',
    '012345678',
    '0123456789a',
    '012345678g',
    '01234-5678',
    '0x01234567',
    '0123 45678',
    '\uFF10\uFF11\uFF12\uFF13\uFF14\uFF15\uFF16\uFF17\uFF18\uFF19',
    '0123456789\u0000',
    null,
    undefined,
    1234567890,
    true,
    ['0123456789'],
    { toString: () => '0123456789' },
    new String('0123456789'),
  ];

  for (const code of badCodes) {
    assert.equal(await recovery.pair(code), 'invalid');
  }
  assert.deepEqual(fake.calls, []);

  const p = recovery.pair(NORMALIZED_CODE);
  assert.equal(await completeFrom(p, 'pair', 0, fake), 'ready');
  assert.deepEqual(fake.names(), ['pair', 'connect', 'probe']);
});

test('resume, check, and retry recover without re-pairing; only retry calls ops.retry after probe', async () => {
  for (const method of ['resume', 'check', 'retry']) {
    const fake = createFakeOps();
    const recovery = createRecovery(fake.ops);
    const stages = STAGES[method];

    const p = recovery[method]();
    for (let i = 0; i < stages.length; i += 1) {
      await flush();
      assert.deepEqual(fake.names(), stages.slice(0, i + 1));
      const step = fake.next(stages[i]);
      step.resolve(stages[i] === 'resume' ? true : undefined);
    }

    assert.equal(await p, 'ready');
    await flush();
    assert.deepEqual(fake.names(), stages);
    fake.assertNoPending();
  }
});

test('resume, check, and retry return unpaired for non-true resume results without later ops', async () => {
  for (const method of ['resume', 'check', 'retry']) {
    for (const value of [false, undefined, null, 0, 1, 'true', {}]) {
      const fake = createFakeOps();
      const recovery = createRecovery(fake.ops);

      const p = recovery[method]();
      await flush();
      fake.next('resume').resolve(value);

      assert.equal(await p, 'unpaired');
      await flush();
      assert.deepEqual(fake.names(), ['resume']);
      fake.assertNoPending();
    }
  }
});

test('maps errors and redacts raw details, non-pair CODE_MISMATCH, and sync throws', async () => {
  const cases = [
    ['pair', 0, errWithCode('CODE_MISMATCH'), 'invalid'],
    ['pair', 0, errWithCode('PAIRING_REQUIRED'), 'unpaired'],
    ['pair', 0, errWithCode('NEEDS_LOGIN'), 'expired'],
    ['pair', 0, errWithCode('ECONNRESET'), 'offline'],
    ['pair', 1, errWithCode('CODE_MISMATCH'), 'offline'],
    ['pair', 2, errWithCode('CODE_MISMATCH'), 'offline'],
    ['resume', 0, errWithCode('CODE_MISMATCH'), 'offline'],
    ['resume', 1, errWithCode('PAIRING_REQUIRED'), 'unpaired'],
    ['resume', 2, errWithCode('NEEDS_LOGIN'), 'expired'],
    ['check', 0, new Error('secret-token-leak'), 'offline'],
    ['check', 1, errWithCode('CODE_MISMATCH'), 'offline'],
    ['check', 2, 'raw-string-secret', 'offline'],
    ['retry', 0, errWithCode('NEEDS_LOGIN'), 'expired'],
    ['retry', 1, errWithCode('CODE_MISMATCH'), 'offline'],
    ['retry', 2, errWithCode('CODE_MISMATCH'), 'offline'],
    ['retry', 3, errWithCode('CODE_MISMATCH'), 'offline'],
    ['retry', 3, errWithCode('PAIRING_REQUIRED'), 'unpaired'],
    ['retry', 3, errWithCode('NEEDS_LOGIN'), 'expired'],
    ['retry', 3, new Error('retry-raw-secret'), 'offline'],
  ];

  for (const [method, stageIndex, err, expected] of cases) {
    const fake = createFakeOps();
    const recovery = createRecovery(fake.ops);
    const { promise, active, expectedCalls } = await advanceTo(recovery, method, stageIndex, fake);

    active.reject(err);
    assert.equal(await promise, expected);
    await flush();
    assert.deepEqual(fake.names(), expectedCalls);
    fake.assertNoPending();

    if (method === 'check' && stageIndex === 1) {
      assert.equal(await completeFrom(recovery.resume(), 'resume', 0, fake), 'ready');
    }
  }

  for (const method of METHODS) {
    const stages = STAGES[method];
    for (let stageIndex = 0; stageIndex < stages.length; stageIndex += 1) {
      const fake = createFakeOps();
      const stageName = stages[stageIndex];
      fake.ops[stageName] = (...args) => {
        fake.calls.push(args.length ? [stageName, ...args] : [stageName]);
        throw new Error(`sync-secret-${stageName}`);
      };
      const recovery = createRecovery(fake.ops);
      const promise = method === 'pair' ? recovery.pair(VALID_CODE) : recovery[method]();
      for (let i = 0; i < stageIndex; i += 1) {
        await flush();
        const step = fake.next(stages[i]);
        step.resolve(stages[i] === 'resume' ? true : undefined);
      }

      assert.equal(await promise, 'offline');
      await flush();
      assert.deepEqual(fake.names(), stages.slice(0, stageIndex + 1));
      fake.assertNoPending();
    }
  }
});

test('overlapping calls return busy without running extra ops and clear afterward', async () => {
  for (const method of METHODS) {
    const fake = createFakeOps();
    const recovery = createRecovery(fake.ops);
    const active = method === 'pair' ? recovery.pair(VALID_CODE) : recovery[method]();
    await flush();
    const first = fake.next(STAGES[method][0]);

    assert.equal(await recovery.pair(VALID_CODE), 'busy');
    assert.equal(await recovery.pair('bad'), 'busy');
    assert.equal(await recovery.resume(), 'busy');
    assert.equal(await recovery.check(), 'busy');
    assert.equal(await recovery.retry(), 'busy');
    assert.deepEqual(fake.names(), [STAGES[method][0]]);

    first.resolve(STAGES[method][0] === 'resume' ? true : undefined);
    assert.equal(await completeFrom(active, method, 1, fake), 'ready');

    const follow = recovery.check();
    assert.equal(await completeFrom(follow, 'check', 0, fake), 'ready');
  }
});

test('close is sync, permanent, idempotent, ignores disconnect throws, and precedes busy/invalid', async () => {
  const idleFake = createFakeOps();
  idleFake.disconnect.error = new Error('idle-disconnect-secret');
  const idleRecovery = createRecovery(idleFake.ops);

  assert.equal(idleRecovery.close(), 'closed');
  assert.equal(idleFake.disconnect.count, 1);
  assert.equal(idleRecovery.close(), 'closed');
  assert.equal(idleFake.disconnect.count, 1);
  assert.equal(await idleRecovery.pair('bad'), 'closed');
  assert.equal(await idleRecovery.pair(VALID_CODE), 'closed');
  assert.equal(await idleRecovery.resume(), 'closed');
  assert.equal(await idleRecovery.check(), 'closed');
  assert.equal(await idleRecovery.retry(), 'closed');
  assert.deepEqual(idleFake.names(), ['disconnect']);

  const fake = createFakeOps();
  fake.disconnect.error = new Error('busy-disconnect-secret');
  const recovery = createRecovery(fake.ops);
  const { promise, active } = await advanceTo(recovery, 'resume', 0, fake);

  assert.equal(recovery.close(), 'closed');
  assert.equal(fake.disconnect.count, 1);
  assert.equal(await recovery.pair('bad'), 'closed');
  assert.equal(await recovery.pair(VALID_CODE), 'closed');
  assert.equal(await recovery.resume(), 'closed');
  assert.equal(await recovery.check(), 'closed');
  assert.equal(await recovery.retry(), 'closed');
  assert.equal(recovery.close(), 'closed');
  assert.equal(fake.disconnect.count, 1);

  active.resolve(true);
  assert.equal(await promise, 'closed');
  await flush();
  assert.deepEqual(fake.names(), ['resume', 'disconnect']);
  fake.assertNoPending();
});

test('close races resolve to closed without later steps at every async boundary', async () => {
  const lateErrors = {
    pair: errWithCode('CODE_MISMATCH'),
    resume: errWithCode('PAIRING_REQUIRED'),
    connect: errWithCode('NEEDS_LOGIN'),
    probe: errWithCode('PAIRING_REQUIRED'),
    retry: errWithCode('NEEDS_LOGIN'),
  };

  for (const method of METHODS) {
    const stages = STAGES[method];
    for (let stageIndex = 0; stageIndex < stages.length; stageIndex += 1) {
      for (const outcome of ['resolve', 'reject']) {
        const fake = createFakeOps();
        const recovery = createRecovery(fake.ops);
        const { promise, active, expectedCalls } = await advanceTo(recovery, method, stageIndex, fake);
        const stageName = stages[stageIndex];

        assert.equal(recovery.close(), 'closed');
        assert.equal(fake.disconnect.count, 1);

        if (outcome === 'resolve') {
          active.resolve(stageName === 'resume' ? true : undefined);
        } else {
          active.reject(lateErrors[stageName]);
        }

        assert.equal(await promise, 'closed');
        await flush();
        assert.deepEqual(fake.names(), [...expectedCalls, 'disconnect']);
        fake.assertNoPending();
      }
    }
  }
});
