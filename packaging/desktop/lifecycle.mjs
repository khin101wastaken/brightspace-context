const UNAVAILABLE_MESSAGE = 'Companion unavailable';
const VERSION_PATTERN = /^\d{1,5}(?:\.\d{1,5}){2,3}$/;
const CONNECTION_STATES = new Set(['unpaired', 'disconnected', 'connected']);
const hasOwn = Object.prototype.hasOwnProperty;

function unavailable() {
  return new Error(UNAVAILABLE_MESSAGE);
}

function isObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isAddrInUse(error) {
  try {
    return isObject(error) && error.code === 'EADDRINUSE';
  } catch {
    return false;
  }
}

function extractHandle(value, requireStop) {
  if (!isObject(value)) {
    return null;
  }
  let statusFn = null;
  let stopFn = null;
  try {
    statusFn = value.status;
  } catch {
    statusFn = null;
  }
  if (!requireStop) {
    return typeof statusFn === 'function' ? { handle: value, statusFn, stopFn } : null;
  }
  try {
    stopFn = value.stop;
  } catch {
    return null;
  }
  return typeof stopFn === 'function' ? { handle: value, statusFn, stopFn } : null;
}

function parseHealth(value) {
  if (!isObject(value)) {
    throw unavailable();
  }
  let version;
  let connectionState;
  try {
    if (!hasOwn.call(value, 'version') || !hasOwn.call(value, 'connectionState')) {
      throw unavailable();
    }
    version = value.version;
    connectionState = value.connectionState;
  } catch {
    throw unavailable();
  }
  if (
    typeof version !== 'string' ||
    !VERSION_PATTERN.test(version) ||
    typeof connectionState !== 'string' ||
    !CONNECTION_STATES.has(connectionState)
  ) {
    throw unavailable();
  }
  return { version, connectionState };
}

async function createSession(entry, ownership) {
  const { handle, statusFn, stopFn } = entry;
  try {
    if (typeof statusFn !== 'function') {
      throw unavailable();
    }
    parseHealth(await statusFn.call(handle));
  } catch {
    if (ownership === 'owned') {
      try {
        await stopFn.call(handle);
      } catch {
        // Mask stop failures with unavailable error below.
      }
    }
    throw unavailable();
  }

  let closing = false;
  let closePromise = null;
  const inFlight = new Set();

  function status() {
    if (closing) {
      return Promise.reject(unavailable());
    }
    let resolveSettled;
    const settled = new Promise((resolve) => {
      resolveSettled = resolve;
    });
    inFlight.add(settled);
    return (async () => {
      try {
        return parseHealth(await statusFn.call(handle));
      } catch {
        throw unavailable();
      } finally {
        inFlight.delete(settled);
        resolveSettled();
      }
    })();
  }

  function close() {
    if (closePromise !== null) {
      return closePromise;
    }
    closing = true;
    const pending = Array.from(inFlight);
    closePromise = (async () => {
      await Promise.allSettled(pending);
      if (ownership === 'owned') {
        try {
          await stopFn.call(handle);
        } catch {
          throw unavailable();
        }
      }
    })();
    return closePromise;
  }

  return Object.freeze({ ownership, status, close });
}

export async function acquire(options) {
  let probe;
  let start;
  try {
    if (!isObject(options)) {
      throw unavailable();
    }
    probe = options.probe;
    start = options.start;
  } catch {
    throw unavailable();
  }
  if (typeof probe !== 'function' || typeof start !== 'function') {
    throw unavailable();
  }

  let probed;
  try {
    probed = await probe();
  } catch {
    throw unavailable();
  }

  if (probed !== null) {
    const existing = extractHandle(probed, false);
    if (existing === null) {
      throw unavailable();
    }
    return createSession(existing, 'existing');
  }

  let started;
  try {
    started = await start();
  } catch (error) {
    if (!isAddrInUse(error)) {
      throw unavailable();
    }
    let reprobed;
    try {
      reprobed = await probe();
    } catch {
      throw unavailable();
    }
    if (reprobed === null) {
      throw unavailable();
    }
    const existing = extractHandle(reprobed, false);
    if (existing === null) {
      throw unavailable();
    }
    return createSession(existing, 'existing');
  }

  const owned = extractHandle(started, true);
  if (owned === null) {
    throw unavailable();
  }
  return createSession(owned, 'owned');
}
