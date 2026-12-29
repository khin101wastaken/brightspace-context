const PAIR_CODE_RE = /^[0-9a-f]{10}$/;

function readErrorCode(err) {
  if ((typeof err !== 'object' && typeof err !== 'function') || err === null) {
    return '';
  }
  try {
    const code = err.code;
    return typeof code === 'string' ? code : '';
  } catch {
    return '';
  }
}

function mapError(err, allowCodeMismatch) {
  const code = readErrorCode(err);
  if (allowCodeMismatch && code === 'CODE_MISMATCH') {
    return 'invalid';
  }
  if (code === 'PAIRING_REQUIRED') {
    return 'unpaired';
  }
  if (code === 'NEEDS_LOGIN') {
    return 'expired';
  }
  return 'offline';
}

export function createRecovery(ops) {
  let closed = false;
  let busy = false;

  async function callOp(name, hasArg, arg) {
    try {
      const fn = ops[name];
      if (typeof fn !== 'function') {
        return { ok: false, error: null };
      }
      const value = hasArg ? await fn.call(ops, arg) : await fn.call(ops);
      return { ok: true, value };
    } catch (error) {
      return { ok: false, error };
    }
  }

  async function runExclusive(work) {
    if (closed) {
      return 'closed';
    }
    if (busy) {
      return 'busy';
    }
    busy = true;
    try {
      const result = await work();
      return closed ? 'closed' : result;
    } catch (err) {
      return closed ? 'closed' : mapError(err, false);
    } finally {
      busy = false;
    }
  }

  async function connectAndProbe() {
    const conn = await callOp('connect', false);
    if (closed) return 'closed';
    if (!conn.ok) return mapError(conn.error, false);

    const probed = await callOp('probe', false);
    if (closed) return 'closed';
    if (!probed.ok) return mapError(probed.error, false);

    return 'ready';
  }

  async function resumeFlow(withRetry) {
    const resumed = await callOp('resume', false);
    if (closed) return 'closed';
    if (!resumed.ok) return mapError(resumed.error, false);
    if (resumed.value !== true) return 'unpaired';

    const state = await connectAndProbe();
    if (closed) return 'closed';
    if (state !== 'ready' || !withRetry) return state;

    const retried = await callOp('retry', false);
    if (closed) return 'closed';
    if (!retried.ok) return mapError(retried.error, false);

    return 'ready';
  }

  function pair(code) {
    if (closed) return Promise.resolve('closed');
    if (busy) return Promise.resolve('busy');
    if (typeof code !== 'string') return Promise.resolve('invalid');
    const norm = code.trim().toLowerCase();
    if (!PAIR_CODE_RE.test(norm)) return Promise.resolve('invalid');

    return runExclusive(async () => {
      const paired = await callOp('pair', true, norm);
      if (closed) return 'closed';
      if (!paired.ok) return mapError(paired.error, true);
      return connectAndProbe();
    });
  }

  function resume() {
    return runExclusive(() => resumeFlow(false));
  }

  function check() {
    return runExclusive(() => resumeFlow(false));
  }

  function retry() {
    return runExclusive(() => resumeFlow(true));
  }

  function close() {
    if (closed) {
      return 'closed';
    }
    closed = true;
    try {
      const fn = ops.disconnect;
      if (typeof fn === 'function') {
        fn.call(ops);
      }
    } catch {
      // Ignore disconnect errors and throwing getters.
    }
    return 'closed';
  }

  return Object.freeze({ pair, resume, check, retry, close });
}
