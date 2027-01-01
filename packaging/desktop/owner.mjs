import { fork } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { probe, root, endpoint } from './discovery.mjs';
import { acquire } from './lifecycle.mjs';
import { selectCompanion } from './discovery-policy.mjs';
import { createRetrievalReader } from './retrieval-reader.mjs';
import { createControlsReader } from './controls-reader.mjs';

async function start(slot, onDemo, profile, port) {
  if (onDemo && (!profile || join(root, basename(profile)) !== profile))
    throw Error('Invalid demo profile');
  const child = fork(
    new URL('./companion-child.mjs', import.meta.url),
    onDemo ? [slot, 'demo', basename(profile), String(port)] : [slot],
    {
      execArgv: ['--no-use-env-proxy'],
      windowsHide: true,
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    },
  );
  // With ignored stdio and an explicitly disconnected Windows IPC channel,
  // exit is the reliable completion event. Spawn errors have no exit event.
  const exited = new Promise((resolve) => {
    child.once('exit', resolve);
    child.once('error', () => {
      if (!child.pid) resolve(null);
    });
  });
  const stop = async () => {
    if (child.connected) child.disconnect();
    const timer = setTimeout(() => {
      if (child.exitCode === null && child.signalCode === null) child.kill();
    }, 12000);
    try {
      if ((await exited) !== 0) throw Error('Service exit failed');
    } finally {
      clearTimeout(timer);
    }
  };
  let timer;
  try {
    const outcome = await new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(Error('Service timeout')), 20000);
      child.once('message', resolve);
      child.on('error', reject);
      exited.then(() => reject(Error('Service exited')));
    });
    if (outcome === 'busy') {
      await exited;
      throw Object.assign(Error('Profile busy'), { code: 'EADDRINUSE' });
    }
    if (onDemo) {
      if (
        !Number.isInteger(outcome?.port) ||
        outcome.port < 1024 ||
        outcome.port > 65535 ||
        outcome.port === 47653 ||
        (port !== 0 && outcome.port !== port) ||
        !/^[a-f0-9]{10}$/.test(outcome.code)
      )
        throw Error('Invalid demo');
      let pending = false;
      onDemo({
        ...outcome,
        async request(action) {
          if (!['catalog', 'sync', 'codex', 'register'].includes(action))
            throw Error('Invalid action');
          if (pending || !child.connected) throw Error('Catalog unavailable');
          pending = true;
          const reply = Promise.withResolvers();
          child.once('message', reply.resolve);
          const timeout = setTimeout(() => reply.reject(Error('Catalog timeout')), 2500);
          try {
            child.send(action);
            const value = await reply.promise;
            pending = false;
            if (!value) throw Error('Invalid demo response');
            return value;
          } finally {
            clearTimeout(timeout);
            child.off('message', reply.resolve);
          }
        },
      });
    } else if (outcome !== 'ready') throw Error('Unexpected service response');
    const handle = await probe(slot);
    if (!handle || !child.connected) throw Error('Missing service');
    return {
      ...handle,
      stop,
      retrieval: onDemo ? undefined : createRetrievalReader(child),
      controls: onDemo ? undefined : createControlsReader(child),
    };
  } catch (error) {
    await stop();
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

export async function openSession(slot, onDemo, profile, port = 0, legacy) {
  endpoint(slot);
  if (slot.startsWith('demo-') !== (typeof onDemo === 'function')) throw Error('Profile mismatch');
  await mkdir(root, { recursive: true, mode: 0o700 });
  let owned;
  const session = await acquire({
    probe: () => selectCompanion(() => probe(slot), legacy),
    start: async () => {
      owned = await start(slot, onDemo, profile, port);
      return owned;
    },
  });
  if (!owned?.retrieval || !owned?.controls) return session;
  return Object.freeze({
    ...session,
    readRetrieval: () => owned.retrieval(),
    changeRetrieval: (enabled) => (typeof enabled === 'boolean' ? owned.retrieval(enabled) : null),
    readControls: () => owned.controls.read(),
    changeAnalytics: (enabled) =>
      typeof enabled === 'boolean' ? owned.controls.setAnalytics(enabled) : null,
    changeExports: (enabled) =>
      typeof enabled === 'boolean' ? owned.controls.setExports(enabled) : null,
    changeSyncSchedule: (semesterId) =>
      semesterId === null || (typeof semesterId === 'string' && /^\d{1,64}$/.test(semesterId))
        ? owned.controls.setSyncSchedule(semesterId)
        : null,
    checkUpdate: () => owned.controls.checkUpdate(),
  });
}
