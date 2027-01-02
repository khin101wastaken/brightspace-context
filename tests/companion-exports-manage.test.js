import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createCompanion } from '../companion/server.js';
import { createManagement } from '../companion/manage.js';
import { EXPORT_TTL_MS } from '../companion/exports.js';
import { openVault } from '../companion/vault.js';

function fakeReq(method, urlPath, headers, body) {
  return {
    method,
    url: urlPath,
    headers,
    async *[Symbol.asyncIterator]() {
      if (body !== undefined) yield Buffer.from(body);
    },
  };
}

function fakeRes() {
  const out = { status: 0, headers: {}, body: '' };
  return {
    out,
    setHeader(k, v) {
      out.headers[k.toLowerCase()] = v;
    },
    writeHead(status, h = {}) {
      out.status = status;
      for (const [k, v] of Object.entries(h)) out.headers[k.toLowerCase()] = v;
    },
    end(chunk = '') {
      out.body += chunk.toString();
    },
  };
}

test('manage /manage/api/exports validates auth, origin, headers, size and schema', async () => {
  const token = randomBytes(32).toString('hex');
  const origin = 'http://127.0.0.1:47652';
  let current = false;
  const manage = createManagement({
    token,
    directory: tmpdir(),
    pairingCode: '0123456789',
    getScope: () => ({
      cache: { stats: async () => ({ files: 0, usedBytes: 0, budgetBytes: 100 }), list: async () => [] },
      requests: { pendingDocuments: async () => [] },
    }),
    connected: () => false,
    browserPaired: () => false,
    revoke: () => {},
    getExportsEnabled: () => current,
    setExportsEnabled: async (value) => {
      current = value;
      return { allowTemporaryExports: value };
    },
    exportTtlMs: EXPORT_TTL_MS,
    port: () => 47652,
  });
  const call = async (urlPath, headers, body) => {
    const res = fakeRes();
    await manage(fakeReq('POST', urlPath, headers, body), res, new URL(origin + urlPath));
    return { status: res.out.status, json: JSON.parse(res.out.body) };
  };
  const auth = { authorization: `Bearer ${token}`, origin, 'content-type': 'application/json' };
  assert.equal((await call('/manage/api/exports', { origin, 'content-type': 'application/json' }, '{}')).status, 401);
  assert.equal((await call('/manage/api/exports', { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, '{}')).status, 403);
  assert.equal((await call('/manage/api/exports?library=nyu', auth, JSON.stringify({ allowTemporaryExports: true }))).status, 400);
  assert.equal((await call('/manage/api/exports', { authorization: `Bearer ${token}`, origin }, JSON.stringify({ allowTemporaryExports: true }))).status, 400);
  assert.equal((await call('/manage/api/exports', auth, 'x'.repeat(129))).status, 413);
  for (const bad of ['{}', '{"allowTemporaryExports":"true"}', '{"allowTemporaryExports":true,"extra":1}', '[]', 'null', '{bad']) {
    assert.equal((await call('/manage/api/exports', auth, bad)).status, 400);
  }
  const enabled = await call('/manage/api/exports', auth, JSON.stringify({ allowTemporaryExports: true }));
  assert.deepEqual(enabled, { status: 200, json: { allowTemporaryExports: true, exportTtlMs: EXPORT_TTL_MS } });
  assert.equal(current, true);
});

test('createManagement omits export state and returns 503 when export handlers are absent', async () => {
  const token = randomBytes(32).toString('hex');
  const origin = 'http://127.0.0.1:47652';
  const manage = createManagement({
    token,
    directory: tmpdir(),
    pairingCode: '0123456789',
    getScope: () => ({
      cache: { stats: async () => ({ files: 0, usedBytes: 0, budgetBytes: 100 }), list: async () => [] },
      requests: { pendingDocuments: async () => [] },
    }),
    connected: () => false,
    browserPaired: () => false,
    revoke: () => {},
    port: () => 47652,
  });
  const res1 = fakeRes();
  await manage(
    fakeReq('GET', '/manage/api/status?library=nyu', { authorization: `Bearer ${token}` }),
    res1,
    new URL(origin + '/manage/api/status?library=nyu'),
  );
  assert.equal(res1.out.status, 200);
  assert.equal('allowTemporaryExports' in JSON.parse(res1.out.body), false);
  const res2 = fakeRes();
  await manage(
    fakeReq('POST', '/manage/api/exports', { authorization: `Bearer ${token}`, origin, 'content-type': 'application/json' }, '{"allowTemporaryExports":true}'),
    res2,
    new URL(origin + '/manage/api/exports'),
  );
  assert.equal(res2.out.status, 503);
});

test('GET /manage/api/codex requires auth and reports missing, configured, and conflict without writing', async (t) => {
  const codexHome = await mkdtemp(path.join(tmpdir(), 'bs-manage-codex-'));
  const origCodexHome = process.env.CODEX_HOME;
  process.env.CODEX_HOME = codexHome;
  t.after(async () => {
    if (origCodexHome === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = origCodexHome;
    await rm(codexHome, { recursive: true, force: true });
  });
  const token = randomBytes(32).toString('hex');
  const origin = 'http://127.0.0.1:47652';
  const manage = createManagement({
    token,
    directory: codexHome,
    pairingCode: '0123456789',
    getScope: () => ({
      cache: { stats: async () => ({ files: 0, usedBytes: 0, budgetBytes: 100 }), list: async () => [] },
      requests: { pendingDocuments: async () => [] },
    }),
    connected: () => false,
    browserPaired: () => false,
    revoke: () => {},
    port: () => 47652,
  });
  const call = async (method, headers = {}) => {
    const res = fakeRes();
    await manage(fakeReq(method, '/manage/api/codex?library=nyu', headers), res, new URL(origin + '/manage/api/codex?library=nyu'));
    return { status: res.out.status, json: JSON.parse(res.out.body) };
  };
  assert.equal((await call('GET')).status, 401);
  assert.equal((await call('GET', { authorization: `Bearer ${'0'.repeat(64)}` })).status, 401);
  const auth = { authorization: `Bearer ${token}`, origin };
  assert.deepEqual(await call('GET', auth), { status: 200, json: { state: 'missing' } });
  await assert.rejects(stat(path.join(codexHome, 'config.toml')), { code: 'ENOENT' });
  assert.deepEqual(await call('POST', auth), { status: 200, json: { state: 'added' } });
  assert.deepEqual(await call('GET', auth), { status: 200, json: { state: 'configured' } });
  assert.deepEqual(await call('POST', auth), { status: 200, json: { state: 'configured' } });
});

test('management exports toggle persists in vault, revokes plaintext exports, and serializes writes', async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'bs-manage-exports-'));
  const vault = await openVault(dir);
  const token = randomBytes(32).toString('hex');
  const pdf = Buffer.from('%PDF-1.4\n%test\n%%EOF\n');
  let app = await createCompanion({ directory: dir, port: 0, vault, managementToken: token, analyticsOptions: { endpoint: '' } });
  t.after(async () => {
    await app?.close();
    await rm(dir, { recursive: true, force: true });
  });
  const headers = { Authorization: `Bearer ${token}`, Origin: app.url, 'Content-Type': 'application/json' };
  const initial = await (await fetch(app.url + '/manage/api/status?library=nyu', { headers })).json();
  assert.equal(initial.allowTemporaryExports, false);
  assert.equal(initial.exportTtlMs, EXPORT_TTL_MS);

  const pair = await (await fetch(app.url + '/v1/pair', {
    method: 'POST',
    headers: { Origin: 'chrome-extension://abcdefghijklmnopabcdefghijklmnop', 'Content-Type': 'application/json' },
    body: JSON.stringify({ code: app.pairingCode }),
  })).json();
  const stored = await app.cache.put(
    { courseId: '100', topicId: '20', courseTitle: 'Test', title: 'Doc', modulePath: ['W1'], sourceUrl: 'https://brightspace.nyu.edu/content/enforced/100/sample.pdf', lastModifiedAt: '2026-01-01T00:00:00Z' },
    pdf,
  );
  const blockedExport = await fetch(app.url + '/v1/cache/exports', {
    method: 'POST',
    headers: { Origin: 'chrome-extension://abcdefghijklmnopabcdefghijklmnop', Authorization: `Bearer ${pair.token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: stored.entry.id, acknowledgePlaintext: true }),
  });
  assert.equal(blockedExport.status, 409);

  // Overlapping toggle ends disabled and cleans created exports.
  const on = await fetch(app.url + '/manage/api/exports', { method: 'POST', headers, body: JSON.stringify({ allowTemporaryExports: true }) });
  assert.equal(on.status, 200);
  const exported = await (await fetch(app.url + '/v1/cache/exports', {
    method: 'POST',
    headers: { Origin: 'chrome-extension://abcdefghijklmnopabcdefghijklmnop', Authorization: `Bearer ${pair.token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: stored.entry.id, acknowledgePlaintext: true }),
  })).json();
  assert.equal((await stat(exported.localPath)).isFile(), true);

  // Restart with a freshly opened encrypted vault preserves enabled setting.
  await app.close();
  const reopenedVault = await openVault(dir);
  app = await createCompanion({ directory: dir, port: 0, vault: reopenedVault, managementToken: token, analyticsOptions: { endpoint: '' } });
  const headers2 = { Authorization: `Bearer ${token}`, Origin: app.url, 'Content-Type': 'application/json' };
  const afterRestart = await (await fetch(app.url + '/manage/api/status?library=nyu', { headers: headers2 })).json();
  assert.equal(afterRestart.allowTemporaryExports, true);

  const [r1, r2] = await Promise.all([
    fetch(app.url + '/manage/api/exports', { method: 'POST', headers: headers2, body: JSON.stringify({ allowTemporaryExports: true }) }),
    fetch(app.url + '/manage/api/exports', { method: 'POST', headers: headers2, body: JSON.stringify({ allowTemporaryExports: false }) }),
  ]);
  assert.equal(r1.status, 200);
  assert.equal(r2.status, 200);
  const finalStatus = await (await fetch(app.url + '/manage/api/status?library=nyu', { headers: headers2 })).json();
  assert.equal(finalStatus.allowTemporaryExports, false);
  await assert.rejects(stat(exported.localPath), { code: 'ENOENT' });

  // Failed enable write must not leave persisted consent enabled after restart.
  const failingVault = {
    readJson: (...args) => reopenedVault.readJson(...args),
    read: (...args) => reopenedVault.read(...args),
    write: (...args) => reopenedVault.write(...args),
    remove: (...args) => reopenedVault.remove(...args),
    credential: (...args) => reopenedVault.credential(...args),
    browserKey: (...args) => reopenedVault.browserKey(...args),
    writeJson: async (name, value) => {
      if (name === 'settings.json') throw new Error('synthetic write failure');
      return reopenedVault.writeJson(name, value);
    },
  };
  await app.close();
  app = await createCompanion({ directory: dir, port: 0, vault: failingVault, managementToken: token, analyticsOptions: { endpoint: '' } });
  const headers3 = { Authorization: `Bearer ${token}`, Origin: app.url, 'Content-Type': 'application/json' };
  const failedEnable = await fetch(app.url + '/manage/api/exports', { method: 'POST', headers: headers3, body: JSON.stringify({ allowTemporaryExports: true }) });
  assert.equal(failedEnable.status, 500);
  const statusAfterFail = await (await fetch(app.url + '/manage/api/status?library=nyu', { headers: headers3 })).json();
  assert.equal(statusAfterFail.allowTemporaryExports, false);
  const pair3 = await (await fetch(app.url + '/v1/pair', {
    method: 'POST',
    headers: { Origin: 'chrome-extension://abcdefghijklmnopabcdefghijklmnop', 'Content-Type': 'application/json' },
    body: JSON.stringify({ code: app.pairingCode }),
  })).json();
  const stillBlocked = await fetch(app.url + '/v1/cache/exports', {
    method: 'POST',
    headers: { Origin: 'chrome-extension://abcdefghijklmnopabcdefghijklmnop', Authorization: `Bearer ${pair3.token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: stored.entry.id, acknowledgePlaintext: true }),
  });
  assert.equal(stillBlocked.status, 409);

  // Failed disable write must still stop exports and remove existing plaintext files immediately.
  await reopenedVault.writeJson('settings.json', { allowTemporaryExports: true });
  await app.close();
  app = await createCompanion({ directory: dir, port: 0, vault: failingVault, managementToken: token, analyticsOptions: { endpoint: '' } });
  const headers4 = { Authorization: `Bearer ${token}`, Origin: app.url, 'Content-Type': 'application/json' };
  const pair4 = await (await fetch(app.url + '/v1/pair', {
    method: 'POST',
    headers: { Origin: 'chrome-extension://abcdefghijklmnopabcdefghijklmnop', 'Content-Type': 'application/json' },
    body: JSON.stringify({ code: app.pairingCode }),
  })).json();
  const createdBeforeFail = await (await fetch(app.url + '/v1/cache/exports', {
    method: 'POST',
    headers: { Origin: 'chrome-extension://abcdefghijklmnopabcdefghijklmnop', Authorization: `Bearer ${pair4.token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: stored.entry.id, acknowledgePlaintext: true }),
  })).json();
  assert.equal((await stat(createdBeforeFail.localPath)).isFile(), true);
  const failedDisable = await fetch(app.url + '/manage/api/exports', { method: 'POST', headers: headers4, body: JSON.stringify({ allowTemporaryExports: false }) });
  assert.equal(failedDisable.status, 500);
  const statusAfterDisableFail = await (await fetch(app.url + '/manage/api/status?library=nyu', { headers: headers4 })).json();
  assert.equal(statusAfterDisableFail.allowTemporaryExports, false);
  await assert.rejects(stat(createdBeforeFail.localPath), { code: 'ENOENT' });
  const blockedAfterDisableFail = await fetch(app.url + '/v1/cache/exports', {
    method: 'POST',
    headers: { Origin: 'chrome-extension://abcdefghijklmnopabcdefghijklmnop', Authorization: `Bearer ${pair4.token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: stored.entry.id, acknowledgePlaintext: true }),
  });
  assert.equal(blockedAfterDisableFail.status, 409);
});
