import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  createDecisionValidator,
  validateDecision,
} from '../orchestration/bootstrap-3.mjs';

const NOW = 1_000_000;
const APPROVED_TASKS = ['task-alpha', 'task-beta'];
const BINDINGS = [
  { decisionId: 'dec-1', taskId: 'task-alpha', revision: 0 },
  { decisionId: 'dec-2', taskId: 'task-alpha', revision: 3 },
  { decisionId: 'dec-3', taskId: 'task-beta', revision: 1 },
];

describe('validateDecision (stateless)', () => {
  it('accepts a valid bound decision without mutating seenIds', () => {
    const seenIds = new Set();
    const result = validateDecision(
      { decisionId: 'dec-2', taskId: 'task-alpha', revision: 3, expiresAt: NOW + 1 },
      { approvedTaskIds: APPROVED_TASKS, bindings: BINDINGS, seenIds, nowMs: NOW },
    );

    assert.deepEqual(result, {
      ok: true,
      decisionId: 'dec-2',
      taskId: 'task-alpha',
      revision: 3,
    });
    assert.equal(seenIds.size, 0);
  });

  it('rejects replayed decision IDs supplied in seenIds', () => {
    const result = validateDecision(
      { decisionId: 'dec-1', taskId: 'task-alpha', revision: 0, expiresAt: NOW + 500 },
      { approvedTaskIds: APPROVED_TASKS, bindings: BINDINGS, seenIds: ['dec-1'], nowMs: NOW },
    );

    assert.equal(result.ok, false);
    assert.equal(result.code, 'REPLAY');
  });

  it('rejects invalid nowMs', () => {
    const result = validateDecision(
      { decisionId: 'dec-1', taskId: 'task-alpha', revision: 0, expiresAt: NOW + 500 },
      { approvedTaskIds: APPROVED_TASKS, bindings: BINDINGS, nowMs: Number.NaN },
    );

    assert.equal(result.ok, false);
    assert.equal(result.code, 'INVALID_TIME');
  });

  it('rejects prototype-inherited properties on decision', () => {
    const decision = Object.create({
      decisionId: 'dec-1',
      taskId: 'task-alpha',
      revision: 0,
      expiresAt: NOW + 500,
    });
    const result = validateDecision(decision, {
      approvedTaskIds: APPROVED_TASKS,
      bindings: BINDINGS,
      nowMs: NOW,
    });

    assert.equal(result.ok, false);
    assert.equal(result.code, 'INVALID_DECISION');
  });
});

describe('createDecisionValidator (replay-tracking)', () => {
  it('accepts distinct bound decisions and records consumed IDs', () => {
    const validator = createDecisionValidator({
      approvedTaskIds: APPROVED_TASKS,
      bindings: BINDINGS,
      now: () => NOW,
    });

    const first = validator.validate({
      decisionId: 'dec-1',
      taskId: 'task-alpha',
      revision: 0,
      expiresAt: NOW + 100,
    });
    const second = validator.validate({
      decisionId: 'dec-3',
      taskId: 'task-beta',
      revision: 1,
      expiresAt: NOW + 100,
    });

    assert.deepEqual(first, {
      ok: true,
      decisionId: 'dec-1',
      taskId: 'task-alpha',
      revision: 0,
    });
    assert.deepEqual(second, {
      ok: true,
      decisionId: 'dec-3',
      taskId: 'task-beta',
      revision: 1,
    });
    assert.equal(validator.isConsumed('dec-1'), true);
    assert.equal(validator.isConsumed('dec-2'), false);
    assert.equal(validator.isConsumed('dec-3'), true);
  });

  it('rejects replay of an already accepted decision even with altered fields', () => {
    const validator = createDecisionValidator({
      approvedTaskIds: APPROVED_TASKS,
      bindings: BINDINGS,
      now: () => NOW,
    });

    assert.equal(
      validator.validate({
        decisionId: 'dec-2',
        taskId: 'task-alpha',
        revision: 3,
        expiresAt: NOW + 100,
      }).ok,
      true,
    );

    const exactReplay = validator.validate({
      decisionId: 'dec-2',
      taskId: 'task-alpha',
      revision: 3,
      expiresAt: NOW + 100,
    });
    const alteredReplay = validator.validate({
      decisionId: 'dec-2',
      taskId: 'task-beta',
      revision: 99,
      expiresAt: NOW + 500,
    });

    assert.equal(exactReplay.ok, false);
    assert.equal(exactReplay.code, 'REPLAY');
    assert.equal(alteredReplay.ok, false);
    assert.equal(alteredReplay.code, 'REPLAY');
  });

  it('rejects expired replies at and before nowMs without consuming the ID', () => {
    const validator = createDecisionValidator({
      approvedTaskIds: APPROVED_TASKS,
      bindings: BINDINGS,
      now: () => NOW,
    });

    const past = validator.validate({
      decisionId: 'dec-1',
      taskId: 'task-alpha',
      revision: 0,
      expiresAt: NOW - 1,
    });
    const boundary = validator.validate({
      decisionId: 'dec-1',
      taskId: 'task-alpha',
      revision: 0,
      expiresAt: NOW,
    });
    const valid = validator.validate({
      decisionId: 'dec-1',
      taskId: 'task-alpha',
      revision: 0,
      expiresAt: NOW + 10,
    });

    assert.equal(past.ok, false);
    assert.equal(past.code, 'EXPIRED');
    assert.equal(boundary.ok, false);
    assert.equal(boundary.code, 'EXPIRED');
    assert.equal(valid.ok, true);
  });

  it('rejects unknown decisionId, task mismatch, and revision mismatch without consuming', () => {
    const validator = createDecisionValidator({
      approvedTaskIds: APPROVED_TASKS,
      bindings: BINDINGS,
      now: () => NOW,
    });

    const unknown = validator.validate({
      decisionId: 'dec-unknown',
      taskId: 'task-alpha',
      revision: 0,
      expiresAt: NOW + 100,
    });
    const taskMismatch = validator.validate({
      decisionId: 'dec-2',
      taskId: 'task-beta',
      revision: 3,
      expiresAt: NOW + 100,
    });
    const revMismatch = validator.validate({
      decisionId: 'dec-2',
      taskId: 'task-alpha',
      revision: 2,
      expiresAt: NOW + 100,
    });

    assert.equal(unknown.code, 'UNKNOWN_DECISION');
    assert.equal(taskMismatch.code, 'TASK_MISMATCH');
    assert.equal(revMismatch.code, 'REVISION_MISMATCH');
    assert.equal(validator.isConsumed('dec-2'), false);

    assert.equal(
      validator.validate({
        decisionId: 'dec-2',
        taskId: 'task-alpha',
        revision: 3,
        expiresAt: NOW + 100,
      }).ok,
      true,
    );
  });

  it('rejects malformed decision payloads', () => {
    const validator = createDecisionValidator({
      approvedTaskIds: APPROVED_TASKS,
      bindings: BINDINGS,
      now: () => NOW,
    });

    const invalidCases = [
      null,
      [],
      { decisionId: ' dec-1 ', taskId: 'task-alpha', revision: 0, expiresAt: NOW + 100 },
      { decisionId: 'dec-1', taskId: '', revision: 0, expiresAt: NOW + 100 },
      { decisionId: 'dec-1', taskId: 'task-alpha', revision: -1, expiresAt: NOW + 100 },
      { decisionId: 'dec-1', taskId: 'task-alpha', revision: 1.5, expiresAt: NOW + 100 },
      { decisionId: 'dec-1', taskId: 'task-alpha', revision: 0, expiresAt: Number.POSITIVE_INFINITY },
    ];

    for (const payload of invalidCases) {
      const result = validator.validate(payload);
      assert.equal(result.ok, false);
      assert.equal(result.code, 'INVALID_DECISION');
    }
  });

  it('uses explicit per-call nowMs override when provided', () => {
    const validator = createDecisionValidator({
      approvedTaskIds: APPROVED_TASKS,
      bindings: BINDINGS,
      now: () => NOW,
    });

    const expiredAtOverride = validator.validate(
      { decisionId: 'dec-1', taskId: 'task-alpha', revision: 0, expiresAt: NOW + 50 },
      NOW + 50,
    );
    const badOverride = validator.validate(
      { decisionId: 'dec-1', taskId: 'task-alpha', revision: 0, expiresAt: NOW + 50 },
      null,
    );

    assert.equal(expiredAtOverride.code, 'EXPIRED');
    assert.equal(badOverride.code, 'INVALID_TIME');
  });

  it('throws on invalid validator configuration', () => {
    assert.throws(
      () =>
        createDecisionValidator({
          approvedTaskIds: APPROVED_TASKS,
          bindings: [{ decisionId: 'dec-x', taskId: 'unapproved', revision: 0 }],
        }),
      RangeError,
    );
    assert.throws(
      () =>
        createDecisionValidator({
          approvedTaskIds: APPROVED_TASKS,
          bindings: [
            { decisionId: 'dec-dup', taskId: 'task-alpha', revision: 0 },
            { decisionId: 'dec-dup', taskId: 'task-beta', revision: 1 },
          ],
        }),
      RangeError,
    );
    assert.throws(
      () =>
        createDecisionValidator({
          approvedTaskIds: APPROVED_TASKS,
          bindings: [{ decisionId: 'dec-x', taskId: 'task-alpha', revision: -1 }],
        }),
      TypeError,
    );
    assert.throws(
      () =>
        createDecisionValidator({
          approvedTaskIds: APPROVED_TASKS,
          bindings: BINDINGS,
          now: 'not-a-function',
        }),
      TypeError,
    );
  });
});
