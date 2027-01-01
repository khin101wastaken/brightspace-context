import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCompanion } from '../../companion/server.js';
import { root, probe } from './discovery.mjs';
import {
  inspectLegacyFixture,
  legacyFixture,
  powerShellExecutable,
} from './legacy-discovery.mjs';
import { openSession } from './owner.mjs';
import { readStatus } from './status.mjs';

const shell = powerShellExecutable();
const slot = randomUUID();
const script = fileURLToPath(new URL('./legacy-fixture.ps1', import.meta.url));
const token = randomBytes(32).toString('hex');
await mkdir(root, { recursive: true });
const directory = await mkdtemp(join(root, 'legacy-'));
let owner, app, mutex, exited;
try {
  app = await createCompanion({
    directory,
    port: 0,
    managementToken: token,
    analyticsOptions: { endpoint: '' },
  });
  const port = app.server.address().port;
  const legacy = legacyFixture(slot, port);
  const inspect = inspectLegacyFixture(slot, port);
  const acquire = () => openSession(slot, undefined, undefined, 0, legacy);
  const health = await readStatus(port, token);
  assert.equal(health.connectionState, 'unpaired');
  assert.deepEqual(await readStatus(port, randomBytes(32).toString('hex')), {
    error: 'unauthorized',
  });
  const blocked = async () => {
    await assert.rejects(acquire(), { message: 'Companion unavailable' });
    assert.equal(await probe(slot), null);
  };
  assert.equal(await legacy(), 'occupied');
  const listenerOnly = await inspect();
  assert.equal(listenerOnly.state, 'occupied');
  assert.equal(listenerOnly.reason, 'listener');
  assert.equal(listenerOnly.blocked, true);
  assert.match(listenerOnly.message, /47653/);
  await blocked();
  assert.deepEqual(await readStatus(port, token), health);
  console.log('Listener alone blocked launch. Independent service still authenticated.');
  mutex = spawn(
    shell,
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'RemoteSigned', '-File', script, '-Slot', slot, '-Hold'],
    {
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'inherit'],
    },
  );
  exited = once(mutex, 'close');
  const [ready] = await once(mutex.stdout, 'data', { signal: AbortSignal.timeout(8000) });
  assert.equal(ready.toString().trim(), 'ready');
  const both = await inspect();
  assert.equal(both.state, 'occupied');
  assert.equal(both.reason, 'tray_and_listener');
  assert.equal(both.blocked, true);
  assert.match(both.message, /Exit companion/);
  await blocked();
  assert.deepEqual(await readStatus(port, token), health);
  await app.close();
  app = undefined;
  const trayOnly = await inspect();
  assert.equal(trayOnly.state, 'occupied');
  assert.equal(trayOnly.reason, 'tray');
  assert.equal(trayOnly.blocked, true);
  assert.match(trayOnly.message, /Exit companion/);
  await blocked();
  console.log('Tray with worker and tray alone both blocked launch.');
  mutex.stdin.end();
  assert.equal((await exited)[0], 0);
  mutex = undefined;
  const clear = await inspect();
  assert.equal(clear.state, 'clear');
  assert.equal(clear.reason, 'none');
  assert.equal(clear.blocked, false);
  assert.equal(clear.message, '');
  assert.equal(await legacy(), 'clear');
  owner = await acquire();
  assert.equal(owner.ownership, 'owned');
  const borrower = await acquire();
  try {
    assert.equal(borrower.ownership, 'existing');
    assert.deepEqual(await borrower.status(), await owner.status());
  } finally {
    await borrower.close();
  }
  assert.equal((await owner.status()).connectionState, 'unpaired');
  console.log('Clear profile started once. Borrower closed and signed owner survived.');
} finally {
  if (mutex) {
    mutex.stdin.end();
    await exited;
  }
  await owner?.close();
  await app?.close();
  await rm(directory, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 });
}
assert.equal(await probe(slot), null);
