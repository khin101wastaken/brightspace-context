/**
 * Standalone pure restart reconciler.
 *
 * Partitions persisted work items into:
 * - `dispatch`: pending items safe to start after restart
 * - `hold`: uncertain dispatches kept paused until their outcome is verified
 * - `skip`: finished items that must not run again
 *
 * All functions are pure and deterministic with no IO or external dependencies.
 */

/** Statuses treated as finished work and skipped on restart. */
export const TERMINAL_STATUSES = Object.freeze([
  'completed',
  'succeeded',
  'failed',
  'cancelled',
  'skipped',
]);

/** Statuses treated as uncertain dispatches and held on restart. */
export const UNCERTAIN_STATUSES = Object.freeze([
  'dispatched',
  'dispatching',
  'in_flight',
  'running',
  'uncertain',
  'unknown',
]);

/** Statuses eligible for dispatch when not otherwise marked finished or uncertain. */
export const PENDING_STATUSES = Object.freeze(['pending', 'queued', 'ready']);

/** Allowed outcomes when manually resolving a held dispatch. */
export const RESOLUTION_OUTCOMES = Object.freeze([
  'completed',
  'failed',
  'cancelled',
  'not_started',
]);

const TERMINAL_SET = new Set(TERMINAL_STATUSES);
const UNCERTAIN_SET = new Set(UNCERTAIN_STATUSES);
const KNOWN_STATUS_SET = new Set([
  ...TERMINAL_STATUSES,
  ...UNCERTAIN_STATUSES,
  ...PENDING_STATUSES,
]);
const RESOLUTION_OUTCOME_SET = new Set(RESOLUTION_OUTCOMES);

function assertPlainObject(value, label) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new TypeError(`${label} must be a plain object`);
  }
}

function assertNonEmptyId(value, label) {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new TypeError(`${label} must be a non-empty string`);
  }
}

function toIdSet(value, label) {
  if (value === undefined) {
    return new Set();
  }
  if (
    value === null ||
    typeof value !== 'object' ||
    typeof value[Symbol.iterator] !== 'function'
  ) {
    throw new TypeError(`${label} must be an iterable of non-empty strings`);
  }
  const ids = new Set();
  for (const id of value) {
    assertNonEmptyId(id, `${label} entry`);
    ids.add(id);
  }
  return ids;
}

function validateOptions(options) {
  if (options === undefined) {
    return { completedIds: new Set(), uncertainIds: new Set() };
  }
  assertPlainObject(options, 'options');
  return {
    completedIds: toIdSet(options.completedIds, 'options.completedIds'),
    uncertainIds: toIdSet(options.uncertainIds, 'options.uncertainIds'),
  };
}

function classifyNormalized(item, completedIds, uncertainIds) {
  assertPlainObject(item, 'item');
  assertNonEmptyId(item.id, 'item.id');

  const status = item.status === undefined ? 'pending' : item.status;
  if (typeof status !== 'string' || !KNOWN_STATUS_SET.has(status)) {
    throw new RangeError(`Unknown status for ${item.id}: ${String(status)}`);
  }
  if (item.dispatched !== undefined && typeof item.dispatched !== 'boolean') {
    throw new TypeError(`item.dispatched must be a boolean for ${item.id}`);
  }

  let action;
  let reason;
  if (completedIds.has(item.id)) {
    action = 'skip';
    reason = 'completed_override';
  } else if (TERMINAL_SET.has(status)) {
    action = 'skip';
    reason = 'terminal_status';
  } else if (uncertainIds.has(item.id)) {
    action = 'hold';
    reason = 'uncertain_override';
  } else if (UNCERTAIN_SET.has(status)) {
    action = 'hold';
    reason = 'uncertain_status';
  } else if (item.dispatched === true) {
    action = 'hold';
    reason = 'dispatched_unconfirmed';
  } else {
    action = 'dispatch';
    reason = 'ready';
  }

  return Object.freeze({ ...item, status, action, reason });
}

function buildPlan(dispatch, hold, skip) {
  return Object.freeze({
    dispatch: Object.freeze(dispatch),
    hold: Object.freeze(hold),
    skip: Object.freeze(skip),
    summary: Object.freeze({
      total: dispatch.length + hold.length + skip.length,
      dispatch: dispatch.length,
      hold: hold.length,
      skip: skip.length,
    }),
  });
}

/**
 * Classifies a single work item for restart reconciliation.
 *
 * Precedence: durable completion (`completedIds` or terminal status) wins over
 * uncertainty (`uncertainIds`, uncertain status, or `dispatched: true`), which
 * in turn prevents re-dispatch.
 *
 * @param {object} item Work item with a non-empty string `id`.
 * @param {object} [options] Optional override ID sets.
 * @param {Iterable<string>} [options.completedIds] IDs confirmed finished.
 * @param {Iterable<string>} [options.uncertainIds] IDs with uncertain dispatch outcome.
 * @returns {object} Frozen classified work item with normalized `status`, `action`, and `reason`.
 */
export function classifyDispatch(item, options = {}) {
  const { completedIds, uncertainIds } = validateOptions(options);
  return classifyNormalized(item, completedIds, uncertainIds);
}

/**
 * Reconciles persisted work items after a restart without mutating inputs.
 *
 * Rejects duplicate IDs and invalid items or options.
 *
 * @param {Array<object>} items Work items persisted prior to restart.
 * @param {object} [options] Optional override ID sets.
 * @param {Iterable<string>} [options.completedIds] IDs confirmed finished.
 * @param {Iterable<string>} [options.uncertainIds] IDs with uncertain dispatch outcome.
 * @returns {object} Frozen plan with `dispatch`, `hold`, `skip`, and `summary`.
 */
export function reconcileRestart(items, options = {}) {
  if (!Array.isArray(items)) {
    throw new TypeError('items must be an array');
  }
  const { completedIds, uncertainIds } = validateOptions(options);
  const seenIds = new Set();
  const buckets = { dispatch: [], hold: [], skip: [] };

  for (const item of items) {
    const entry = classifyNormalized(item, completedIds, uncertainIds);
    if (seenIds.has(entry.id)) {
      throw new RangeError(`Duplicate item id: ${entry.id}`);
    }
    seenIds.add(entry.id);
    buckets[entry.action].push(entry);
  }

  return buildPlan(buckets.dispatch, buckets.hold, buckets.skip);
}

/**
 * Resolves a held dispatch into a new frozen reconciliation plan.
 *
 * `'not_started'` moves the item to `dispatch`; terminal outcomes move it to `skip`.
 *
 * @param {object} plan Reconciliation plan returned by `reconcileRestart`.
 * @param {string} id ID of the held dispatch to resolve.
 * @param {'completed'|'failed'|'cancelled'|'not_started'} outcome Verified outcome.
 * @returns {object} New frozen plan reflecting the resolution.
 */
export function resolveHeldDispatch(plan, id, outcome) {
  assertPlainObject(plan, 'plan');
  if (
    !Array.isArray(plan.dispatch) ||
    !Array.isArray(plan.hold) ||
    !Array.isArray(plan.skip)
  ) {
    throw new TypeError('plan must contain dispatch, hold, and skip arrays');
  }
  assertNonEmptyId(id, 'id');
  if (typeof outcome !== 'string' || !RESOLUTION_OUTCOME_SET.has(outcome)) {
    throw new RangeError(`Unknown resolution outcome: ${String(outcome)}`);
  }

  const holdIndex = plan.hold.findIndex((entry) => entry && entry.id === id);
  if (holdIndex === -1) {
    throw new RangeError(`Held dispatch not found: ${id}`);
  }

  const nextDispatch = [...plan.dispatch];
  const nextHold = [...plan.hold];
  const nextSkip = [...plan.skip];
  const [entry] = nextHold.splice(holdIndex, 1);

  if (outcome === 'not_started') {
    const resolved = {
      ...entry,
      action: 'dispatch',
      reason: 'confirmed_not_started',
    };
    if (UNCERTAIN_SET.has(entry.status)) {
      resolved.status = 'pending';
    }
    if (entry.dispatched === true) {
      resolved.dispatched = false;
    }
    nextDispatch.push(Object.freeze(resolved));
  } else {
    nextSkip.push(
      Object.freeze({
        ...entry,
        status: outcome,
        action: 'skip',
        reason: 'resolved_terminal',
      }),
    );
  }

  return buildPlan(nextDispatch, nextHold, nextSkip);
}
