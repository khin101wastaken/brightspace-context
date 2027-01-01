import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createConnection } from 'node:net';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { LEGACY_COMPANION_PORT, inspectLegacy } from './legacy-policy.mjs';

const execFileAsync = promisify(execFile);
const checkScript = fileURLToPath(new URL('./legacy-check.ps1', import.meta.url));
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function powerShellExecutable(env = process.env, exists = existsSync) {
  const systemRoot = env?.SystemRoot;
  if (typeof systemRoot === 'string' && systemRoot.length > 0) {
    const inbox = join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    if (exists(inbox)) return inbox;
  }
  return 'pwsh.exe';
}

// Only a refused connection establishes absence. Never send credentials or
// HTTP requests to an unverified listener, even if it looks like a companion.
function probeListener(port) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (state) => {
      if (settled) return;
      settled = true;
      resolve(state);
    };
    const socket = createConnection({ host: '127.0.0.1', port, family: 4 });
    // Windows loopback SYN retries can take ~2s before returning ECONNREFUSED.
    socket.setTimeout(3500, () => {
      socket.destroy();
      finish('unknown');
    });
    socket.once('connect', () => {
      socket.destroy();
      finish('occupied');
    });
    socket.once('error', (error) => {
      socket.destroy();
      finish(error?.code === 'ECONNREFUSED' ? 'clear' : 'unknown');
    });
    socket.once('close', () => finish('unknown'));
  });
}

async function probeMutex(extraArgs) {
  try {
    const { stdout } = await execFileAsync(
      powerShellExecutable(),
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'RemoteSigned', '-File', checkScript, ...extraArgs],
      { windowsHide: true, timeout: 8000, maxBuffer: 1024 },
    );
    const state = stdout.trim();
    return state === 'clear' || state === 'occupied' ? state : 'unknown';
  } catch {
    return 'unknown';
  }
}

function validateFixture(slot, port) {
  if (
    process.platform !== 'win32' ||
    typeof slot !== 'string' ||
    !UUID_RE.test(slot) ||
    !Number.isInteger(port) ||
    port < 1024 ||
    port > 65535 ||
    port === LEGACY_COMPANION_PORT
  )
    throw Error('Invalid isolated fixture');
}

function toPolicyState(result) {
  if (result.state === 'clear') return 'clear';
  if (result.state === 'occupied') return 'occupied';
  throw new Error('Legacy check unavailable');
}

export function inspectLegacyFixture(slot, port) {
  validateFixture(slot, port);
  return () =>
    inspectLegacy(async () => {
      const [mutex, listener] = await Promise.all([
        probeMutex(['-FixtureSlot', slot]),
        probeListener(port),
      ]);
      return { mutex, listener };
    });
}

export function inspectLegacyProduction() {
  if (process.platform !== 'win32') throw Error('Windows legacy tray check requires win32');
  return inspectLegacy(async () => {
    const [mutex, listener] = await Promise.all([
      probeMutex([]),
      probeListener(LEGACY_COMPANION_PORT),
    ]);
    return { mutex, listener };
  });
}

export function legacyProduction() {
  if (process.platform !== 'win32') throw Error('Windows legacy tray check requires win32');
  return async () => toPolicyState(await inspectLegacyProduction());
}

export function legacyFixture(slot, port) {
  const inspect = inspectLegacyFixture(slot, port);
  return async () => toPolicyState(await inspect());
}
