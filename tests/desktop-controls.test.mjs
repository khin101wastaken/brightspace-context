import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import {
  readControls,
  changeAnalytics,
  changeExports,
  changeSyncSchedule,
  requestUpdateCheck,
} from '../packaging/desktop/status.mjs';
import { createControlsReader } from '../packaging/desktop/controls-reader.mjs';
import { createRetrievalReader } from '../packaging/desktop/retrieval-reader.mjs';

const TOKEN = '0123456789abcdef'.repeat(4);
const PORT = 47652;

function response(body, status = 200, contentType = 'application/json') {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': contentType },
  });
}

test('status controls helpers validate schemas, strip secrets, and handle older companions', async () => {
  const older = await readControls(PORT, TOKEN, async () =>
    response({ version: '0.10.1.8', connectionState: 'unpaired', connected: false, pairingCode: 'secretcode', analytics: { configured: true, enabled: false } }),
  );
  assert.deepEqual(older, {
    analytics: { configured: true, enabled: false },
    allowTemporaryExports: null,
    syncSchedule: null,
  });
  assert.equal(JSON.stringify(older).includes('secretcode'), false);

  const current = await readControls(PORT, TOKEN, async () =>
    response({
      version: '0.10.1.8',
      connectionState: 'connected',
      connected: true,
      analytics: { configured: false, enabled: false },
      allowTemporaryExports: true,
      syncSchedule: {
        owner: 'companion',
        handedOver: true,
        semesterId: '202609',
        enabledAt: 1000,
        lastAttemptAt: null,
        unsupported: false,
        semesters: [{ semesterId: '202609', title: 'Fall\n2026' }, { semesterId: 'bad', title: 'Skip' }],
      },
    }),
  );
  assert.deepEqual(current, {
    analytics: { configured: false, enabled: false },
    allowTemporaryExports: true,
    syncSchedule: {
      owner: 'companion',
      handedOver: true,
      semesterId: '202609',
      enabledAt: 1000,
      lastAttemptAt: null,
      unsupported: false,
      semesters: [{ semesterId: '202609', title: 'Fall 2026' }],
    },
  });

  const updatedSchedule = await changeSyncSchedule(PORT, TOKEN, '202609', async (url, init) => {
    assert.equal(url, `http://127.0.0.1:${PORT}/manage/api/sync-schedule`);
    assert.equal(init.body, '{"semesterId":"202609"}');
    return response({
      syncSchedule: {
        owner: 'companion',
        handedOver: true,
        semesterId: '202609',
        enabledAt: 1000,
        lastAttemptAt: null,
        unsupported: false,
        semesters: [],
      },
    });
  });
  assert.equal(updatedSchedule.semesterId, '202609');
  assert.equal(await changeSyncSchedule(PORT, TOKEN, 'not-digits', async () => { throw new Error('no fetch'); }), null);
  assert.equal(
    await changeSyncSchedule(PORT, TOKEN, null, async () =>
      response({
        syncSchedule: {
          owner: 'companion',
          handedOver: true,
          semesterId: '202609',
          enabledAt: 1000,
          lastAttemptAt: null,
          unsupported: false,
          semesters: [],
        },
      }),
    ),
    null,
  );
  // Reject inconsistent owner/handedOver/unsupported combinations on read and write acks.
  assert.equal(
    await changeSyncSchedule(PORT, TOKEN, '202609', async () =>
      response({
        syncSchedule: {
          owner: 'chrome',
          handedOver: false,
          semesterId: '202609',
          enabledAt: 1000,
          lastAttemptAt: null,
          unsupported: false,
          semesters: [],
        },
      }),
    ),
    null,
  );
  assert.equal(
    (await readControls(PORT, TOKEN, async () =>
      response({
        version: '0.10.1.8',
        connectionState: 'connected',
        connected: true,
        syncSchedule: {
          owner: 'companion',
          handedOver: false,
          semesterId: '202609',
          enabledAt: 1000,
          lastAttemptAt: null,
          unsupported: true,
          semesters: [],
        },
      }),
    )).syncSchedule,
    null,
  );

  assert.deepEqual(
    await changeAnalytics(PORT, TOKEN, true, async (url, init) => {
      assert.equal(url, `http://127.0.0.1:${PORT}/manage/api/analytics`);
      assert.equal(init.method, 'POST');
      assert.equal(init.body, '{"enabled":true}');
      return response({ analytics: { configured: true, enabled: true, secret: 'x' } });
    }),
    { configured: true, enabled: true },
  );
  assert.equal(
    await changeAnalytics(PORT, TOKEN, true, async () => response({ analytics: { configured: true, enabled: false } })),
    null,
  );
  assert.equal(await changeAnalytics(PORT, TOKEN, 'true', async () => { throw new Error('no fetch'); }), null);

  assert.equal(
    await changeExports(PORT, TOKEN, true, async (url, init) => {
      assert.equal(url, `http://127.0.0.1:${PORT}/manage/api/exports`);
      assert.equal(init.body, '{"allowTemporaryExports":true}');
      return response({ allowTemporaryExports: true, exportTtlMs: 900000 });
    }),
    true,
  );
  assert.equal(
    await changeExports(PORT, TOKEN, false, async () => response({ allowTemporaryExports: true })),
    null,
  );
  assert.equal(await changeExports(47653, TOKEN, true, async () => { throw new Error('prod port rejected'); }), null);

  const update = await requestUpdateCheck(PORT, TOKEN, async (url, init) => {
    assert.equal(url, `http://127.0.0.1:${PORT}/manage/api/check-update`);
    assert.equal(init.method, 'POST');
    return response({
      status: 'update_available',
      currentVersion: '0.10.1.8',
      latestVersion: '0.10.2',
      updateAvailable: true,
      setupUrl: 'https://evil.example',
      message: 'Update\nready\tnow',
    });
  });
  assert.deepEqual(update, {
    status: 'update_available',
    currentVersion: '0.10.1.8',
    latestVersion: '0.10.2',
    updateAvailable: true,
    message: 'Update ready now',
  });
  assert.equal('setupUrl' in update, false);
  assert.equal(
    await requestUpdateCheck(PORT, TOKEN, async () =>
      response({ status: 'update_available', currentVersion: '0.10.1.8', latestVersion: null, updateAvailable: true, message: '' }),
    ),
    null,
  );
  assert.equal(
    await requestUpdateCheck(PORT, TOKEN, async () => response({}, 401)),
    null,
  );
});

test('createControlsReader isolates channel, enforces single pending op, and recovers on failure', async () => {
  const child = new EventEmitter();
  child.connected = true;
  const sent = [];
  child.send = (msg, cb) => {
    sent.push(msg);
    cb?.();
  };
  const reader = createControlsReader(child, 40);
  const p1 = reader.read();
  assert.equal(await reader.setExports(true), null);
  assert.equal(sent.length, 1);
  // Ignore retrieval reply with same id and wrong channel.
  child.emit('message', { id: sent[0].id, enabled: true });
  child.emit('message', { channel: 'controls', id: sent[0].id + 1, value: { wrong: true } });
  child.emit('message', { channel: 'controls', id: sent[0].id, value: { analytics: { configured: true, enabled: false }, allowTemporaryExports: false } });
  assert.deepEqual(await p1, { analytics: { configured: true, enabled: false }, allowTemporaryExports: false });

  const p2 = reader.checkUpdate();
  child.emit('exit', 1);
  assert.equal(await p2, null);
  assert.equal(child.listenerCount('message'), 0);

  const p3 = reader.setAnalytics(false);
  assert.equal(await p3, null); // times out cleanly
  assert.equal(child.listenerCount('message'), 0);

  // Retrieval reader must explicitly ignore controls-channel messages even if they carry `enabled`.
  const retrieval = createRetrievalReader(child, 40);
  const rp = retrieval();
  const rid = sent.length ? child.rawListeners('message').length : 0;
  assert.equal(rid, 1);
  child.emit('message', { channel: 'controls', id: 1, enabled: true, value: null });
  child.emit('message', { id: 1, enabled: false });
  assert.equal(await rp, false);

  // Sync schedule IPC rejects invalid semester IDs and sends valid updates on the controls channel.
  assert.equal(await reader.setSyncSchedule('bad-id'), null);
  const sp = reader.setSyncSchedule('202609');
  assert.equal(sent.at(-1).action, 'sync-schedule-change');
  assert.equal(sent.at(-1).semesterId, '202609');
  child.emit('message', {
    channel: 'controls',
    id: sent.at(-1).id,
    value: {
      syncSchedule: {
        owner: 'companion',
        handedOver: true,
        semesterId: '202609',
        enabledAt: 1000,
        lastAttemptAt: null,
        unsupported: false,
        semesters: [],
      },
    },
  });
  assert.equal((await sp).syncSchedule.semesterId, '202609');
});
