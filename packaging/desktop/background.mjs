import * as defaultFs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

const FILE = 'background.json',
  MAX_BYTES = 256;
const UTF8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

function parseBackground(data) {
  if (!(data instanceof Uint8Array) || data.byteLength > MAX_BYTES)
    throw new RangeError('Background file exceeds 256 bytes');
  const text = UTF8.decode(data);
  const value = JSON.parse(text);
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new SyntaxError('Expected JSON object');
  const v = value.version;
  const field = Object.is(v, 0) ? 'keepRunning' : Object.is(v, 1) ? 'background' : null;
  if (!field) throw new Error('Unsupported background version');
  if (Object.keys(value).length !== 2 || !Object.hasOwn(value, field))
    throw new SyntaxError('Unexpected background fields');
  if (typeof value[field] !== 'boolean') throw new TypeError(`${field} must be a boolean`);
  // The two allowed keys and scalar values cannot contain colons. Count the
  // original separators to catch duplicate keys collapsed by JSON.parse.
  if (text.split(':').length !== 3) throw new SyntaxError('Duplicate background field');
  return { version: v, enabled: value[field] };
}

async function readExisting(target, fs) {
  let stat;
  try {
    stat = await fs.lstat(target);
  } catch (error) {
    if (error?.code === 'ENOENT') return null;
    throw error;
  }
  if (stat.isSymbolicLink() || !stat.isFile())
    throw new Error('Background file must be a regular file');
  if (stat.size > MAX_BYTES || !(stat.size >= 0))
    throw new RangeError('Background file exceeds 256 bytes');
  return parseBackground(await fs.readFile(target));
}

async function writeAtomic(directory, target, enabled, fs) {
  const temp = path.join(directory, `.background.${process.pid}.${randomUUID()}.tmp`);
  const payload = Buffer.from(JSON.stringify({ version: 1, background: enabled }));
  let created = false;
  try {
    await fs.writeFile(temp, payload, { flag: 'wx', flush: true });
    created = true;
    await fs.rename(temp, target);
  } catch (error) {
    if (created || error?.code !== 'EEXIST') {
      try {
        await fs.unlink(temp);
      } catch {}
    }
    throw error;
  }
}

const queues = new Map();

// Single-process serialization only. Approximates NTFS $UpCase with 1:1 BMP
// uppercase folding (e.g. Greek σ/ς -> Σ, preserving ß distinct from SS). Does
// not coordinate separate processes, symlinks/junctions, or 8.3 aliases; the
// production owner must enforce single-instance ownership.
function queueKey(target) {
  const resolved = path.resolve(target);
  if (process.platform !== 'win32') return resolved;
  return [...resolved]
    .map((ch) => {
      if (ch.length !== 1) return ch;
      const upper = ch.toUpperCase();
      return upper.length === 1 ? upper : ch;
    })
    .join('');
}

function serialize(target, work) {
  const key = queueKey(target);
  const previous = queues.get(key) ?? Promise.resolve();
  const current = previous.then(work);
  const release = () => {
    if (queues.get(key) === tail) queues.delete(key);
  };
  const tail = current.then(release, release);
  queues.set(key, tail);
  return current;
}

export async function loadBackground(directory, fs = defaultFs) {
  const target = path.join(directory, FILE);
  return serialize(target, async () => {
    const existing = await readExisting(target, fs);
    if (!existing) return false;
    if (existing.version === 0) await writeAtomic(directory, target, existing.enabled, fs);
    return existing.enabled;
  });
}

export async function saveBackground(directory, enabled, fs = defaultFs) {
  if (typeof enabled !== 'boolean') throw new TypeError('Background setting must be a boolean');
  const target = path.join(directory, FILE);
  return serialize(target, async () => {
    await readExisting(target, fs);
    await writeAtomic(directory, target, enabled, fs);
  });
}
