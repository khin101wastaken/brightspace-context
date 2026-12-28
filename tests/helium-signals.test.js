import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyFailure, idleReset } from '../orchestration/quota-signals.mjs';

const BASE = Date.UTC(2026, 0, 1, 0, 0, 0) / 1000;
const W = 18000;
const LABELS = new Set([
  'access-denied', 'cli-missing', 'timeout', 'auth', 'network', 'invalid-response', 'unknown',
]);
const s = (t, r = t + W, rem = 100) => ({
  at: new Date((BASE + t) * 1000).toISOString(), reset: BASE + r, remaining: rem,
});

test('classifyFailure maps labels in order', () => {
  const cases = [
    [{ code: 'EPERM' }, undefined, 'access-denied'], [{ code: 'EACCES' }, '', 'access-denied'],
    [{ message: 'Permission denied' }, '', 'access-denied'], [{}, 'access denied', 'access-denied'],
    [{}, 'Access is denied. Please sign in.', 'access-denied'],
    [{ code: 'ECONNRESET' }, '', 'network'],
    [{ code: 'ENOENT' }, '', 'cli-missing'], [null, 'ENOENT: missing', 'cli-missing'],
    [{ code: 'ETIMEDOUT' }, '', 'timeout'], [{ killed: true }, '', 'timeout'],
    [{ message: 'Please sign-in' }, '', 'auth'], [undefined, '401 Unauthorized', 'auth'],
    [{ message: 'connection reset' }, '', 'network'], [{ message: 'network down' }, '', 'network'],
    [null, 'DNS lookup failed', 'network'], [new SyntaxError('bad json'), '', 'invalid-response'],
    [{ name: 'SyntaxError' }, '', 'invalid-response'], [{ message: 'other' }, '', 'unknown'],
    [{ code: 'EPERM', killed: true, message: 'ENOENT DNS SyntaxError' }, 'auth', 'access-denied'],
    [{ code: 'ENOENT', killed: true }, 'unauthorized', 'cli-missing'],
    [{ killed: true, message: 'unauthorized' }, 'network', 'timeout'],
    [{ message: 'sign-in network SyntaxError' }, '', 'auth'],
    [{ message: 'DNS SyntaxError' }, '', 'network'],
  ];
  for (const [e, err, want] of cases) assert.equal(classifyFailure(e, err), want);
});

test('classifyFailure redacts secrets and handles null/primitives', () => {
  const sec = 'SYNTH_SECRET_987';
  for (const [e, err, want] of [
    [{ code: 'EPERM', message: sec }, sec, 'access-denied'],
    [new Error(`unauthorized ${sec}`), sec, 'auth'],
    [{ message: `opaque ${sec}` }, sec, 'unknown'],
  ]) {
    const out = classifyFailure(e, err);
    assert.equal(out, want);
    assert.ok(LABELS.has(out) && !out.includes(sec));
  }
  for (const x of [null, undefined, 0, 42, true, false, '', 'EPERM', Symbol('s')]) {
    assert.equal(classifyFailure(x), 'unknown');
  }
  assert.equal(classifyFailure(null, 123), 'unknown');
  assert.equal(classifyFailure({ code: 'ENOENT' }, null), 'cli-missing');
  assert.equal(classifyFailure({ killed: 'true' }), 'unknown');
});

test('idleReset validates boundaries, drift, order, gap, expiry, and malformed data', () => {
  const ok = [
    [s(0), s(60)], [s(0, 18060), s(17999, 35999)], [s(0, 17940), s(60, 18000)],
    [s(0, 17940), s(17939, 35939)],
    [{ at: '2025-12-31T19:00:00-05:00', reset: BASE + W, remaining: 100 }, s(60)],
  ];
  for (const [a, b] of ok) assert.equal(idleReset(a, b), true);
  const bad = [
    [s(0, 18000, 99), s(60)], [s(0), s(60, 18060, 99)],
    [s(0, 18061), s(120, 18120)], [s(0, 17939), s(120, 18120)],
    [s(0, 18000), s(120, 18181)], [s(0, 18000), s(120, 18059)],
    [s(60), s(0)], [s(0, 18000), s(0, 18010)], [s(0, 18000), s(10, 18000)], [s(0, 18010), s(10, 18000)],
    [s(0, 18060), s(18000, 36000)], [s(0, 18060), s(18001, 36001)],
    [s(0, 17940), s(17940, 35940)], [s(0, 17940), s(17950, 35950)],
    [null, s(60)], [s(0), null], [[], []], [{ ...s(0), remaining: '100' }, s(60)],
    [{ ...s(0), remaining: true }, s(60)], [s(0), { ...s(60), reset: String(BASE + 18060) }],
    [{ ...s(0), reset: NaN }, s(60)], [{ ...s(0), reset: Infinity }, s(60)],
    [{ ...s(0), at: '2026-01-01' }, s(60)], [{ ...s(0), at: '2026-01-01T00:00:00' }, s(60)],
    [{ ...s(0), at: '2026-02-30T00:00:00Z' }, s(60)], [{ ...s(0), at: BASE }, s(60)],
  ];
  for (const [a, b] of bad) assert.equal(idleReset(a, b), false);
});
