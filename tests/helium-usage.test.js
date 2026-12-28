import test from 'node:test';
import assert from 'node:assert/strict';
import { turnSamples, contextReport } from '../orchestration/context.mjs';
import { snapshot, changes } from '../orchestration/usage.mjs';

const at = (s) => new Date(s * 1000).toISOString();
const event = (s, payload) => JSON.stringify({ timestamp: at(s), type: 'event_msg', payload });
const start = (s) => event(s, { type: 'task_started' });
const sample = (s, used, reset = 18000) => event(s, {
  type: 'token_count',
  info: { last_token_usage: { input_tokens: 300, cached_input_tokens: 240, private: 'secret' } },
  rate_limits: {
    limit_id: 'codex',
    primary: { window_minutes: 300, used_percent: used, resets_at: reset },
  },
});

test('first input and account gap stay separate from metered usage', async () => {
  const lines = [start(1), sample(2, 10), start(3), 'bad', sample(4, 13), sample(5, 14), start(8)];
  const turn = await turnSamples(lines, 6000);
  const before = { at: at(6), codex: { 300: { remaining: 85, reset: 18000 } } };
  const after = { at: at(7), codex: { 300: { remaining: 84, reset: 18000 } } };
  const report = contextReport(turn, before, after);
  assert.deepEqual(report.input, { at: at(4), total: 300, cached: 240, uncached: 60 });
  assert.equal(report.previousToFirst[300], 3);
  assert.equal(report.firstToBegin[300], 2);
  assert.equal(report.previousToBegin[300], 5);
  assert.equal(report.previousToEnd[300], 6);
  assert.equal(report.previousToEnd[10080], 'unavailable');
  assert.equal(changes(before, after).codex[300], 1);
  assert.ok(!JSON.stringify(report).includes('secret'));
});

test('late initial sample, reset and missing prior turn do not invent costs', async () => {
  const turn = await turnSamples([sample(1, 90), start(2), sample(4, 0, 19000)], 5000);
  const report = contextReport(turn, { at: at(3) }, {});
  assert.equal(report.previousToFirst[300], 'window changed');
  assert.equal(report.firstToBegin, 'first sample after begin');
  const missing = await turnSamples([start(1), sample(2, 1)], 3000);
  assert.equal(contextReport(missing, {}, {}).previousToFirst[300], 'unavailable');
  assert.equal((await turnSamples([], 1)).unavailable, 'no-turn');
});

test('only idle five-hour Gemini drift is zero', () => {
  function point(s, remaining = 100) {
    const w = { remaining, reset: s + 18000 };
    const windows = { 300: w, 10080: w };
    return { at: at(s), codex: windows, gemini: windows };
  }
  const result = changes(point(1), point(99));
  assert.equal(result.gemini[300], 0);
  assert.equal(result.codex[300], 'window changed');
  assert.equal(result.gemini[10080], 'window changed');
  assert.equal(changes(point(1), point(99, 99)).gemini[300], 'window changed');
  assert.equal(changes(point(1), point(1, 95.123456)).gemini[300], 4.8765);
  assert.equal(changes(point(1), point(1, NaN)).gemini[300], 'unavailable');
});

test('quota failures are isolated and sanitized, partial readings preserved', async () => {
  const result = await snapshot({
    codex() { throw Object.assign(new Error('secret'), { code: 'EACCES', reason: 'secret' }); },
    gemini: () => ({ 300: { remaining: 0, reset: 18000 } }),
  });
  assert.equal(result.codex, null);
  assert.equal(result.gemini[300].remaining, 0);
  assert.deepEqual(result.errors, { codex: 'access-denied', gemini: 'invalid-response' });
  assert.ok(!JSON.stringify(result).includes('secret'));
});
