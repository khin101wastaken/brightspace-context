import { createHash } from 'node:crypto';

export const AUTO_SYNC_INTERVAL_MS = 6 * 60 * 60 * 1000;
const TICK_INTERVAL_MS = 60 * 1000;
const SCHEDULE_VERSION = 1;
const SCHEDULE_FILE = 'sync-schedule.json';
const MAX_SEMESTERS = 200;
const CONTROL_CHAR_RE = /\p{Cc}/gu;

const isPlainObject = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const isFiniteNumber = (value) => typeof value === 'number' && Number.isFinite(value);
const isSemesterId = (value) => typeof value === 'string' && /^\d{1,64}$/.test(value);

function scheduleError(message, code, status) {
  return Object.assign(new Error(message), { code, status });
}

export function pairingFingerprint(client) {
  if (
    !client ||
    typeof client.origin !== 'string' ||
    !client.origin ||
    typeof client.token !== 'string' ||
    !client.token.trim()
  ) {
    return null;
  }
  return createHash('sha256').update(`${client.origin}\0${client.token}`).digest('hex');
}

function validateLegacySchedule(value) {
  if (value == null) return null;
  if (!isPlainObject(value)) throw scheduleError('Invalid legacy schedule.', 'INVALID_SCHEDULE', 400);
  if (Object.keys(value).some((key) => key !== 'semesterId' && key !== 'enabledAt')) {
    throw scheduleError('Invalid legacy schedule.', 'INVALID_SCHEDULE', 400);
  }
  if (!isSemesterId(value.semesterId) || !isFiniteNumber(value.enabledAt) || value.enabledAt <= 0) {
    throw scheduleError('Invalid legacy schedule.', 'INVALID_SCHEDULE', 400);
  }
  return { semesterId: value.semesterId, enabledAt: value.enabledAt };
}

function validateLegacyAttempt(value) {
  if (value == null) return null;
  if (!isPlainObject(value)) throw scheduleError('Invalid legacy attempt.', 'INVALID_SCHEDULE', 400);
  if (Object.keys(value).some((key) => key !== 'semesterId' && key !== 'enabledAt' && key !== 'at')) {
    throw scheduleError('Invalid legacy attempt.', 'INVALID_SCHEDULE', 400);
  }
  if (
    !isSemesterId(value.semesterId) ||
    !isFiniteNumber(value.enabledAt) ||
    value.enabledAt <= 0 ||
    !isFiniteNumber(value.at)
  ) {
    throw scheduleError('Invalid legacy attempt.', 'INVALID_SCHEDULE', 400);
  }
  return { semesterId: value.semesterId, enabledAt: value.enabledAt, at: value.at };
}

function parseStoredSchedule(raw) {
  if (!isPlainObject(raw) || raw.version !== SCHEDULE_VERSION) return null;
  if (typeof raw.initialized !== 'boolean') return null;
  if (raw.semesterId !== null && !isSemesterId(raw.semesterId)) return null;
  if (raw.enabledAt !== null && (!isFiniteNumber(raw.enabledAt) || raw.enabledAt <= 0)) return null;
  if ((raw.semesterId === null) !== (raw.enabledAt === null)) return null;
  let handover = null;
  if (raw.handover !== null && raw.handover !== undefined) {
    if (
      !isPlainObject(raw.handover) ||
      raw.handover.version !== SCHEDULE_VERSION ||
      typeof raw.handover.pairingHash !== 'string' ||
      !/^[a-f0-9]{64}$/.test(raw.handover.pairingHash)
    ) {
      return null;
    }
    handover = { version: SCHEDULE_VERSION, pairingHash: raw.handover.pairingHash };
  }
  let attempt = null;
  if (raw.attempt !== null && raw.attempt !== undefined) {
    if (
      !isPlainObject(raw.attempt) ||
      !isSemesterId(raw.attempt.semesterId) ||
      !isFiniteNumber(raw.attempt.enabledAt) ||
      raw.attempt.enabledAt <= 0 ||
      !isFiniteNumber(raw.attempt.at)
    ) {
      return null;
    }
    attempt = {
      semesterId: raw.attempt.semesterId,
      enabledAt: raw.attempt.enabledAt,
      at: raw.attempt.at,
    };
  }
  const updatedAt =
    raw.updatedAt === undefined
      ? Math.max(raw.enabledAt ?? 0, attempt?.at ?? 0)
      : isFiniteNumber(raw.updatedAt) && raw.updatedAt >= 0
        ? raw.updatedAt
        : null;
  if (updatedAt === null) return null;
  let appliedLegacyTimestamps = [];
  if (raw.appliedLegacyTimestamps !== undefined) {
    if (
      !Array.isArray(raw.appliedLegacyTimestamps) ||
      raw.appliedLegacyTimestamps.length > 16 ||
      raw.appliedLegacyTimestamps.some((ts) => !isFiniteNumber(ts) || ts <= 0)
    ) {
      return null;
    }
    appliedLegacyTimestamps = [...raw.appliedLegacyTimestamps];
  }
  return {
    version: SCHEDULE_VERSION,
    initialized: raw.initialized,
    semesterId: raw.semesterId,
    enabledAt: raw.enabledAt,
    updatedAt,
    appliedLegacyTimestamps,
    handover,
    attempt,
  };
}

export function listScheduleSemesters(catalogData) {
  const merged = new Map();
  for (const sem of catalogData?.semesters ?? []) {
    if (isSemesterId(sem?.semesterId) && typeof sem?.title === 'string') {
      const title = sem.title.replace(CONTROL_CHAR_RE, ' ').trim().slice(0, 200);
      if (title) merged.set(sem.semesterId, { semesterId: sem.semesterId, title });
    }
  }
  for (const sem of catalogData?.availableSemesters ?? []) {
    if (isSemesterId(sem?.semesterId) && typeof sem?.title === 'string' && !merged.has(sem.semesterId)) {
      const title = sem.title.replace(CONTROL_CHAR_RE, ' ').trim().slice(0, 200);
      if (title) merged.set(sem.semesterId, { semesterId: sem.semesterId, title });
    }
  }
  return [...merged.values()].slice(0, MAX_SEMESTERS);
}

export async function openSyncScheduler({
  vault,
  catalog,
  requests,
  getClient = () => null,
  now = Date.now,
  startTimer = true,
  intervalMs = TICK_INTERVAL_MS,
} = {}) {
  let state = {
    version: SCHEDULE_VERSION,
    initialized: false,
    semesterId: null,
    enabledAt: null,
    updatedAt: 0,
    appliedLegacyTimestamps: [],
    handover: null,
    attempt: null,
  };
  let unsupported = false;
  let closed = false;
  let queue = Promise.resolve();
  let activeTick = null;
  // Session reconciliation gate: after a companion restart, autonomous ticks wait for Chrome
  // to reconcile via handover() so a downgrade -> legacy Off -> re-upgrade with Chrome closed
  // cannot queue a previously disabled schedule before Chrome reports legacyScheduleUpdatedAt.
  let reconciledHash = null;

  try {
    const raw = await vault.readJson(SCHEDULE_FILE);
    const parsed = parseStoredSchedule(raw);
    if (!parsed) unsupported = true;
    else state = parsed;
  } catch (error) {
    if (error?.code === 'ENOENT') {
      // Fresh uninitialized state.
    } else if (
      error instanceof SyntaxError ||
      error?.code === 'VAULT_INTEGRITY_FAILED' ||
      error?.code === 'MIGRATION_CONFLICT'
    ) {
      unsupported = true;
    } else {
      throw error;
    }
  }

  const serial = (fn) => {
    const task = queue.then(fn);
    queue = task.catch(() => {});
    return task;
  };

  const isHandedOver = (candidate = state, client = getClient()) => {
    if (unsupported) return false;
    const hash = pairingFingerprint(client);
    return Boolean(hash && candidate.handover?.version === SCHEDULE_VERSION && candidate.handover.pairingHash === hash);
  };

  const status = () => {
    const handedOver = isHandedOver();
    const attemptMatches =
      !unsupported &&
      state.attempt &&
      state.attempt.semesterId === state.semesterId &&
      state.attempt.enabledAt === state.enabledAt;
    return {
      owner: unsupported ? 'unsupported' : handedOver ? 'companion' : 'chrome',
      handedOver,
      semesterId: unsupported ? null : state.semesterId,
      enabledAt: unsupported ? null : state.enabledAt,
      lastAttemptAt: attemptMatches ? state.attempt.at : null,
      unsupported,
    };
  };

  const withPairingChange = (fn) =>
    serial(async () => {
      const prevHash = pairingFingerprint(getClient());
      try {
        return await fn();
      } finally {
        if (pairingFingerprint(getClient()) !== prevHash) reconciledHash = null;
      }
    });

  const rollbackIfStale = async (prev, initiatingHash, requireHandover, next) => {
    if (
      !closed &&
      !unsupported &&
      pairingFingerprint(getClient()) === initiatingHash &&
      (!requireHandover || isHandedOver(next, getClient()))
    ) {
      return false;
    }
    await vault.writeJson(SCHEDULE_FILE, prev).catch(() => {});
    return true;
  };

  const handover = ({ client, version, legacySchedule, legacyAttempt, legacyScheduleUpdatedAt } = {}) => {
    const initiatingHash = pairingFingerprint(client);
    return serial(async () => {
      if (closed) throw scheduleError('Companion is shutting down.', 'CLOSING', 503);
      if (unsupported) {
        throw scheduleError(
          'Automatic sync schedule uses an unsupported format. Existing settings were preserved.',
          'UNSUPPORTED_VERSION',
          409,
        );
      }
      if (version !== SCHEDULE_VERSION) {
        throw scheduleError('Unsupported handover version.', 'INVALID_SCHEDULE', 400);
      }
      if (!initiatingHash || pairingFingerprint(getClient()) !== initiatingHash) {
        throw scheduleError('Pair this extension with the companion first.', 'PAIRING_REQUIRED', 401);
      }
      const validLegacy = validateLegacySchedule(legacySchedule);
      const validAttempt = validateLegacyAttempt(legacyAttempt);
      if (
        legacyScheduleUpdatedAt != null &&
        (!isFiniteNumber(legacyScheduleUpdatedAt) || legacyScheduleUpdatedAt <= 0)
      ) {
        throw scheduleError('Invalid legacy schedule timestamp.', 'INVALID_SCHEDULE', 400);
      }

      const currentTime = now();
      const safeNow = isFiniteNumber(currentTime) && currentTime > 0 ? currentTime : 0;
      const priorApplied = state.appliedLegacyTimestamps ?? [];
      const alreadyApplied =
        isFiniteNumber(legacyScheduleUpdatedAt) && priorApplied.includes(legacyScheduleUpdatedAt);
      // Only allow a future companion clock to be overridden by an explicit legacy Off
      // (fail-closed); never let an older legacy enable resurrect a desktop-disabled schedule.
      const futureCompanionClock = safeNow > 0 && (state.updatedAt ?? 0) > safeNow;
      const applyNewerLegacy =
        state.initialized &&
        isFiniteNumber(legacyScheduleUpdatedAt) &&
        !alreadyApplied &&
        (futureCompanionClock ? validLegacy === null : legacyScheduleUpdatedAt > (state.updatedAt ?? 0));
      const recordRejectedLegacyEnable =
        state.initialized &&
        futureCompanionClock &&
        validLegacy !== null &&
        isFiniteNumber(legacyScheduleUpdatedAt) &&
        !alreadyApplied;

      if (
        state.initialized &&
        !applyNewerLegacy &&
        !recordRejectedLegacyEnable &&
        state.handover?.pairingHash === initiatingHash
      ) {
        reconciledHash = initiatingHash;
        return { ...status(), migrated: false };
      }

      const prev = state;
      const migrating = !state.initialized || applyNewerLegacy;
      const migratedEnabledAt =
        migrating && validLegacy
          ? (safeNow > 0 ? Math.min(validLegacy.enabledAt, safeNow) : validLegacy.enabledAt)
          : null;
      const attempt =
        migrating &&
        validLegacy &&
        validAttempt &&
        validAttempt.semesterId === validLegacy.semesterId &&
        validAttempt.enabledAt === validLegacy.enabledAt
          ? {
              semesterId: validLegacy.semesterId,
              enabledAt: migratedEnabledAt,
              at: safeNow > 0 ? Math.min(validAttempt.at, safeNow) : validAttempt.at,
            }
          : null;
      const clampedLegacyUpdatedAt = applyNewerLegacy
        ? Math.min(legacyScheduleUpdatedAt, futureCompanionClock ? safeNow : Math.max(state.updatedAt ?? 0, safeNow))
        : 0;
      const recordLegacyTimestamp = (migrating || recordRejectedLegacyEnable) && isFiniteNumber(legacyScheduleUpdatedAt);
      const next = {
        version: SCHEDULE_VERSION,
        initialized: true,
        semesterId: migrating ? (validLegacy?.semesterId ?? null) : state.semesterId,
        enabledAt: migrating ? migratedEnabledAt : state.enabledAt,
        updatedAt: migrating
          ? applyNewerLegacy
            ? clampedLegacyUpdatedAt
            : Math.min(validLegacy?.enabledAt ?? safeNow, safeNow)
          : (state.updatedAt ?? 0),
        appliedLegacyTimestamps: recordLegacyTimestamp
          ? [...priorApplied.filter((ts) => ts !== legacyScheduleUpdatedAt), legacyScheduleUpdatedAt].slice(-16)
          : priorApplied,
        handover: { version: SCHEDULE_VERSION, pairingHash: initiatingHash },
        attempt: migrating ? (validLegacy ? attempt : null) : state.attempt,
      };
      await vault.writeJson(SCHEDULE_FILE, next);
      if (await rollbackIfStale(prev, initiatingHash, true, next)) {
        throw scheduleError('Browser pairing changed. Retry with the current pairing.', 'PAIRING_REQUIRED', 401);
      }
      state = next;
      reconciledHash = initiatingHash;
      return { ...status(), migrated: migrating && (applyNewerLegacy || Boolean(validLegacy)) };
    });
  };

  const setSchedule = (semesterId, { requireHandover = true, client } = {}) => {
    const initiatingHash = client !== undefined ? pairingFingerprint(client) : pairingFingerprint(getClient());
    return serial(async () => {
      if (closed) throw scheduleError('Companion is shutting down.', 'CLOSING', 503);
      if (unsupported) {
        throw scheduleError(
          'Automatic sync schedule uses an unsupported format. Existing settings were preserved.',
          'UNSUPPORTED_VERSION',
          409,
        );
      }
      if (client !== undefined && (!initiatingHash || pairingFingerprint(getClient()) !== initiatingHash)) {
        throw scheduleError('Browser pairing changed. Retry with the current pairing.', 'PAIRING_REQUIRED', 401);
      }
      if (requireHandover && (!initiatingHash || !isHandedOver() || pairingFingerprint(getClient()) !== initiatingHash)) {
        throw scheduleError(
          'Open or update Chrome to hand over automatic sync scheduling.',
          'HANDOVER_REQUIRED',
          409,
        );
      }
      if (semesterId !== null && !isSemesterId(semesterId)) {
        throw scheduleError('Choose a valid semester ID or null to turn off automatic sync.', 'INVALID_SCHEDULE', 400);
      }
      const currentTime = now();
      if (!isFiniteNumber(currentTime) || currentTime <= 0) {
        throw scheduleError('Invalid clock reading.', 'INVALID_SCHEDULE', 400);
      }
      const unchanged =
        (semesterId !== null && state.semesterId === semesterId && state.enabledAt !== null) ||
        (semesterId === null && state.initialized && state.semesterId === null);
      const nextUpdatedAt = currentTime;
      if (unchanged && nextUpdatedAt === (state.updatedAt ?? 0)) {
        return status();
      }
      const prev = state;
      const next = {
        ...state,
        version: SCHEDULE_VERSION,
        initialized: true,
        semesterId,
        enabledAt: semesterId === null ? null : unchanged ? state.enabledAt : currentTime,
        updatedAt: nextUpdatedAt,
        attempt: unchanged ? state.attempt : null,
      };
      await vault.writeJson(SCHEDULE_FILE, next);
      if (await rollbackIfStale(prev, initiatingHash, requireHandover, next)) {
        throw scheduleError('Browser pairing changed. Retry with the current pairing.', 'PAIRING_REQUIRED', 401);
      }
      state = next;
      return status();
    });
  };

  async function runTick() {
    if (closed || unsupported) return false;
    const snapshotHash = pairingFingerprint(getClient());
    if (!snapshotHash || !isHandedOver(state, getClient()) || reconciledHash !== snapshotHash) return false;
    if (!state.semesterId || !isFiniteNumber(state.enabledAt) || state.enabledAt <= 0) return false;
    const snapshot = {
      semesterId: state.semesterId,
      enabledAt: state.enabledAt,
      pairingHash: snapshotHash,
    };

    let lastTime = snapshot.enabledAt;
    if (
      state.attempt &&
      state.attempt.semesterId === snapshot.semesterId &&
      state.attempt.enabledAt === snapshot.enabledAt &&
      state.attempt.at > lastTime
    ) {
      lastTime = state.attempt.at;
    }

    let catalogData;
    try {
      catalogData = await catalog.read();
    } catch {
      return false;
    }
    const currentTime = now();
    if (!isFiniteNumber(currentTime) || currentTime <= 0) return false;
    const attemptMatches =
      state.attempt &&
      state.attempt.semesterId === snapshot.semesterId &&
      state.attempt.enabledAt === snapshot.enabledAt;
    const enabledOrAttemptFuture =
      snapshot.enabledAt > currentTime ||
      Boolean(attemptMatches && state.attempt.at > currentTime);
    const needsClockHeal = enabledOrAttemptFuture || (state.updatedAt ?? 0) > currentTime;
    if (needsClockHeal) {
      const healed = await serial(async () => {
        if (closed || unsupported) return 'stop';
        if (
          !isHandedOver(state, getClient()) ||
          pairingFingerprint(getClient()) !== snapshot.pairingHash ||
          reconciledHash !== snapshot.pairingHash ||
          state.semesterId !== snapshot.semesterId ||
          state.enabledAt !== snapshot.enabledAt
        ) {
          return 'stop';
        }
        const prev = state;
        const healedEnabledAt = Math.min(state.enabledAt, currentTime);
        const healedAttempt =
          state.attempt &&
          state.attempt.semesterId === state.semesterId &&
          state.attempt.enabledAt === state.enabledAt
            ? { ...state.attempt, enabledAt: healedEnabledAt, at: Math.min(state.attempt.at, currentTime) }
            : state.attempt;
        const next = {
          ...state,
          enabledAt: healedEnabledAt,
          updatedAt: Math.min(state.updatedAt ?? 0, currentTime),
          attempt: healedAttempt,
        };
        await vault.writeJson(SCHEDULE_FILE, next);
        if (await rollbackIfStale(prev, snapshot.pairingHash, true, next)) return 'stop';
        state = next;
        return enabledOrAttemptFuture ? 'stop' : 'continue';
      }).catch(() => 'stop');
      if (healed !== 'continue') return false;
    }

    const matchingSemester = catalogData?.semesters?.find((sem) => sem?.semesterId === snapshot.semesterId);
    const updatedAt = matchingSemester ? Date.parse(matchingSemester.updatedAt) : Number.NaN;
    if (Number.isFinite(updatedAt) && updatedAt <= currentTime && updatedAt > lastTime) {
      lastTime = updatedAt;
    }

    if (currentTime - lastTime < AUTO_SYNC_INTERVAL_MS) return false;

    return serial(async () => {
      if (closed || unsupported) return false;
      if (
        !isHandedOver(state, getClient()) ||
        pairingFingerprint(getClient()) !== snapshot.pairingHash ||
        reconciledHash !== snapshot.pairingHash ||
        state.semesterId !== snapshot.semesterId ||
        state.enabledAt !== snapshot.enabledAt
      ) {
        return false;
      }
      const prev = state;
      const next = {
        ...state,
        attempt: {
          semesterId: snapshot.semesterId,
          enabledAt: snapshot.enabledAt,
          at: currentTime,
        },
      };
      await vault.writeJson(SCHEDULE_FILE, next);
      if (
        (await rollbackIfStale(prev, snapshot.pairingHash, true, next)) ||
        next.semesterId !== snapshot.semesterId ||
        next.enabledAt !== snapshot.enabledAt
      ) {
        return false;
      }
      state = next;
      try {
        await requests.syncRequest({ semesterId: snapshot.semesterId });
      } catch {
        // Attempt timestamp is already persisted for 6-hour backoff.
      }
      return true;
    }).catch(() => false);
  }

  const tick = () => {
    if (activeTick) return Promise.resolve(false);
    const promise = runTick().finally(() => {
      if (activeTick === promise) activeTick = null;
    });
    activeTick = promise;
    return promise;
  };

  let timer = null;
  if (startTimer) {
    timer = setInterval(() => {
      void tick();
    }, intervalMs);
    timer.unref?.();
  }

  const close = async () => {
    closed = true;
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
    await activeTick?.catch(() => {});
    await queue.catch(() => {});
  };

  return { status, handover, setSchedule, withPairingChange, tick, close };
}
