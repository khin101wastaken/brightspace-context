/**
 * Standalone cumulative call and time reservation ledger.
 * Rejects invalid inputs, duplicate claim IDs, and budget overdraws atomically.
 *
 * @module orchestration/bootstrap-4
 */

const LEDGER_STATES = new WeakMap();

/**
 * Validates that a value is a non-negative safe integer.
 *
 * @param {unknown} value
 * @param {string} name
 * @returns {number}
 */
function assertNonNegativeSafeInteger(value, name) {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RangeError(`${name} must be a non-negative safe integer`);
  }
  return value;
}

/**
 * Creates a coded error for ledger rule rejections.
 *
 * @param {'DUPLICATE_CLAIM' | 'CALL_OVERDRAW' | 'TIME_OVERDRAW'} code
 * @param {string} message
 * @returns {Error & { code: string }}
 */
function createLedgerError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

/**
 * Retrieves internal state for a ledger created by {@link createReservationLedger}.
 *
 * @param {unknown} ledger
 * @returns {{ maxCalls: number, maxTimeMs: number, usedCalls: number, usedTimeMs: number, claims: Map<string, Readonly<{ id: string, calls: number, timeMs: number }>> }}
 */
function getState(ledger) {
  const state = ledger && typeof ledger === 'object' ? LEDGER_STATES.get(ledger) : undefined;
  if (!state) {
    throw new TypeError('ledger must be created with createReservationLedger');
  }
  return state;
}

/**
 * Creates a new cumulative call and time reservation ledger with fixed budgets.
 *
 * @param {{ maxCalls: number, maxTimeMs: number }} limits
 * @returns {Readonly<{ maxCalls: number, maxTimeMs: number }>}
 */
export function createReservationLedger(limits) {
  if (!limits || typeof limits !== 'object') {
    throw new TypeError('limits must be an object');
  }
  const maxCalls = assertNonNegativeSafeInteger(limits.maxCalls, 'maxCalls');
  const maxTimeMs = assertNonNegativeSafeInteger(limits.maxTimeMs, 'maxTimeMs');

  const ledger = Object.freeze({ maxCalls, maxTimeMs });
  LEDGER_STATES.set(ledger, {
    maxCalls,
    maxTimeMs,
    usedCalls: 0,
    usedTimeMs: 0,
    claims: new Map(),
  });
  return ledger;
}

/**
 * Atomically reserves calls and time against a ledger for a unique claim ID.
 * Throws without mutating state on invalid input, duplicate claim ID, or overdraw.
 *
 * @param {Readonly<{ maxCalls: number, maxTimeMs: number }>} ledger
 * @param {{ id: string, calls: number, timeMs: number }} claim
 * @returns {Readonly<{ id: string, calls: number, timeMs: number, usedCalls: number, usedTimeMs: number, remainingCalls: number, remainingTimeMs: number }>}
 */
export function reserve(ledger, claim) {
  const state = getState(ledger);
  if (!claim || typeof claim !== 'object') {
    throw new TypeError('claim must be an object');
  }
  const { id } = claim;
  if (typeof id !== 'string' || id.trim().length === 0) {
    throw new TypeError('claim.id must be a non-empty string');
  }
  const calls = assertNonNegativeSafeInteger(claim.calls, 'claim.calls');
  const timeMs = assertNonNegativeSafeInteger(claim.timeMs, 'claim.timeMs');

  if (state.claims.has(id)) {
    throw createLedgerError('DUPLICATE_CLAIM', `Duplicate claim id: ${id}`);
  }
  if (calls > state.maxCalls - state.usedCalls) {
    throw createLedgerError(
      'CALL_OVERDRAW',
      `Call reservation ${calls} exceeds remaining ${state.maxCalls - state.usedCalls}`,
    );
  }
  if (timeMs > state.maxTimeMs - state.usedTimeMs) {
    throw createLedgerError(
      'TIME_OVERDRAW',
      `Time reservation ${timeMs} exceeds remaining ${state.maxTimeMs - state.usedTimeMs}`,
    );
  }

  state.usedCalls += calls;
  state.usedTimeMs += timeMs;
  state.claims.set(id, Object.freeze({ id, calls, timeMs }));

  return Object.freeze({
    id,
    calls,
    timeMs,
    usedCalls: state.usedCalls,
    usedTimeMs: state.usedTimeMs,
    remainingCalls: state.maxCalls - state.usedCalls,
    remainingTimeMs: state.maxTimeMs - state.usedTimeMs,
  });
}

/**
 * Returns a frozen snapshot of the ledger's cumulative usage and remaining budget.
 *
 * @param {Readonly<{ maxCalls: number, maxTimeMs: number }>} ledger
 * @returns {Readonly<{ maxCalls: number, maxTimeMs: number, usedCalls: number, usedTimeMs: number, remainingCalls: number, remainingTimeMs: number, claimCount: number }>}
 */
export function getLedgerSnapshot(ledger) {
  const state = getState(ledger);
  return Object.freeze({
    maxCalls: state.maxCalls,
    maxTimeMs: state.maxTimeMs,
    usedCalls: state.usedCalls,
    usedTimeMs: state.usedTimeMs,
    remainingCalls: state.maxCalls - state.usedCalls,
    remainingTimeMs: state.maxTimeMs - state.usedTimeMs,
    claimCount: state.claims.size,
  });
}
