import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createReservationLedger,
  reserve,
  getLedgerSnapshot,
} from '../orchestration/bootstrap-4.mjs';

test('reserves cumulative calls and time up to exact budget limits', () => {
  const ledger = createReservationLedger({ maxCalls: 3, maxTimeMs: 500 });
  const initial = getLedgerSnapshot(ledger);
  assert.equal(Object.isFrozen(initial), true);
  assert.deepEqual(initial, {
    maxCalls: 3,
    maxTimeMs: 500,
    usedCalls: 0,
    usedTimeMs: 0,
    remainingCalls: 3,
    remainingTimeMs: 500,
    claimCount: 0,
  });

  const first = reserve(ledger, { id: 'c1', calls: 1, timeMs: 200 });
  assert.equal(Object.isFrozen(first), true);
  assert.deepEqual(first, {
    id: 'c1',
    calls: 1,
    timeMs: 200,
    usedCalls: 1,
    usedTimeMs: 200,
    remainingCalls: 2,
    remainingTimeMs: 300,
  });

  const second = reserve(ledger, { id: 'c2', calls: 2, timeMs: 300 });
  assert.deepEqual(second, {
    id: 'c2',
    calls: 2,
    timeMs: 300,
    usedCalls: 3,
    usedTimeMs: 500,
    remainingCalls: 0,
    remainingTimeMs: 0,
  });

  assert.deepEqual(getLedgerSnapshot(ledger), {
    maxCalls: 3,
    maxTimeMs: 500,
    usedCalls: 3,
    usedTimeMs: 500,
    remainingCalls: 0,
    remainingTimeMs: 0,
    claimCount: 2,
  });
});

test('rejects duplicate claim IDs without mutating cumulative totals', () => {
  const ledger = createReservationLedger({ maxCalls: 3, maxTimeMs: 500 });
  reserve(ledger, { id: 'dup', calls: 1, timeMs: 100 });

  assert.throws(
    () => reserve(ledger, { id: 'dup', calls: 1, timeMs: 50 }),
    { code: 'DUPLICATE_CLAIM' },
  );

  assert.deepEqual(getLedgerSnapshot(ledger), {
    maxCalls: 3,
    maxTimeMs: 500,
    usedCalls: 1,
    usedTimeMs: 100,
    remainingCalls: 2,
    remainingTimeMs: 400,
    claimCount: 1,
  });
});

test('rejects call and time overdraws atomically without consuming the claim ID', () => {
  const ledger = createReservationLedger({ maxCalls: 2, maxTimeMs: 100 });
  reserve(ledger, { id: 'a', calls: 1, timeMs: 40 });

  assert.throws(
    () => reserve(ledger, { id: 'b', calls: 2, timeMs: 10 }),
    { code: 'CALL_OVERDRAW' },
  );
  assert.throws(
    () => reserve(ledger, { id: 'b', calls: 1, timeMs: 61 }),
    { code: 'TIME_OVERDRAW' },
  );

  assert.deepEqual(getLedgerSnapshot(ledger), {
    maxCalls: 2,
    maxTimeMs: 100,
    usedCalls: 1,
    usedTimeMs: 40,
    remainingCalls: 1,
    remainingTimeMs: 60,
    claimCount: 1,
  });

  const retry = reserve(ledger, { id: 'b', calls: 1, timeMs: 60 });
  assert.deepEqual(retry, {
    id: 'b',
    calls: 1,
    timeMs: 60,
    usedCalls: 2,
    usedTimeMs: 100,
    remainingCalls: 0,
    remainingTimeMs: 0,
  });
});

test('tracks zero-cost claims for duplicate rejection', () => {
  const ledger = createReservationLedger({ maxCalls: 0, maxTimeMs: 0 });
  const receipt = reserve(ledger, { id: 'zero', calls: 0, timeMs: 0 });
  assert.deepEqual(receipt, {
    id: 'zero',
    calls: 0,
    timeMs: 0,
    usedCalls: 0,
    usedTimeMs: 0,
    remainingCalls: 0,
    remainingTimeMs: 0,
  });
  assert.throws(
    () => reserve(ledger, { id: 'zero', calls: 0, timeMs: 0 }),
    { code: 'DUPLICATE_CLAIM' },
  );
});

test('rejects invalid limits, ledger handles, and claim fields', () => {
  assert.throws(() => createReservationLedger(null), TypeError);
  assert.throws(() => createReservationLedger({ maxCalls: -1, maxTimeMs: 10 }), RangeError);
  assert.throws(() => createReservationLedger({ maxCalls: 1, maxTimeMs: 1.5 }), RangeError);

  assert.throws(() => getLedgerSnapshot({ maxCalls: 1, maxTimeMs: 1 }), TypeError);
  assert.throws(() => reserve({ maxCalls: 1, maxTimeMs: 1 }, { id: 'x', calls: 1, timeMs: 1 }), TypeError);

  const ledger = createReservationLedger({ maxCalls: 5, maxTimeMs: 100 });
  assert.throws(() => reserve(ledger, null), TypeError);
  assert.throws(() => reserve(ledger, { id: '  ', calls: 1, timeMs: 1 }), TypeError);
  assert.throws(() => reserve(ledger, { id: 'x', calls: Number.NaN, timeMs: 1 }), RangeError);
  assert.throws(() => reserve(ledger, { id: 'x', calls: 1, timeMs: -5 }), RangeError);

  assert.deepEqual(getLedgerSnapshot(ledger), {
    maxCalls: 5,
    maxTimeMs: 100,
    usedCalls: 0,
    usedTimeMs: 0,
    remainingCalls: 5,
    remainingTimeMs: 100,
    claimCount: 0,
  });
});
