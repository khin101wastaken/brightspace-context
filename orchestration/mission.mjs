import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { isBuiltin } from 'node:module';
import { read, hash } from './scope.mjs';
import { planner, check } from './lead.mjs';
import { dependencies, testList } from './verify.mjs';
import { policy } from './policy.mjs';

export const fingerprint = (bytes) => (bytes === null ? null : hash(bytes));
export const pins = (files) => [...files].map(([f, bytes]) => [f, fingerprint(bytes)]);
export const signature = (value) => hash(JSON.stringify(value));

export function revision() {
  const git = (...args) => {
    const r = spawnSync('git', args, { encoding: 'utf8', windowsHide: true, timeout: 5000 });
    if (r.error) throw Error('Git unavailable');
    return r.status === 0 ? r.stdout.trim() : null;
  };
  const prefix = git('rev-parse', '--show-prefix');
  if (prefix) throw Error('Run from the checkout root');
  if (prefix === null) return { branch: null, head: null };
  return {
    branch: git('symbolic-ref', '--short', '-q', 'HEAD'),
    head: git('rev-parse', '--verify', 'HEAD'),
  };
}

// Parse only existing static ESM imports reachable from tests. Never evaluate source,
// resolve packages from the host, or expand a worker's allowlist.
function imports(tests, files) {
  const sources = [...files].filter(
    ([f, data]) => data && /\.m?js$/.test(f) && !f.startsWith('node_modules/'),
  );
  if (!sources.length) return;
  const parsed = spawnSync(
    process.execPath,
    [
      '--no-warnings',
      '--experimental-vm-modules',
      '-e',
      "const vm = require('node:vm');const entries = JSON.parse(require('node:fs').readFileSync(0,'utf8'));" +
        'console.log(JSON.stringify(entries.map(([f,s])=>{try{return [f,new vm.SourceTextModule(s).dependencySpecifiers]}catch{return [f,null]}})))',
    ],
    {
      input: JSON.stringify(sources.map(([f, data]) => [f, data.toString()])),
      env: { SystemRoot: process.env.SystemRoot },
      encoding: 'utf8',
      timeout: 10000,
      windowsHide: true,
    },
  );
  if (parsed.status !== 0) throw Error('Unable to inspect test imports');
  const graph = new Map(JSON.parse(parsed.stdout));
  const queue = new Set(tests);
  for (const file of queue) {
    if (graph.get(file) === null) throw Error('Cannot parse test dependency ' + file);
    for (const spec of graph.get(file) ?? []) {
      if (
        isBuiltin(spec) ||
        (spec === 'smol-toml' && files.has('node_modules/smol-toml/package.json'))
      )
        continue;
      if (!/^\.\.?\//.test(spec)) throw Error('Unsupported import in ' + file + ': ' + spec);
      const target = path.posix.join(path.posix.dirname(file), spec);
      if (!files.has(target)) throw Error('Missing test dependency ' + target + ' for ' + file);
      queue.add(target);
    }
  }
}

export function limits(m, route) {
  const minimum = route === 'lead' ? 2 : 1;
  const possible = (route === 'lead' ? 3 : 1) + policy(m).repairs + m.reviewBudget;
  const calls = m.maxCalls ?? possible;
  const seconds = m.maxSeconds ?? 960;
  if (!Number.isInteger(calls) || calls < minimum + (m.reviewQuestion ? 1 : 0) || calls > 5)
    throw Error('Invalid maxCalls for ' + route);
  if (!Number.isInteger(seconds) || seconds < 1 || seconds > 1200)
    throw Error('Invalid maxSeconds');
  return { maxCalls: Math.min(possible, calls), maxSeconds: seconds };
}

export function prepare(m, route = 'solo') {
  testList(m);
  const agent = planner(m);
  const allowed = [
    'goal',
    'read',
    'write',
    'tests',
    'testInputs',
    'effort',
    'reviewBudget',
    'repairBudget',
    'reviewQuestion',
    'maxAddedLines',
    'budgetReason',
    'maxCalls',
    'maxSeconds',
    'parent',
    'risk',
    'nonGoals',
  ];
  for (const key of Object.keys(m))
    if (!allowed.includes(key)) throw Error('Unknown mission option ' + key);
  if (m.parent !== undefined && !/^[a-f0-9-]{36}$/.test(m.parent)) throw Error('Invalid parent ID');
  for (const key of ['nonGoals', 'risk'])
    if (m[key] !== undefined && (typeof m[key] !== 'string' || m[key].length > 600))
      throw Error('Invalid mission ' + key);
  if (route === 'solo' && m.reviewBudget && !m.reviewQuestion)
    throw Error('Solo requires reviewBudget 0 or an explicit reviewQuestion');
  if (agent.read.includes('orchestration/decision.json')) throw Error('Reserved decision path');
  const budget = limits(m, route);
  if (route === 'lead') {
    agent.task += [
      m.nonGoals && 'Exclusions: ' + m.nonGoals,
      m.risk && 'Risk: ' + m.risk,
      'After planning, ' +
        (budget.maxCalls - 1) +
        ' calls remain across workers, correction and any specialist.',
      m.reviewQuestion && 'One of those calls is reserved for a required specialist.',
    ]
      .filter(Boolean)
      .map((line) => '\n' + line)
      .join('');
  }
  const base = new Map(agent.read.map((f) => [f, read('.', f)]));
  for (const f of m.read) if (!base.get(f)) throw Error('Missing input ' + f);
  agent.read = agent.read.filter((f) => base.get(f) !== null);
  const fixtures = dependencies(m);
  imports(m.tests, new Map([...base, ...fixtures]));
  const identity = {
    revision: revision(),
    inputs: pins(base),
    fixtures: pins(fixtures),
    missionHash: signature(m),
    harness: 1,
    node: process.versions.node,
    route,
    budget,
  };
  const plan =
    route === 'solo'
      ? check(m, {
          agents: [{ name: 'dev', task: m.goal, read: m.read, write: m.write }],
          review: m.reviewQuestion ?? null,
        })
      : null;
  return { agent, base, fixtures, identity, plan };
}

export function unchanged(expected, actual) {
  if (signature(expected) !== signature(actual))
    throw Error('Stale mission, revision, input or fixture. Preflight a fresh mission.');
}

export function requireQuota(sample, provider = 'gemini') {
  for (const window of [300, 10080]) {
    const remaining = sample[provider]?.[window]?.remaining;
    if (!Number.isFinite(remaining) || (provider === 'codex' ? remaining < 5 : remaining <= 0))
      throw Error(
        (provider === 'codex'
          ? 'Insufficient review reserve'
          : 'Missing or depleted Gemini quota') +
          ' (' +
          (sample.errors?.[provider] ?? window) +
          ')',
      );
  }
}
