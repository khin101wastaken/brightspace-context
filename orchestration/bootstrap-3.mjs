/**
 * Standalone pure Node ESM validator that binds decision IDs and revisions to
 * preapproved local task IDs while rejecting replayed and expired replies.
 */

/**
 * @typedef {object} TaskBinding
 * @property {string} decisionId - Unique decision identifier bound to a task.
 * @property {string} taskId - Preapproved local task identifier.
 * @property {number} revision - Non-negative safe integer revision.
 */

/**
 * @typedef {object} Decision
 * @property {string} decisionId - Decision identifier being replied to.
 * @property {string} taskId - Target local task identifier.
 * @property {number} revision - Revision associated with the decision.
 * @property {number} expiresAt - Expiration timestamp in Unix epoch milliseconds.
 */

/**
 * @typedef {object} ValidationSuccess
 * @property {true} ok
 * @property {string} decisionId
 * @property {string} taskId
 * @property {number} revision
 */

/**
 * @typedef {object} ValidationFailure
 * @property {false} ok
 * @property {'INVALID_TIME'|'INVALID_DECISION'|'REPLAY'|'EXPIRED'|'UNKNOWN_DECISION'|'TASK_MISMATCH'|'REVISION_MISMATCH'} code
 * @property {string} reason
 */

/**
 * @typedef {ValidationSuccess|ValidationFailure} ValidationResult
 */

/**
 * @typedef {object} DecisionValidator
 * @property {(decision: unknown, nowMs?: number) => ValidationResult} validate - Validates a decision and records its ID only when accepted.
 * @property {(decisionId: string) => boolean} isConsumed - Reports whether a decision ID has already been accepted.
 */

const isRecord = (value) =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isNonEmptyId = (value) =>
  typeof value === 'string' && value.length > 0 && value.trim() === value;

const isValidRevision = (value) =>
  Number.isSafeInteger(value) && value >= 0;

const isFiniteTime = (value) =>
  typeof value === 'number' && Number.isFinite(value);

const hasOwn = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);

const fail = (code, reason) => ({ ok: false, code, reason });

/**
 * Validates and indexes preapproved task IDs and decision bindings.
 *
 * @param {Iterable<string>} approvedTaskIds
 * @param {Iterable<TaskBinding>} bindings
 * @returns {Map<string, { taskId: string, revision: number }>}
 */
function buildBindingIndex(approvedTaskIds, bindings) {
  if (approvedTaskIds == null || typeof approvedTaskIds[Symbol.iterator] !== 'function') {
    throw new TypeError('approvedTaskIds must be an iterable of non-empty strings.');
  }
  if (bindings == null || typeof bindings[Symbol.iterator] !== 'function') {
    throw new TypeError('bindings must be an iterable of binding objects.');
  }

  const allowedTasks = new Set();
  for (const taskId of approvedTaskIds) {
    if (!isNonEmptyId(taskId)) {
      throw new TypeError('Each approved taskId must be a non-empty trimmed string.');
    }
    allowedTasks.add(taskId);
  }

  const index = new Map();
  for (const entry of bindings) {
    if (
      !isRecord(entry) ||
      !hasOwn(entry, 'decisionId') ||
      !hasOwn(entry, 'taskId') ||
      !hasOwn(entry, 'revision')
    ) {
      throw new TypeError('Each binding must provide decisionId, taskId, and revision.');
    }
    if (!isNonEmptyId(entry.decisionId)) {
      throw new TypeError('Binding decisionId must be a non-empty trimmed string.');
    }
    if (!isNonEmptyId(entry.taskId)) {
      throw new TypeError('Binding taskId must be a non-empty trimmed string.');
    }
    if (!isValidRevision(entry.revision)) {
      throw new TypeError('Binding revision must be a non-negative safe integer.');
    }
    if (!allowedTasks.has(entry.taskId)) {
      throw new RangeError(`Binding taskId "${entry.taskId}" is not in approvedTaskIds.`);
    }
    if (index.has(entry.decisionId)) {
      throw new RangeError(`Duplicate binding for decisionId "${entry.decisionId}".`);
    }
    index.set(entry.decisionId, { taskId: entry.taskId, revision: entry.revision });
  }

  return index;
}

/**
 * Core validation routine shared by stateless and replay-tracking entry points.
 *
 * @param {unknown} decision
 * @param {Map<string, { taskId: string, revision: number }>} index
 * @param {Set<string>} seenIds
 * @param {number} nowMs
 * @returns {ValidationResult}
 */
function evaluateDecision(decision, index, seenIds, nowMs) {
  if (!isFiniteTime(nowMs)) {
    return fail('INVALID_TIME', 'nowMs must be a finite number.');
  }

  if (
    !isRecord(decision) ||
    !hasOwn(decision, 'decisionId') ||
    !hasOwn(decision, 'taskId') ||
    !hasOwn(decision, 'revision') ||
    !hasOwn(decision, 'expiresAt')
  ) {
    return fail('INVALID_DECISION', 'Decision must be an object with decisionId, taskId, revision, and expiresAt.');
  }

  const { decisionId, taskId, revision, expiresAt } = decision;

  if (!isNonEmptyId(decisionId)) {
    return fail('INVALID_DECISION', 'decisionId must be a non-empty trimmed string.');
  }
  if (!isNonEmptyId(taskId)) {
    return fail('INVALID_DECISION', 'taskId must be a non-empty trimmed string.');
  }
  if (!isValidRevision(revision)) {
    return fail('INVALID_DECISION', 'revision must be a non-negative safe integer.');
  }
  if (!isFiniteTime(expiresAt)) {
    return fail('INVALID_DECISION', 'expiresAt must be a finite epoch timestamp in milliseconds.');
  }

  if (seenIds.has(decisionId)) {
    return fail('REPLAY', `Decision "${decisionId}" has already been consumed.`);
  }
  if (expiresAt <= nowMs) {
    return fail('EXPIRED', `Decision "${decisionId}" expired at ${expiresAt}.`);
  }

  const binding = index.get(decisionId);
  if (!binding) {
    return fail('UNKNOWN_DECISION', `Decision "${decisionId}" is not bound to any preapproved task.`);
  }
  if (taskId !== binding.taskId) {
    return fail('TASK_MISMATCH', `Decision "${decisionId}" taskId does not match the bound task.`);
  }
  if (revision !== binding.revision) {
    return fail('REVISION_MISMATCH', `Decision "${decisionId}" revision does not match the bound revision.`);
  }

  return {
    ok: true,
    decisionId,
    taskId: binding.taskId,
    revision: binding.revision,
  };
}

/**
 * Purely validates a decision reply against preapproved local task IDs,
 * explicit ID/revision bindings, previously seen decision IDs, and `nowMs`.
 * Does not mutate `seenIds`.
 *
 * @param {unknown} decision - Untrusted decision reply payload.
 * @param {object} context - Validation context.
 * @param {Iterable<string>} context.approvedTaskIds - Allowed local task IDs.
 * @param {Iterable<TaskBinding>} context.bindings - Preapproved ID/revision bindings.
 * @param {Iterable<string>} [context.seenIds] - Already-consumed decision IDs.
 * @param {number} context.nowMs - Current time in Unix epoch milliseconds.
 * @returns {ValidationResult}
 */
export function validateDecision(decision, context) {
  if (!isRecord(context)) {
    throw new TypeError('context must be an object.');
  }
  const index = buildBindingIndex(context.approvedTaskIds, context.bindings);
  const seenIds = context.seenIds == null
    ? new Set()
    : context.seenIds instanceof Set
      ? context.seenIds
      : new Set(context.seenIds);

  return evaluateDecision(decision, index, seenIds, context.nowMs);
}

/**
 * Creates an in-memory replay-tracking decision validator bound to preapproved
 * local task IDs and decision/revision bindings.
 *
 * @param {object} options
 * @param {Iterable<string>} options.approvedTaskIds - Allowed local task IDs.
 * @param {Iterable<TaskBinding>} options.bindings - Preapproved ID/revision bindings.
 * @param {() => number} [options.now] - Deterministic clock returning epoch milliseconds.
 * @returns {DecisionValidator}
 */
export function createDecisionValidator(options) {
  if (!isRecord(options)) {
    throw new TypeError('options must be an object.');
  }
  const now = options.now === undefined ? () => Date.now() : options.now;
  if (typeof now !== 'function') {
    throw new TypeError('now must be a function returning epoch milliseconds.');
  }

  const index = buildBindingIndex(options.approvedTaskIds, options.bindings);
  const consumedIds = new Set();

  return {
    validate(decision, nowMs) {
      const effectiveNow = nowMs === undefined ? now() : nowMs;
      const result = evaluateDecision(decision, index, consumedIds, effectiveNow);
      if (result.ok) {
        consumedIds.add(result.decisionId);
      }
      return result;
    },
    isConsumed(decisionId) {
      return isNonEmptyId(decisionId) && consumedIds.has(decisionId);
    },
  };
}
