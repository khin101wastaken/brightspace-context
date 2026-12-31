import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createInterface } from 'node:readline/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { exerciseLifecycle } from './lifecycle-matrix.mjs';
import { launch, withProfile } from './isolated.mjs';
import { openSession } from './owner.mjs';
import { probe, root } from './discovery.mjs';

const script = fileURLToPath(new URL('./test-lifecycle.ps1', import.meta.url));
// Command Prompt may have no PowerShell 7 on PATH. Use the Windows inbox host.
const windowsPowerShell = join(
  process.env.SystemRoot,
  'System32/WindowsPowerShell/v1.0/powershell.exe',
);
const shell = existsSync(windowsPowerShell) ? windowsPowerShell : 'pwsh.exe';

async function native(action, pid = 0, handle = 0) {
  const { stdout } = await promisify(execFile)(
    shell,
    [
      '-NoProfile',
      '-ExecutionPolicy',
      'RemoteSigned',
      '-File',
      script,
      '-Launcher',
      String(process.pid),
      '-Action',
      action,
      '-Target',
      String(pid),
      '-Handle',
      String(handle),
    ],
    { windowsHide: true, timeout: 24000 },
  );
  return stdout.trim();
}

async function open(scenario) {
  const slot = randomUUID();
  const owner = scenario.separateOwner ? await openSession(slot) : null;
  const controller = new AbortController();
  const ready = Promise.withResolvers();
  let finished = false;
  let failure;
  let profile;
  const desktop = withProfile(async (session) => {
    profile = session.profile;
    assert.equal(session.ownership, scenario.ownership);
    ready.resolve();
    await launch({ ...session, preferences: scenario.preferences, signal: controller.signal });
  }, slot)
    .catch((error) => {
      failure = error;
      ready.reject(error);
    })
    .finally(() => {
      finished = true;
    });
  let pid;
  let handle;
  let hidden = false;
  let identity;
  async function waitForExit() {
    for (let i = 0; i < 120 && !finished; i++) await delay(100);
    if (failure) throw failure;
    assert.ok(finished, 'Preview did not exit and clean up');
  }
  async function dispose() {
    try {
      if (hidden && !finished) {
        await native('restore', pid, handle);
        await waitForExit();
      }
    } finally {
      // Only a still-running test window needs an explicit teardown.
      if (!finished) controller.abort();
      await desktop;
      await owner?.close();
    }
    if (profile) await assert.rejects(access(profile), { code: 'ENOENT' });
    assert.equal(await probe(slot), null);
  }
  try {
    await ready.promise;
    [pid, handle] = (await native(scenario.ownership)).split(':').map(Number);
    assert.ok(Number.isSafeInteger(pid) && pid > 0);
    assert.ok(Number.isSafeInteger(handle) && handle > 0);
    identity = await probe(slot);
    await identity.status();
  } catch (error) {
    await dispose();
    throw error;
  }
  return {
    configure: (background) => native(background ? 'enable' : 'disable', pid),
    waitForExit,
    async act(action) {
      if (action.startsWith('tray-')) {
        const result = await native(action, pid, handle);
        if (action === 'tray-quit') await waitForExit();
        return result;
      }
      await native(action, pid);
      if (action === 'quit' || (action === 'close' && !scenario.background)) await waitForExit();
    },
    async observe() {
      if (failure) throw failure;
      const window = finished ? 'exited' : await native('observe', pid, handle);
      hidden = window === 'hidden';
      const service = !!(await probe(slot));
      const sameOwner = service && !!(await identity.status());
      const observerAlive = !!owner && !!(await owner.status());
      console.log(scenario.id, window, service ? 'service running' : 'service stopped');
      return { window, service, sameOwner, observerAlive };
    },
    dispose,
  };
}

async function checkPreferences() {
  await mkdir(root, { recursive: true });
  const preferences = await mkdtemp(join(root, 'settings-'));
  const file = join(preferences, 'background.json');
  try {
    await writeFile(file, '{"version":0,"keepRunning":false}');
    for (const [action, expected] of [
      ['enable', true],
      ['saved-on', true],
      ['turn-off', false],
      ['saved-off', false],
      ['invalid', false],
    ]) {
      const future = '{"version":2,"background":true}';
      if (action === 'invalid') await writeFile(file, future);
      const preview = await open({
        id: action,
        ownership: 'owned',
        preferences,
        background: action === 'saved-on',
      });
      try {
        await preview.act(action);
        if (action === 'saved-on') {
          await preview.act('close');
          assert.equal((await preview.observe()).window, 'hidden');
        } else {
          await preview.act(action === 'enable' ? 'quit' : 'close');
          assert.equal((await preview.observe()).window, 'exited');
        }
        const data = await readFile(file, 'utf8');
        if (action === 'invalid') assert.equal(data, future);
        else assert.deepEqual(JSON.parse(data), { version: 1, background: expected });
      } finally {
        await preview.dispose();
      }
    }
  } finally {
    await rm(preferences, { recursive: true, force: true });
  }
  console.log('Background migration, relaunch and future-version checks passed');
}

if (process.argv[2] === '--preferences') {
  await checkPreferences();
} else if (['--tray', '--manual-tray'].includes(process.argv[2])) {
  const manual = process.argv[2] === '--manual-tray';
  if (manual && !process.stdin.isTTY) throw Error('Use an interactive Windows terminal');
  let cancelled = false;
  const preview = await open({
    id: 'tray',
    ownership: 'existing',
    separateOwner: true,
    background: true,
  });
  try {
    await preview.configure(true);
    const icon = await preview.act('tray-icon');
    console.log('Windows shell icon:', icon);
    const input = manual ? createInterface({ input: process.stdin, output: process.stdout }) : null;
    try {
      for (const [action, window] of [
        ['close', 'hidden'],
        ['tray-open', 'visible'],
        ['tray-quit', 'exited'],
      ]) {
        if (input && action !== 'close') {
          const item = action === 'tray-open' ? 'Open preview' : 'Quit preview';
          const answer = await input.question(
            `Right-click Brightspace Context · Isolated preview in the Windows tray (check hidden icons too), choose ${item}, then press Enter here. Type q to stop and clean up. `,
          );
          if (answer.trim().toLowerCase() === 'q') {
            cancelled = true;
            break;
          }
          if (action === 'tray-quit') await preview.waitForExit();
        } else {
          await preview.act(action);
        }
        const state = await preview.observe();
        if (state.window === 'exited' && action === 'tray-open') {
          throw Error('Preview exited before reopening. Check the Tray selected line above.');
        }
        assert.deepEqual(state, {
          window,
          service: true,
          sameOwner: true,
          observerAlive: true,
        });
      }
    } finally {
      input?.close();
    }
  } catch (error) {
    await preview.dispose().catch(() => {});
    throw error;
  }
  await preview.dispose();
  console.log(
    cancelled
      ? 'Tray check cancelled. Cleanup complete.'
      : 'Tray menu and independent owner checks passed',
  );
} else {
  const passed = await exerciseLifecycle({ open });
  for (const scenario of passed) console.log('Windows lifecycle passed:', scenario.id);
}
