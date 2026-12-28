import test from 'node:test';
import assert from 'node:assert/strict';
import { check, planner } from '../orchestration/lead.mjs';
const m = { goal: 'edit', read: ['docs/input.md'], write: ['docs/out.md'], reviewBudget: 1 };
const agent = { name: 'dev', task: 'edit', write: m.write, read: m.read };
const d = { agents: [agent], review: 'Check compatibility' };
test('only owner-approved scope and explicit specialist questions pass', () => {
  assert.deepEqual(check(m, d), d);
  assert.deepEqual(check({ ...m, reviewBudget: 0 }, { ...d, review: null }).agents, [agent]);
  assert.throws(() => check({ ...m, reviewBudget: 0 }, d));
  assert.throws(() => check(m, { ...d, review: ' ' }));
  assert.throws(() => planner({ ...m, reviewBudget: 2 }));
});
test('lead cannot broaden reads, reassign inputs, duplicate owners or pass arbitrary options', () => {
  for (const agents of [
    [{ ...agent, read: ['docs/other.md'] }],
    [{ ...agent, write: m.read, read: [] }],
    [agent, { ...agent, name: 'extra' }],
  ])
    assert.throws(() => check(m, { agents, review: null }));
  assert.deepEqual(check(m, { ...d, agents: [{ ...agent, cmd: 'ignore' }] }), d);
});
test('redundant read of owned file does not grant a new path', () => {
  assert.deepEqual(
    check(m, { ...d, agents: [{ ...agent, read: [...agent.read, ...agent.write] }] }),
    d,
  );
});
