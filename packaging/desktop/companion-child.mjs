// Only the parent IPC channel controls lifetime. The discovery pipe has no
// stop, pairing, registration, filesystem or arbitrary HTTP operations.
import { createServer } from 'node:net';
import { generateKeyPairSync, sign, randomBytes } from 'node:crypto';
import { mkdtemp, rm, writeFile, rename, readFile } from 'node:fs/promises';
import { prepareDemo } from './stage-demo.mjs';
import { parse } from 'smol-toml';
import { registrationState } from './registration.mjs';
import { join } from 'node:path';
import { once } from 'node:events';
import { createCompanion } from '../../companion/server.js';
import {
  readStatus,
  changeRetrieval,
  readControls,
  changeAnalytics,
  changeExports,
  changeSyncSchedule,
  requestUpdateCheck,
} from './status.mjs';
import { projectCatalog } from './catalog-view.mjs';
import { endpoint, receive, root } from './discovery.mjs';

async function registration(app, token, directory, action) {
  const expected = {
    directory,
    port: app.server.address().port,
    command: process.execPath,
    script: join(directory, '..', 'runtime', 'mcp', 'start.js'),
  };
  const config = join(process.env.CODEX_HOME, 'config.toml');
  async function state() {
    try {
      const source = await readFile(config, 'utf8');
      if (source.length > 65536) return 'conflict';
      return registrationState(parse(source.replace(/^\uFEFF/, '')), expected);
    } catch (error) {
      return error.code === 'ENOENT' ? 'missing' : 'conflict';
    }
  }
  const before = await state();
  if (action !== 'register' || before !== 'missing') return before;
  const response = await fetch(app.url + '/manage/api/codex?library=demo', {
    method: 'POST',
    headers: { Origin: app.url, Authorization: 'Bearer ' + token },
    redirect: 'error',
    credentials: 'omit',
    signal: AbortSignal.timeout(2000),
  });
  if (!response.ok || !['added', 'configured'].includes((await response.json()).state))
    throw Error('Registration failed');
  return state();
}

async function serve(slot) {
  const demo = process.argv[3] === 'demo';
  const profile = process.argv[4];
  const requestedPort = demo ? Number(process.argv[5]) : 0;
  if (
    demo &&
    (!/^preview-[a-zA-Z0-9]{6}$/.test(profile) ||
      !slot.startsWith('demo-') ||
      !Number.isInteger(requestedPort) ||
      requestedPort < 0 ||
      requestedPort > 65535 ||
      requestedPort === 47653 ||
      (requestedPort && requestedPort < 1024))
  )
    throw Error('Invalid demo');
  const { pipe, publicKey } = endpoint(slot);
  const keys = generateKeyPairSync('ed25519');
  const token = randomBytes(32).toString('hex');
  const { promise: ready, resolve } = Promise.withResolvers();
  const { promise: quit, resolve: stop } = Promise.withResolvers();
  process.once('disconnect', stop);
  process.once('SIGTERM', stop);
  process.once('SIGINT', stop);
  process.on('message', (msg) => {
    if (msg === 'stop') stop();
  });
  if (!process.connected) return;
  let closing = false;
  let reading;
  const server = createServer(async (socket) => {
    try {
      const nonce = await receive(socket, 1500);
      if (!/^[a-f0-9]{64}$/.test(nonce)) throw Error();
      const port = await ready;
      if (!port || closing) throw Error();
      reading ??= readStatus(port, token, fetch, demo ? 'demo' : 'nyu').finally(() => {
        reading = null;
      });
      const health = await reading;
      if (health.error || closing) throw Error();
      const body = health.version + ' ' + health.connectionState;
      const signature = sign(null, Buffer.from(nonce + ' ' + body), keys.privateKey);
      socket.end(body + ' ' + signature.toString('base64') + '\n');
      socket.setTimeout(1000, () => socket.destroy());
    } catch {
      socket.destroy();
    }
  });
  server.maxConnections = 16;
  // The kernel grants this name to one contender before any vault is opened.
  try {
    server.listen({ path: pipe, exclusive: true });
    await once(server, 'listening');
  } catch (e) {
    if (e.code !== 'EADDRINUSE') throw e;
    process.send?.('busy');
    return;
  }
  let directory, app;
  try {
    directory = demo ? join(root, profile) : await mkdtemp(join(root, 'service-'));
    process.env.CODEX_HOME = join(directory, 'codex');
    const staging = join(directory, 'identity.pub');
    await writeFile(staging, keys.publicKey.export({ type: 'spki', format: 'der' }));
    await rename(staging, publicKey);
    const service = demo ? await prepareDemo(directory, requestedPort) : { createCompanion, port: 0 };
    app = await service.createCompanion({
      directory: join(directory, 'companion'),
      managementToken: token,
      port: service.port,
      analyticsOptions: { endpoint: '' },
    });
    const port = app.server.address().port;
    if (port === 47653) throw Error();
    resolve(port);
    // The ephemeral code goes only to our parent, never the discovery socket.
    if (demo) {
      // Only the fictional semester can be queued through private IPC.
      let requestId;
      process.on('message', async (action) => {
        if (closing || !['catalog', 'sync', 'codex', 'register'].includes(action)) return;
        try {
          if (action === 'codex' || action === 'register') {
            const state = await registration(app, token, join(directory, 'companion'), action);
            if (process.connected) process.send(state);
            return;
          }
          const { requests, catalog } = app.demo;
          if (action === 'sync') {
            const job = await requests.syncRequest({ semesterId: '990001', retry: true });
            requestId = job.requestId;
          }
          const job = requestId && (await requests.get(requestId));
          const saved = projectCatalog(await catalog.read());
          if (
            job?.state === 'ready' &&
            (!saved ||
              saved.semesterId !== job.result.semesterId ||
              saved.complete !== job.result.complete ||
              saved.courses.length !== job.result.courses)
          ) {
            throw Error('Catalog mismatch');
          }
          const restored = !saved
            ? 'idle'
            : saved.complete === saved.courses.length
              ? 'ready'
              : 'failed';
          if (process.connected) process.send({ state: job?.state ?? restored, saved });
        } catch {
          if (process.connected) process.send(null);
        }
      });
    } else {
      // Only the owning launcher can control retrieval, privacy, exports, or updates.
      // Discovery stays health-only.
      process.on('message', async (message) => {
        if (closing || !message || typeof message !== 'object') return;
        const { action, id } = message;
        if (!Number.isSafeInteger(id) || id < 1) return;
        if (action === 'retrieval-state' || action === 'retrieval-change') {
          const enabled = action === 'retrieval-change'
            ? await changeRetrieval(port, token, message.enabled)
            : (await readStatus(port, token)).automaticRetrieval ?? null;
          if (!closing && process.connected) process.send({ id, enabled });
          return;
        }
        if (action === 'controls-read') {
          const value = await readControls(port, token);
          if (!closing && process.connected) {
            process.send({ channel: 'controls', id, value: value.error ? null : value });
          }
          return;
        }
        if (action === 'analytics-change') {
          const analytics = await changeAnalytics(port, token, message.enabled);
          if (!closing && process.connected) {
            process.send({ channel: 'controls', id, value: analytics ? { analytics } : null });
          }
          return;
        }
        if (action === 'exports-change') {
          const allowTemporaryExports = await changeExports(port, token, message.enabled);
          if (!closing && process.connected) {
            process.send({
              channel: 'controls',
              id,
              value: typeof allowTemporaryExports === 'boolean' ? { allowTemporaryExports } : null,
            });
          }
          return;
        }
        if (action === 'sync-schedule-change') {
          const syncSchedule = await changeSyncSchedule(port, token, message.semesterId);
          if (!closing && process.connected) {
            process.send({
              channel: 'controls',
              id,
              value: syncSchedule ? { syncSchedule } : null,
            });
          }
          return;
        }
        if (action === 'check-update') {
          const value = await requestUpdateCheck(port, token);
          if (!closing && process.connected) {
            process.send({ channel: 'controls', id, value });
          }
        }
      });
    }
    if (process.connected) process.send(demo ? { port, code: app.pairingCode } : 'ready');
    await quit;
  } finally {
    closing = true;
    resolve(null);
    try {
      await reading;
      await app?.close();
      await rm(publicKey, { force: true });
      if (directory && !demo)
        await rm(directory, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 });
    } finally {
      server.close();
    }
  }
}

if (!process.send) throw Error('Private launcher required');
try {
  await serve(process.argv[2]);
} catch {
  process.exitCode = 1;
} finally {
  if (process.connected) process.disconnect();
}
