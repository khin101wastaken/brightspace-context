import { createHash, randomBytes, verify, createPublicKey } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createConnection } from 'node:net';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

export const root = fileURLToPath(new URL('../../.cache/desktop-status/', import.meta.url));

// A slot identifies one isolated preview group, never a production directory.
export function endpoint(slot) {
  if (typeof slot !== 'string' || !/^[a-z0-9-]{1,48}$/.test(slot))
    throw Error('Invalid isolated profile');
  const id = createHash('sha256')
    .update(root + slot)
    .digest('hex')
    .slice(0, 32);
  const name = 'brightspace-preview-' + id;
  return {
    pipe: process.platform === 'win32' ? '\\\\.\\pipe\\' + name : join(tmpdir(), name + '.sock'),
    publicKey: join(root, name + '.pub'),
  };
}

// One bounded line per connection, with an absolute deadline even for a slow peer.
export function receive(socket, timeout) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => socket.destroy(), timeout);
    let data = '';
    socket.setEncoding('ascii');
    socket.on('error', () => socket.destroy());
    socket.on('close', () => {
      clearTimeout(timer);
      reject(Error('Incomplete reply'));
    });
    socket.on('data', (chunk) => {
      data += chunk;
      if (data.length > 256) socket.destroy();
      else if (data.includes('\n')) {
        clearTimeout(timer);
        socket.pause();
        resolve(data.trimEnd());
      }
    });
  });
}

async function query(slot, identity, timeout) {
  const { pipe, publicKey } = endpoint(slot);
  const nonce = randomBytes(32).toString('hex');
  const socket = createConnection(pipe);
  let connected = false;
  let absent = false;
  socket.once('error', (e) => {
    absent = !connected && e.code === 'ENOENT';
  });
  socket.once('connect', () => {
    connected = true;
    socket.write(nonce + '\n');
  });
  try {
    const line = await receive(socket, timeout);
    const [version, connectionState, signature, ...extras] = line.split(' ');
    if (extras.length || !signature) throw Error('Unexpected reply');
    const key = identity ?? (await readFile(publicKey));
    const publicIdentity = createPublicKey({ key, type: 'spki', format: 'der' });
    if (
      publicIdentity.asymmetricKeyType !== 'ed25519' ||
      !verify(
        null,
        Buffer.from(nonce + ' ' + version + ' ' + connectionState),
        publicIdentity,
        Buffer.from(signature, 'base64'),
      )
    ) {
      throw Error('Unknown companion');
    }
    return { key, status: { version, connectionState } };
  } catch (error) {
    if (absent && !identity) return null;
    throw error;
  } finally {
    socket.destroy();
  }
}

export async function probe(slot) {
  const first = await query(slot, null, 15000);
  if (!first) return null;
  let initial = first.status;
  return {
    async status() {
      if (initial) {
        const value = initial;
        initial = null;
        return value;
      }
      // Never silently switch to a replacement after this instance exits.
      return (await query(slot, first.key, 3200)).status;
    },
  };
}
