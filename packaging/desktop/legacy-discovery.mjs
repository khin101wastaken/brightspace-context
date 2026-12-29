import { execFile } from 'node:child_process';
import { createConnection } from 'node:net';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const script = fileURLToPath(new URL('./legacy-fixture.ps1', import.meta.url));

// Only a refused connection establishes absence. Never send credentials or
// HTTP requests to an unverified listener, even if it looks like a companion.
function listener(port) {
  return new Promise((resolve, reject) => {
    const socket = createConnection({ host: '127.0.0.1', port });
    socket.setTimeout(1500, () => socket.destroy(new Error('Timeout')));
    socket.once('connect', () => {
      socket.destroy();
      resolve('occupied');
    });
    socket.once('error', (error) => {
      if (error.code === 'ECONNREFUSED') resolve('clear');
      else reject(error);
    });
  });
}

export function legacyFixture(slot, port) {
  if (
    process.platform !== 'win32' ||
    !/^[0-9a-f-]{36}$/.test(slot) ||
    !Number.isInteger(port) ||
    port < 1024 ||
    port > 65535 ||
    port === 47653
  )
    throw Error('Invalid isolated fixture');
  return async () => {
    const { stdout } = await promisify(execFile)(
      'pwsh.exe',
      ['-NoProfile', '-File', script, '-Slot', slot],
      { windowsHide: true, timeout: 8000, maxBuffer: 1024 },
    );
    const state = stdout.trim();
    return state === 'clear' ? listener(port) : state;
  };
}
