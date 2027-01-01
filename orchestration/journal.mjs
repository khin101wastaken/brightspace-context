import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { hash } from './scope.mjs';

export const cache = '.cache/helium';
export const root = '.helium';
export const now = () => new Date().toISOString();
export function validId(id) {
  if (typeof id !== 'string' || !/^[a-f0-9-]{36}$/.test(id)) throw Error('Invalid ID');
  return id;
}
export const dirFor = (id) => path.join(cache, validId(id));
const history = (id) => path.join(root, 'missions', validId(id));
export const load = (file) => JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));

// Exclusive records fail closed on interruption. Replace derived views atomically.
export function write(file, value, exclusive = false) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = exclusive ? file : file + '.' + randomUUID() + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n', {
    flag: 'wx',
    flush: true,
    mode: 0o600,
  });
  if (exclusive) return;
  try {
    fs.renameSync(tmp, file);
  } finally {
    if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
  }
}

// Serialize paid work and tree changes in a checkout. A crash leaves an explicit
// marker. Never infer that a failed or interrupted request was free to retry.
const lock = path.join(root, 'writer.json');
export async function exclusive(action, fn) {
  const owner = { action, pid: process.pid, at: now(), nonce: randomUUID() };
  try {
    write(lock, owner, true);
  } catch (e) {
    if (e.code !== 'EEXIST') throw e;
    const pending = load(lock);
    throw Error(
      'Runner busy or interrupted (' +
        pending.action +
        ', PID ' +
        pending.pid +
        '). Check for orphaned workers before unlock ' +
        pending.nonce,
    );
  }
  try {
    return await fn();
  } finally {
    try {
      if (load(lock).nonce === owner.nonce) fs.unlinkSync(lock);
    } catch {
      // Preserve the primary outcome if the lock was removed or damaged externally.
    }
  }
}
export function unlock(nonce) {
  const owner = load(lock);
  if (owner.nonce !== validId(nonce) || !Number.isSafeInteger(owner.pid) || owner.pid < 1)
    throw Error('Lock mismatch');
  try {
    process.kill(owner.pid, 0);
    throw Error('Runner is still active');
  } catch (err) {
    if (err.code !== 'ESRCH') throw err;
  }
  if (load(lock).nonce !== owner.nonce) throw Error('Lock changed');
  fs.unlinkSync(lock);
}

function merge(previous, event) {
  const { version, id, seq, at, state, data, prev } = event;
  if (version !== 1 || id !== previous.id || seq !== previous.seq + 1 || prev !== previous.digest)
    throw Error('Invalid checkpoint history. Inspect before continuing.');
  return { ...previous, ...data, version, id, seq, at, state, digest: hash(JSON.stringify(event)) };
}
export function checkpoint(id, rebuild = false) {
  const dir = history(id);
  let state = { id, seq: 0, digest: null };
  const events = path.join(dir, 'events');
  if (!fs.existsSync(events)) return null;
  for (const file of fs
    .readdirSync(events)
    .filter((f) => f.endsWith('.json'))
    .sort())
    state = merge(state, load(path.join(events, file)));
  if (!state.seq) throw Error('Missing checkpoint events');
  const file = path.join(dir, 'checkpoint.json');
  if (rebuild) {
    if (fs.existsSync(file)) {
      const prior = load(file);
      if (prior.seq > state.seq || (prior.seq === state.seq && prior.digest !== state.digest))
        throw Error('Journal is shorter than or conflicts with the checkpoint. Inspect manually.');
    }
    write(file, state);
  } else if (!fs.existsSync(file) || JSON.stringify(state) !== JSON.stringify(load(file)))
    throw Error('Checkpoint mismatch. Run recover ' + id);
  return state;
}
export function record(id, state, data = {}) {
  const previous = checkpoint(id) ?? { id, seq: 0, digest: null };
  const seq = previous.seq + 1;
  const event = { version: 1, id, seq, at: now(), state, data, prev: previous.digest };
  const next = merge(previous, event);
  const dir = history(id);
  write(path.join(dir, 'events', String(seq).padStart(5, '0') + '.json'), event, true);
  write(path.join(dir, 'checkpoint.json'), next);
  return next;
}
export function entries() {
  const dir = path.join(root, 'missions');
  return fs.existsSync(dir)
    ? fs
        .readdirSync(dir)
        .map((id) => checkpoint(id))
        .filter(Boolean)
        .sort((a, b) => b.at.localeCompare(a.at))
    : [];
}
export function nextStep(c) {
  const cli = 'node orchestration/run.mjs ';
  switch (c.state) {
    case 'planned':
      return cli + 'execute ' + c.id + ' (paid)';
    case 'awaiting-review':
      return cli + 'resume-review ' + c.id + ' (paid after reserve check)';
    case 'review':
    case 'reviewed':
      return cli + 'review ' + c.batch;
    case 'applied':
    case 'integration-failed':
      return cli + 'integrate ' + c.batch + ' after local integration checks';
    case 'integrated':
      return 'Complete. Check the working tree before committing.';
    case 'blocked':
    case 'rejected':
      return 'Inspect the failure. Do not automatically retry.';
    default:
      return 'Check the active process. If interrupted, inspect with ' + cli + 'recover ' + c.id;
  }
}
export function brief(c) {
  if (!c) throw Error('No mission checkpoint');
  return {
    id: c.id,
    batch: c.batch,
    route: c.identity.route,
    state: c.state,
    updated: c.at,
    goal: c.mission.goal.slice(0, 600),
    base: c.identity.revision,
    outputs: c.mission.write,
    tests: c.mission.tests,
    check: c.check,
    calls: c.calls,
    modelMs: c.modelMs,
    quota: c.points,
    specialistQuota: c.specialistPoints,
    review: c.reviewPolicy,
    reason: c.reason,
    next: nextStep(c),
  };
}
