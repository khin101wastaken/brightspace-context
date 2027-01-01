import { policy } from './policy.mjs';
import { validate } from './scope.mjs';
export function planner(m) {
  validate({ agents: [{ ...m, name: 'lead', task: m.goal }] });
  if (![0, 1].includes(m.reviewBudget)) throw Error('Specify reviewBudget 0 or 1');
  if (
    m.reviewQuestion !== undefined &&
    (m.reviewBudget !== 1 ||
      typeof m.reviewQuestion !== 'string' ||
      !m.reviewQuestion.trim() ||
      m.reviewQuestion.length > 600)
  )
    throw Error('A reviewQuestion needs reviewBudget 1 and 1-600 characters');
  const settings = policy(m);
  const task = [
    'Reuse existing utilities. Split the combined limit of ' +
      settings.limit +
      ' added lines including tests between workers in their task instructions. No extra abstractions. Request specialist only for substantive correctness or security risks.',
    'Prefer one owner for code and tests. Split only independent work. Use lowercase simple worker names dev or tests. Keep each task under 1200 characters, never over 4000. Keep review under 300 characters. Plan concisely, no code in task. You are the engineering lead. Inspect inputs, decide design, assign 1-2 implementation workers. Write ONLY orchestration/decision.json (no markdown).',
    'Schema {"agents":[{"name":"dev","task":"specific instructions and acceptance criteria","write":["path"],"read":["path"]}],"review":null}. For a justified specialist Codex review replace null with a short specific review question. Review budget ' +
      m.reviewBudget +
      '.',
    'Assign each output exactly once: ' +
      JSON.stringify(m.write) +
      '. Do not list owned files in read. Each worker sees only its own outputs and explicitly listed existing read inputs. No dependency on another worker edits. Use only supplied paths. Do not implement yourself.',
    m.goal,
  ].join('\n');
  return {
    name: 'lead',
    task,
    read: [...m.read, ...m.write],
    write: ['orchestration/decision.json'],
  };
}
export function check(m, d) {
  planner(m);
  // A writable snapshot already includes its original. Drop only redundant reads.
  if (Array.isArray(d.agents))
    d = {
      ...d,
      agents: d.agents.map((a) =>
        Array.isArray(a.read) && Array.isArray(a.write)
          ? { ...a, read: a.read.filter((f) => !a.write.includes(f)) }
          : a,
      ),
    };
  const files = validate(d);
  const allowed = new Set([...m.read, ...m.write]);
  const owned = d.agents.flatMap((a) => a.write);
  if (
    d.agents.length > 2 ||
    files.some((f) => !allowed.has(f)) ||
    owned.length !== m.write.length ||
    m.write.some((f) => !owned.includes(f))
  )
    throw Error('Lead exceeded scope');
  if (
    d.review !== null &&
    (!m.reviewBudget || typeof d.review !== 'string' || !d.review.trim() || d.review.length > 600)
  )
    throw Error('Invalid review request');
  return {
    agents: d.agents.map(({ name, task, read = [], write }) => ({ name, task, read, write })),
    review: m.reviewQuestion ?? d.review,
  };
}
