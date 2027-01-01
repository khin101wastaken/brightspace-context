import { randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openSession } from './owner.mjs';
import { root } from './discovery.mjs';
import { loadBackground, saveBackground } from './background.mjs';

const desktop = dirname(fileURLToPath(import.meta.url));

// Each window owns its WebView profile. Only the session that started the
// service can release its vault, even if another window exits first.
export async function withProfile(run, slot = randomBytes(16).toString('hex'), onDemo) {
  await mkdir(root, { recursive: true, mode: 0o700 });
  const profile = await mkdtemp(join(root, 'preview-'));
  let session;
  let demoPort;
  const onReady =
    onDemo &&
    ((config) => {
      demoPort = config.port;
      onDemo(config);
    });
  try {
    session = await openSession(slot, onReady, profile);
    const ownership = session.ownership;
    async function restartCompanion() {
      if (!demoPort || ownership !== 'owned' || session.ownership !== 'owned')
        throw Error('Disposable owner required');
      await session.close();
      session = await openSession(slot, onReady, profile, demoPort);
      if (session.ownership !== 'owned') throw Error('Unexpected companion');
    }
    return await run({
      profile,
      ownership,
      status: () => session.status(),
      readRetrieval: session.readRetrieval,
      changeRetrieval: session.changeRetrieval,
      readControls: session.readControls,
      changeAnalytics: session.changeAnalytics,
      changeExports: session.changeExports,
      changeSyncSchedule: session.changeSyncSchedule,
      checkUpdate: session.checkUpdate,
      restartCompanion,
    });
  } finally {
    await session?.close();
    await rm(profile, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 });
  }
}

export async function launch({
  profile,
  status,
  ownership,
  checkDemo,
  retrieval,
  readRetrieval,
  changeRetrieval,
  readControls,
  changeAnalytics,
  changeExports,
  changeSyncSchedule,
  checkUpdate,
  catalog,
  codex,
  signal,
  preferences = profile,
}) {
  const child = spawn(
    join(desktop, 'src-tauri/target/debug/brightspace-home.exe'),
    ['--isolated-status'],
    {
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'inherit'],
      env: { ...process.env, WEBVIEW2_USER_DATA_FOLDER: join(profile, 'webview') },
    },
  );
  const lines = createInterface({ input: child.stdout });
  child.stdin.on('error', () => lines.close());
  let pending = false;
  lines.on('line', async (line) => {
    const isSyncSchedule = line === 'sync-schedule-off' || /^sync-schedule-set \d{1,64}$/.test(line);
    if (
      pending ||
      (!isSyncSchedule && ![
        'status',
        'catalog',
        'sync',
        'codex',
        'register',
        'retrieval',
        'retrieval-state',
        'retrieval-pause',
        'retrieval-resume',
        'pause',
        'resume',
        'background',
        'background-on',
        'background-off',
        'controls',
        'analytics-on',
        'analytics-off',
        'exports-on',
        'exports-off',
        'check-update',
      ].includes(line))
    )
      return;
    pending = true;
    try {
      if (line === 'background') {
        const enabled = await loadBackground(preferences);
        if (child.stdin.writable) child.stdin.write(enabled ? 'on\n' : 'off\n');
        return;
      }
      if (line === 'background-on' || line === 'background-off') {
        await saveBackground(preferences, line === 'background-on');
        if (child.stdin.writable) child.stdin.write('saved\n');
        return;
      }
      if (
        isSyncSchedule ||
        ['controls', 'analytics-on', 'analytics-off', 'exports-on', 'exports-off', 'check-update'].includes(line)
      ) {
        if (ownership !== 'owned' || checkDemo) throw Error('Owner required');
        let value = null;
        if (line === 'controls') value = await readControls?.();
        else if (line === 'analytics-on' || line === 'analytics-off')
          value = await changeAnalytics?.(line === 'analytics-on');
        else if (line === 'exports-on' || line === 'exports-off')
          value = await changeExports?.(line === 'exports-on');
        else if (line === 'sync-schedule-off') value = await changeSyncSchedule?.(null);
        else if (isSyncSchedule) value = await changeSyncSchedule?.(line.slice('sync-schedule-set '.length));
        else if (line === 'check-update') value = await checkUpdate?.();
        if (!value) throw Error('Controls unavailable');
        if (child.stdin.writable) child.stdin.write(JSON.stringify(value) + '\n');
        return;
      }
      if (['retrieval-state', 'retrieval-pause', 'retrieval-resume'].includes(line)) {
        const owner = ownership === 'owned' && !checkDemo;
        const enabled = !owner ? null : line === 'retrieval-state'
          ? await readRetrieval?.()
          : await changeRetrieval?.(line === 'retrieval-resume');
        const state = enabled === true ? 'enabled' : enabled === false ? 'paused' : 'unknown';
        if (child.stdin.writable) child.stdin.write(state + '\n');
        return;
      }
      if (line !== 'status') {
        if (!catalog || !codex || !checkDemo || ownership !== 'owned') throw Error('Demo required');
        if (['retrieval', 'pause', 'resume'].includes(line)) {
          const enabled = await retrieval(line === 'retrieval' ? 'read' : line);
          if (child.stdin.writable) child.stdin.write(enabled ? 'enabled\n' : 'paused\n');
          return;
        }
        if (line === 'sync' && (!(await retrieval('read')) || (await checkDemo()) !== 'demo-ready'))
          throw Error('Demo retrieval unavailable');
        const data = ['codex', 'register'].includes(line) ? await codex(line) : await catalog(line);
        if (child.stdin.writable) child.stdin.write(JSON.stringify(data) + '\n');
        return;
      }
      const session = checkDemo ? await checkDemo() : 'unknown';
      const result = await status();
      const evidence =
        result.connectionState === 'connected' ? session : checkDemo ? 'demo' : 'unknown';
      if (child.stdin.writable)
        child.stdin.write(
          (result.error ??
            [result.version, result.connectionState, ownership, evidence].join(' ')) + '\n',
        );
    } catch {
      if (child.stdin.writable) child.stdin.write('unavailable\n');
    } finally {
      pending = false;
    }
  });
  const stop = () => {
    if (child.exitCode === null) child.kill();
  };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  signal?.addEventListener('abort', stop, { once: true });
  try {
    await new Promise((resolve, reject) => {
      child.once('error', reject);
      child.once('close', (code, signal) =>
        code === 0
          ? resolve()
          : reject(new Error(`Preview closed unexpectedly (${signal ?? code})`)),
      );
    });
  } finally {
    process.off('SIGINT', stop);
    process.off('SIGTERM', stop);
    signal?.removeEventListener('abort', stop);
    lines.close();
  }
}
