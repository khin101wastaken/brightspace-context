import assert from 'node:assert/strict';
import test from 'node:test';
import {
  classifyDispatch,
  reconcileRestart,
  resolveHeldDispatch,
} from '../orchestration/bootstrap-5.mjs';

test('reconcileRestart partitions pending, uncertain, and finished work', () => {
  const items = [
    { id: 'job-done', status: 'completed' },
    { id: 'job-failed', status: 'failed' },
    { id: 'job-in-flight', status: 'in_flight' },
    { id: 'job-unconfirmed', status: 'pending', dispatched: true },
    { id: 'job-ready', status: 'ready' },
    { id: 'job-default' },
  ];

  const plan = reconcileRestart(items);

  assert.deepEqual(
    plan.skip.map((entry) => [entry.id, entry.reason]),
    [
      ['job-done', 'terminal_status'],
      ['job-failed', 'terminal_status'],
    ],
  );
  assert.deepEqual(
    plan.hold.map((entry) => [entry.id, entry.reason]),
    [
      ['job-in-flight', 'uncertain_status'],
      ['job-unconfirmed', 'dispatched_unconfirmed'],
    ],
  );
  assert.deepEqual(
    plan.dispatch.map((entry) => [entry.id, entry.reason]),
    [
      ['job-ready', 'ready'],
      ['job-default', 'ready'],
    ],
  );
  assert.deepEqual(plan.summary, { total: 6, dispatch: 2, hold: 2, skip: 2 });
  assert.equal(Object.isFrozen(plan), true);
  assert.equal(Object.isFrozen(plan.hold), true);
  assert.equal(Object.isFrozen(plan.hold[0]), true);
});

test('reconcileRestart applies override sets and keeps inputs unmutated', () => {
  const original = { id: 'job-1', status: 'running', action: 'dispatch' };
  const items = [original, { id: 'job-2', status: 'pending' }];

  const plan = reconcileRestart(items, {
    completedIds: new Set(['job-1']),
    uncertainIds: ['job-1', 'job-2'],
  });

  assert.deepEqual(
    plan.skip.map((entry) => [entry.id, entry.reason]),
    [['job-1', 'completed_override']],
  );
  assert.deepEqual(
    plan.hold.map((entry) => [entry.id, entry.reason]),
    [['job-2', 'uncertain_override']],
  );
  assert.equal(plan.dispatch.length, 0);
  assert.equal(original.action, 'dispatch');
});

test('reconcileRestart handles empty input', () => {
  const plan = reconcileRestart([]);
  assert.deepEqual(plan.summary, { total: 0, dispatch: 0, hold: 0, skip: 0 });
  assert.deepEqual(plan.dispatch, []);
  assert.deepEqual(plan.hold, []);
  assert.deepEqual(plan.skip, []);
});

test('classifyDispatch classifies pending and unconfirmed dispatches', () => {
  assert.deepEqual(classifyDispatch({ id: 'a' }), {
    id: 'a',
    status: 'pending',
    action: 'dispatch',
    reason: 'ready',
  });
  assert.deepEqual(classifyDispatch({ id: 'b', dispatched: true }), {
    id: 'b',
    dispatched: true,
    status: 'pending',
    action: 'hold',
    reason: 'dispatched_unconfirmed',
  });
});

test('resolveHeldDispatch transitions held work without mutating prior plan', () => {
  const initial = reconcileRestart([
    { id: 'u1', status: 'dispatched' },
    { id: 'u2', status: 'unknown' },
  ]);

  const skipped = resolveHeldDispatch(initial, 'u1', 'completed');
  assert.deepEqual(
    skipped.skip.map((entry) => [entry.id, entry.status, entry.reason]),
    [['u1', 'completed', 'resolved_terminal']],
  );
  assert.deepEqual(
    skipped.hold.map((entry) => entry.id),
    ['u2'],
  );

  const requeued = resolveHeldDispatch(skipped, 'u2', 'not_started');
  assert.deepEqual(
    requeued.dispatch.map((entry) => [entry.id, entry.status, entry.reason]),
    [['u2', 'pending', 'confirmed_not_started']],
  );
  assert.equal('dispatched' in requeued.dispatch[0], false);
  assert.equal(classifyDispatch(requeued.dispatch[0]).action, 'dispatch');
  assert.deepEqual(requeued.summary, { total: 2, dispatch: 1, hold: 0, skip: 1 });
  assert.equal(initial.hold.length, 2);
});

test('resolveHeldDispatch resets uncertain status and dispatched flag on not_started', () => {
  const initial = reconcileRestart([
    { id: 'u1', status: 'dispatched', dispatched: true },
    { id: 'u2', status: 'ready', dispatched: true },
  ]);

  const step1 = resolveHeldDispatch(initial, 'u1', 'not_started');
  const resolved = resolveHeldDispatch(step1, 'u2', 'not_started');

  assert.deepEqual(resolved.dispatch[0], {
    id: 'u1',
    status: 'pending',
    dispatched: false,
    action: 'dispatch',
    reason: 'confirmed_not_started',
  });
  assert.deepEqual(resolved.dispatch[1], {
    id: 'u2',
    status: 'ready',
    dispatched: false,
    action: 'dispatch',
    reason: 'confirmed_not_started',
  });

  const reReconciled = reconcileRestart(resolved.dispatch);
  assert.deepEqual(
    reReconciled.dispatch.map((entry) => entry.id),
    ['u1', 'u2'],
  );
  assert.equal(reReconciled.hold.length, 0);
  assert.equal(classifyDispatch(resolved.dispatch[0]).action, 'dispatch');
  assert.equal(classifyDispatch(resolved.dispatch[1]).action, 'dispatch');
});

test('reconcileRestart rejects invalid inputs and duplicates', () => {
  assert.throws(() => reconcileRestart(null), TypeError);
  assert.throws(() => reconcileRestart([null]), TypeError);
  assert.throws(() => reconcileRestart([{ id: '   ' }]), TypeError);
  assert.throws(
    () => reconcileRestart([{ id: 'x', status: 'mystery' }]),
    RangeError,
  );
  assert.throws(
    () => reconcileRestart([{ id: 'x', dispatched: 'yes' }]),
    TypeError,
  );
  assert.throws(
    () => reconcileRestart([{ id: 'dup' }, { id: 'dup' }]),
    RangeError,
  );
  assert.throws(() => reconcileRestart([], null), TypeError);
  assert.throws(
    () => reconcileRestart([], { completedIds: 'job-1' }),
    TypeError,
  );
});

test('resolveHeldDispatch rejects invalid plans, IDs, and outcomes', () => {
  const plan = reconcileRestart([{ id: 'held-1', status: 'uncertain' }]);

  assert.throws(() => resolveHeldDispatch({}, 'held-1', 'completed'), TypeError);
  assert.throws(
    () => resolveHeldDispatch(plan, 'missing', 'completed'),
    RangeError,
  );
  assert.throws(
    () => resolveHeldDispatch(plan, 'held-1', 'retry_now'),
    RangeError,
  );
  assert.throws(() => resolveHeldDispatch(plan, '', 'completed'), TypeError);
});
