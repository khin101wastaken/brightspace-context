import test from 'node:test';
import assert from 'node:assert/strict';
import { createRetrievalControl } from '../packaging/desktop/chrome/retrieval.mjs';

test('pause persists false and stops the worker before acknowledgment', async () => {
  let enabled = true;
  let running = true;
  const control = createRetrievalControl({
    read: async () => enabled,
    write: async (value) => {
      enabled = value;
    },
    apply: async (value) => {
      running = value;
    },
  });
  assert.equal(await control('pause'), false);
  assert.equal(enabled, false);
  assert.equal(running, false);
});

function assertGenericError(error, secret) {
  assert.ok(error instanceof Error);
  assert.equal(error.message, 'Retrieval unavailable');
  assert.equal('cause' in error, false);
  if (secret) assert.equal(error.message.includes(secret), false);
}

test('read returns boolean without calling write or apply', async () => {
  let writes = 0,
    applies = 0;
  const control = createRetrievalControl({
    read: async () => true,
    write: async () => {
      writes += 1;
    },
    apply: async () => {
      applies += 1;
    },
  });
  assert.equal(await control('read'), true);
  assert.equal(writes, 0);
  assert.equal(applies, 0);
});

test('resume persists true, verifies readback, and applies', async () => {
  let enabled = false;
  const log = [];
  const control = createRetrievalControl({
    read: async () => {
      log.push(`r:${enabled}`);
      return enabled;
    },
    write: async (v) => {
      log.push(`w:${v}`);
      enabled = v;
    },
    apply: async (v) => {
      log.push(`a:${v}`);
    },
  });
  assert.equal(await control('resume'), true);
  assert.deepEqual(log, ['r:false', 'w:true', 'r:true', 'a:true']);
});

test('malformed actions and reads fail with fresh generic errors', async () => {
  let reads = 0,
    writes = 0,
    applies = 0,
    value = true;
  const errors = [];
  const control = createRetrievalControl({
    read: async () => {
      reads += 1;
      return value;
    },
    write: async () => {
      writes += 1;
    },
    apply: async () => {
      applies += 1;
    },
  });
  const check = (err) => {
    assertGenericError(err);
    errors.push(err);
    return true;
  };
  for (const bad of [undefined, null, '', 'READ', 'pause ', true, 1, {}]) {
    await assert.rejects(() => control(bad), check);
  }
  assert.equal(reads, 0);
  for (const bad of [undefined, null, 1, 0, 'true', 'false', {}, new Boolean(true)]) {
    value = bad;
    await assert.rejects(() => control('read'), check);
  }
  assert.equal(writes, 0);
  assert.equal(applies, 0);
  assert.equal(new Set(errors).size, errors.length);
});

test('idempotent pause skips write and still applies verified false', async () => {
  let reads = 0,
    writes = 0;
  const applies = [];
  const control = createRetrievalControl({
    read: async () => {
      reads += 1;
      return false;
    },
    write: async () => {
      writes += 1;
    },
    apply: async (v) => {
      applies.push(v);
    },
  });
  assert.equal(await control('pause'), false);
  assert.equal(reads, 2);
  assert.equal(writes, 0);
  assert.deepEqual(applies, [false]);
});

test('bad write and readback mismatch never call apply', async () => {
  let applies = 0,
    step = 0;
  const apply = async () => {
    applies += 1;
  };
  const badWrite = createRetrievalControl({
    read: async () => true,
    write: async () => {
      throw new Error('disk-secret');
    },
    apply,
  });
  await assert.rejects(
    () => badWrite('pause'),
    (e) => {
      assertGenericError(e, 'disk-secret');
      return true;
    },
  );
  const mismatch = createRetrievalControl({ read: async () => true, write: async () => {}, apply });
  await assert.rejects(
    () => mismatch('pause'),
    (e) => {
      assertGenericError(e);
      return true;
    },
  );
  const idempMismatch = createRetrievalControl({
    read: async () => (step++ === 0 ? false : true),
    write: async () => {},
    apply,
  });
  await assert.rejects(
    () => idempMismatch('pause'),
    (e) => {
      assertGenericError(e);
      return true;
    },
  );
  assert.equal(applies, 0);
});

test('failed apply rejects generically and retry applies without rewriting', async () => {
  let enabled = true,
    writes = 0,
    applies = 0;
  const control = createRetrievalControl({
    read: async () => enabled,
    write: async (v) => {
      writes += 1;
      enabled = v;
    },
    apply: async (v) => {
      applies += 1;
      if (applies === 1) throw new Error('ipc-secret');
      assert.equal(v, false);
    },
  });
  await assert.rejects(
    () => control('pause'),
    (e) => {
      assertGenericError(e, 'ipc-secret');
      return true;
    },
  );
  assert.equal(enabled, false);
  assert.equal(writes, 1);
  assert.equal(await control('pause'), false);
  assert.equal(writes, 1);
  assert.equal(applies, 2);
});

test('overlapping calls run FIFO and recover after failure', async () => {
  let enabled = true,
    reads = 0,
    failWrite = true,
    release;
  const gate = new Promise((r) => {
    release = r;
  });
  const log = [];
  const control = createRetrievalControl({
    read: async () => {
      log.push(`r:${enabled}`);
      if (++reads === 1) await gate;
      return enabled;
    },
    write: async (v) => {
      log.push(`w:${v}`);
      if (v && failWrite) {
        failWrite = false;
        throw new Error('boom');
      }
      enabled = v;
    },
    apply: async (v) => {
      log.push(`a:${v}`);
    },
  });
  const pending = [control('pause'), control('resume'), control('read'), control('resume')];
  await Promise.resolve();
  assert.deepEqual(log, ['r:true']);
  release();
  const res = await Promise.allSettled(pending);
  assert.deepEqual(
    res.map((r) => r.status),
    ['fulfilled', 'rejected', 'fulfilled', 'fulfilled'],
  );
  assert.equal(res[0].value, false);
  assertGenericError(res[1].reason, 'boom');
  assert.equal(res[2].value, false);
  assert.equal(res[3].value, true);
  assert.deepEqual(log, [
    'r:true',
    'w:false',
    'r:false',
    'a:false',
    'r:false',
    'w:true',
    'r:false',
    'r:false',
    'w:true',
    'r:true',
    'a:true',
  ]);
});
