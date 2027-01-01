import test from 'node:test';
import assert from 'node:assert/strict';
import { selectCompanion } from '../packaging/desktop/discovery-policy.mjs';

test('a running legacy tray blocks an otherwise empty preview group', async () => {
  await assert.rejects(
    selectCompanion(
      async () => null,
      async () => 'occupied',
    ),
  );
});

async function assertUnavailable(promise) {
  let caught;
  await assert.rejects(promise, (err) => {
    caught = err;
    assert.equal(err instanceof Error, true);
    assert.equal(err.message, 'Companion unavailable');
    assert.equal('cause' in err, false);
    assert.equal(Object.keys(err).length, 0);
    return true;
  });
  return caught;
}

test('preserves exact handle identity without mutation or calling status', async () => {
  const handle = Object.freeze({
    status() {
      throw new Error('must not run');
    },
    id: 1,
  });
  const calls = [];
  const legacy = async () => {
    calls.push('legacy');
    return 'clear';
  };
  const preview = async () => {
    calls.push('preview');
    return handle;
  };
  assert.equal(await selectCompanion(preview, legacy), handle);
  assert.deepEqual(calls, ['legacy', 'preview', 'legacy']);
  assert.equal(await selectCompanion(async () => handle), handle);
  assert.equal(await selectCompanion(async () => handle, undefined), handle);
});

test('allows null when legacy is omitted or clear', async () => {
  assert.equal(await selectCompanion(async () => null), null);
  assert.equal(
    await selectCompanion(
      async () => null,
      async () => 'clear',
    ),
    null,
  );
});

test('rejects invalid callbacks and skips the other', async () => {
  let called = 0;
  const bump = async () => {
    called += 1;
    return 'clear';
  };
  await assertUnavailable(selectCompanion(null, bump));
  await assertUnavailable(selectCompanion(bump, null));
  await assertUnavailable(selectCompanion(bump, 'clear'));
  assert.equal(called, 0);
});

test('rejects collision, non-clear legacy, and change during discovery', async () => {
  let previews = 0;
  const preview = async () => {
    previews += 1;
    return { status() {} };
  };
  for (const state of ['occupied', 'CLEAR', ' clear ', undefined, null, new String('clear')]) {
    await assertUnavailable(selectCompanion(preview, async () => state));
  }
  assert.equal(previews, 0);
  let checks = 0;
  const changes = async () => (++checks === 1 ? 'clear' : 'occupied');
  const first = await assertUnavailable(selectCompanion(preview, changes));
  const second = await assertUnavailable(selectCompanion(preview, async () => 'occupied'));
  assert.equal(previews, 1);
  assert.notEqual(first, second);
});

test('rejects malformed handles and throwing status without second legacy check', async () => {
  const fnWithStatus = Object.assign(() => {}, { status() {} });
  const throwing = {
    get status() {
      throw new Error('secret-status');
    },
  };
  const bad = [
    undefined,
    'x',
    1,
    true,
    {},
    { status: 'ok' },
    { status: null },
    fnWithStatus,
    throwing,
  ];
  let legacyCalls = 0;
  const legacy = async () => {
    legacyCalls += 1;
    return 'clear';
  };
  for (const value of bad) {
    await assertUnavailable(selectCompanion(async () => value, legacy));
  }
  assert.equal(legacyCalls, bad.length);
});

test('sanitizes sync throws and async rejections at every step', async () => {
  const boom = new Error('secret-detail', { cause: 'secret-cause' });
  const syncThrow = () => {
    throw boom;
  };
  const asyncReject = async () => {
    throw boom;
  };
  let second = 0;
  const trackLegacy = async () => {
    second += 1;
    return 'clear';
  };
  for (const bad of [syncThrow, asyncReject]) {
    let previews = 0;
    await assertUnavailable(
      selectCompanion(async () => {
        previews += 1;
        return null;
      }, bad),
    );
    assert.equal(previews, 0);
    await assertUnavailable(selectCompanion(bad, trackLegacy));
    let n = 0;
    await assertUnavailable(
      selectCompanion(
        async () => null,
        () => (++n === 1 ? 'clear' : bad()),
      ),
    );
  }
  assert.equal(second, 2);
});

test('rejects array handle with callable status without second legacy check', async () => {
  let legacyCalls = 0;
  let statusCalls = 0;
  const arrayWithStatus = Object.assign([], {
    status() {
      statusCalls += 1;
    },
  });
  const legacy = async () => {
    legacyCalls += 1;
    return 'clear';
  };
  await assertUnavailable(selectCompanion(async () => arrayWithStatus, legacy));
  assert.equal(legacyCalls, 1);
  assert.equal(statusCalls, 0);
});
