import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { snapshot, changes } from '../orchestration/usage.mjs';
import { metrics, history } from '../orchestration/metrics.mjs';

const cli = fileURLToPath(new URL('../orchestration/run.mjs', import.meta.url));
const fake = new URL('./fixtures/helium-provider.mjs', import.meta.url).href;
const source = fileURLToPath(new URL('../orchestration/brief-example.json', import.meta.url));
const mission = {
  goal: 'Make n equal 42',
  read: ['tests/unit.test.js'],
  write: ['extension/unit.js'],
  tests: ['tests/unit.test.js'],
  testInputs: ['tests/fixture.js'],
  reviewBudget: 0,
};
function fixture(t, overrides = {}) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'supervision-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const file = (name) => path.join(cwd, name);
  const read = (name) => fs.readFileSync(file(name), 'utf8');
  const json = (name) => JSON.parse(read(name));
  const put = (name, value) => {
    fs.mkdirSync(path.dirname(file(name)), { recursive: true });
    fs.writeFileSync(file(name), typeof value === 'string' ? value : JSON.stringify(value));
  };
  put('mission.json', { ...mission, ...overrides });
  put(
    'tests/unit.test.js',
    "import test from 'node:test';import {n} from '../extension/unit.js';import {target} from './fixture.js';test('answer',()=>{if(n!==target)throw Error('wrong')});",
  );
  put('tests/fixture.js', 'export const target=42;');
  put('extension/unit.js', 'export const n=0;\n');
  put('trace', '');
  const run = (args, mode = '', status = 0) => {
    const result = spawnSync(process.execPath, ['--import', fake, cli, ...args], {
      cwd,
      encoding: 'utf8',
      timeout: 30000,
      env: { ...process.env, FIXTURE_MODE: mode },
    });
    assert.equal(
      result.status,
      status,
      args[0] + ' ' + (result.error ?? result.stderr) + ' ' + result.stdout,
    );
    return result.stdout + result.stderr;
  };
  function ids() {
    const id = fs.readdirSync(file('.helium/missions'))[0];
    const dir = '.cache/helium/' + id;
    const batch = json(dir + '/lead.json').batch;
    return { id, dir, batch, checkpoint: '.helium/missions/' + id + '/checkpoint.json' };
  }
  return { run, read, json, put, ids, file };
}

test('disabled provider never starts and is distinct from missing and zero', async () => {
  const readers = {
    codex() {
      assert.fail('disabled');
    },
    gemini: () => ({ 300: { remaining: 80, reset: 1 }, 10080: { remaining: 50, reset: 2 } }),
  };
  const sample = await snapshot(readers, 'gemini');
  assert.deepEqual(sample.disabled, ['codex']);
  assert.equal(sample.errors, undefined);
  assert.equal(changes(sample, sample).codex[300], 'disabled');
  assert.equal(changes(sample, sample).gemini[10080], 0);
});

test('one-worker workflow verifies, pins, records, applies once and reruns applied tests', (t) => {
  const { run, read, json, put, ids, file } = fixture(t);
  const git = (...args) => {
    const result = spawnSync('git', args, { cwd: file('.'), encoding: 'utf8', windowsHide: true });
    assert.equal(result.status, 0, result.stderr);
  };
  git('init', '-q', '--initial-branch=fixture');
  put('.gitattributes', 'extension/* text=auto eol=lf\n');
  run(['preflight', 'mission.json']);
  assert.equal(read('trace'), '');
  run(['solo', 'mission.json']);
  const { id, dir, batch, checkpoint } = ids();
  assert.equal(read('trace'), 'GWG');
  assert.equal(json(checkpoint).calls, 1);
  assert.equal(json(dir + '/summary.json').verification.passed, true);
  assert.equal(json(dir + '/summary.json').totalQuotaPoints.codex[300], 'disabled');
  assert.equal(read('extension/unit.js'), 'export const n=0;\n');
  assert.equal(JSON.parse(run(['status', id])).state, 'review');
  const digest = run(['review', batch]).trim().split(' ').pop();
  assert.match(digest, /^[a-f0-9]{64}$/);
  git('symbolic-ref', 'HEAD', 'refs/heads/unrelated');
  assert.match(run(['apply', batch, digest], '', 1), /Stale/);
  git('symbolic-ref', 'HEAD', 'refs/heads/fixture');
  put('tests/fixture.js', 'export const target=0;');
  assert.match(run(['apply', batch, digest], '', 1), /Stale/);
  put('tests/fixture.js', 'export const target=42;');
  run(['apply', batch, digest]);
  assert.equal(read('extension/unit.js'), 'export const n=42;\n');
  assert.equal(json(checkpoint).state, 'applied');
  run(['apply', batch, digest], '', 1);
  run(['integrate', batch, '12']);
  assert.equal(json(checkpoint).integration.passed, true);
  assert.equal(json(dir + '/summary.json').status, 'integrated');
  assert.equal(json('.cache/helium/' + batch + '/report.json').status, 'integrated');
  const report = JSON.parse(run(['metrics']));
  assert.equal(report.solo.acceptedPerHumanHour, 5);
  assert.equal(report.solo.quota.codex[300].pointsPerIntegrated, null);
  run(['measure', id, '30', '--rework']);
  const followup = JSON.parse(run(['metrics'])).solo;
  assert.equal(followup.acceptedPerHumanHour, 2);
  assert.equal(followup.reworkWithinWeek, 1);
  assert.equal(read('trace'), 'GWG');
});

test('preflight catches missing imports, files, bad budgets and review mismatch before metering', (t) => {
  const { run, put, read } = fixture(t);
  for (const bad of [
    { read: ['tests/missing.js'], tests: ['tests/missing.js'] },
    { testInputs: [] },
    { reviewBudget: 1 },
    { reviewQuestion: 'Check' },
    { maxCalls: 0 },
    { maxSeconds: -1 },
    { reviewBudegt: 0 },
  ]) {
    put('mission.json', { ...mission, ...bad });
    run(['solo', 'mission.json'], '', 1);
  }
  assert.equal(read('trace'), '');
});

for (const mode of ['missing', 'depleted'])
  test('Gemini ' + mode + ' blocks dispatch even with no Codex', (t) => {
    const { run, read, ids, json } = fixture(t);
    assert.match(run(['solo', 'mission.json'], mode, 1), /depleted Gemini quota/);
    assert.equal(read('trace'), 'G');
    assert.equal(json(ids().checkpoint).calls, 0);
  });

test('metering both providers remains optional and a budget cap prevents paid repair', (t) => {
  const { run, read, ids, json } = fixture(t, { maxCalls: 1 });
  assert.match(run(['solo', 'mission.json', '--both'], 'wrong', 1), /budget exhausted/);
  assert.equal(read('trace').replace(/[CG]/g, ''), 'W');
  assert.match(read('trace'), /C/);
  assert.equal(json(ids().checkpoint).state, 'blocked');
});

test('staged lead rejects changed fixtures, altered plans and duplicate execution', (t) => {
  const { run, ids, read, put, json } = fixture(t);
  run(['plan', 'mission.json']);
  const { id, dir } = ids();
  const lead = json(dir + '/lead.json');
  put(dir + '/decision.json', { ...lead.plan, review: 'Changed' });
  run(['execute', id], '', 1);
  put(dir + '/decision.json', lead.plan);
  put(dir + '/lead.json', { ...lead, plan: { ...lead.plan, review: 'Hidden' } });
  run(['execute', id], '', 1);
  put(dir + '/lead.json', lead);
  put('tests/fixture.js', 'export const target=3;');
  run(['execute', id], '', 1);
  put('tests/fixture.js', 'export const target=42;');
  run(['execute', id]);
  run(['execute', id], '', 1);
  assert.equal(read('trace'), 'GLGGWG');
});

test('a reserve block resumes once, updates both summaries and never repeats implementation', (t) => {
  const { run, ids, read, json } = fixture(t, {
    reviewBudget: 1,
    reviewQuestion: 'Check boundaries',
  });
  run(['solo', 'mission.json'], 'reserve', 1);
  const { id, batch, dir, checkpoint } = ids();
  assert.equal(json(checkpoint).state, 'awaiting-review');
  run(['review', batch], '', 1);
  run(['resume-review', id]);
  assert.equal(json(checkpoint).state, 'review');
  assert.equal(json(dir + '/summary.json').status, 'review');
  assert.equal(json(dir + '/summary.json').error, undefined);
  assert.equal(json(dir + '/summary.json').review, 'Inspect the boundary.');
  run(['resume-review', id], '', 1);
  assert.equal(read('trace'), 'GWGCCSC');
});

test('post-launch review failure stays blocked and cannot be charged again', (t) => {
  const { run, ids, read, json } = fixture(t, {
    reviewBudget: 1,
    reviewQuestion: 'Check boundaries',
  });
  run(['solo', 'mission.json'], 'specialist-failure', 1);
  const { id, batch, checkpoint } = ids();
  assert.equal(json(checkpoint).state, 'blocked');
  run(['resume-review', id], '', 1);
  run(['review', batch], '', 1);
  assert.equal(read('trace'), 'GWGCSC');
});

test('recover reconciles an interrupted apply without a second mutation or dispatch', (t) => {
  const { run, ids, json, read, file } = fixture(t);
  run(['solo', 'mission.json']);
  const { id, batch, checkpoint } = ids();
  const digest = run(['review', batch]).trim().split(' ').pop();
  run(['apply', batch, digest], 'interrupt', 88);
  assert.equal(json(checkpoint).state, 'applying');
  run(['unlock', json('.helium/writer.json').nonce]);
  fs.unlinkSync(file(checkpoint));
  run(['recover', id]);
  assert.equal(json(checkpoint).state, 'applied');
  assert.equal(read('trace'), 'GWG');
});

test('manual briefs reveal no local IDs and refuse extra fields, dangerous replies, supersession and replay', (t) => {
  const { run, read, put } = fixture(t);
  const first = JSON.parse(run(['brief', source]));
  const packet = JSON.parse(run(['brief', source]));
  assert.ok(!JSON.stringify(packet).includes('upgrade-fixture'));
  const { id, revision } = packet;
  const answer = { id, revision, choice: 'A', rationale: 'Avoid regressions.', question: '' };
  for (const bad of [
    { command: 'run' },
    { choice: 'Z' },
    { revision: 'stale' },
    { rationale: 'https://example.com' },
    { rationale: 'run powershell' },
    { rationale: 'x'.repeat(9000) },
  ]) {
    put('reply.json', { ...answer, ...bad });
    run(['advice', id, 'reply.json'], '', 1);
  }
  put('reply.json', { ...answer, id: first.id, revision: first.revision });
  run(['advice', first.id, 'reply.json'], '', 1);
  put('reply.json', answer);
  assert.match(run(['advice', id, 'reply.json']), /upgrade-fixture/);
  run(['advice', id, 'reply.json'], '', 1);
  assert.equal(read('trace'), '');
});

test('the High adviser consumes only a public packet and gets one attempt', (t) => {
  const { run, read } = fixture(t);
  const { id } = JSON.parse(run(['brief', source]));
  assert.match(run(['consult', id]), /upgrade-fixture/);
  run(['consult', id], '', 1);
  assert.equal(read('trace'), 'GAG');
});

test('metrics exclude incomplete samples and do not stack nested costs', () => {
  const base = {
    identity: { route: 'lead' },
    state: 'integrated',
    humanMinutes: 20,
    points: { gemini: { 300: 2, 10080: 1 } },
    specialistPoints: { gemini: { 300: 8 } },
  };
  const data = metrics([
    base,
    { ...base, state: 'blocked', points: { gemini: { 300: 'window changed', 10080: 0.5 } } },
  ]);
  assert.equal(data.lead.quota.gemini[300].pointsPerIntegrated, null);
  assert.equal(data.lead.quota.gemini[10080].pointsPerIntegrated, 1.5);
  assert.equal(data.lead.quota.gemini[300].reset, 1);
});

test('historical comparisons exclude overlaps, resets and solo missions', (t) => {
  const { file, put } = fixture(t);
  const at = (n, reset = 1) => ({
    at: new Date(n * 1000).toISOString(),
    codex: { 300: { reset }, 10080: { reset: 1 } },
  });
  const batch = 'b'.repeat(36),
    lead = 'a'.repeat(36);
  const outer = { before: at(1), after: at(5, 2), points: { codex: { 300: 12, 10080: 3 } } };
  const inner = { batch, before: at(2), finished: at(4), total: { codex: { 300: 3, 10080: 1 } } };
  put('reports/one.final.json', outer);
  put('reports/' + batch + '/report.json', { id: batch, model: 'gemini-helium-high' });
  put('reports/' + lead + '/lead.json', inner);
  const h = () => history(file('reports'));
  assert.equal(h().pairs, 1);
  assert.equal(h().codexAccountPoints[300].comparable, 0);
  assert.equal(h().codexAccountPoints[10080].outside, 2);
  put('reports/' + lead + '/lead.json', { ...inner, identity: { route: 'solo' } });
  assert.equal(h().pairs, 0);
  put('reports/' + lead + '/lead.json', inner);
  put('reports/two.final.json', outer);
  assert.equal(h().pairs, 0);
});

test('rejection is final and recovery will not silently drop an event', (t) => {
  const { run, ids, read, file, json } = fixture(t);
  run(['solo', 'mission.json']);
  const { id, batch, checkpoint } = ids();
  run(['reject', batch, '3']);
  assert.equal(json(checkpoint).state, 'rejected');
  run(['review', batch], '', 1);
  const events = path.dirname(file(checkpoint)) + '/events';
  fs.unlinkSync(path.join(events, fs.readdirSync(events).sort().at(-1)));
  assert.match(run(['recover', id], '', 1), /conflicts/);
  assert.equal(json(checkpoint).state, 'rejected');
  assert.equal(read('trace'), 'GWG');
});

test('the default session meter and legacy raw plan do not probe Codex', (t) => {
  const { run, read, put, json } = fixture(t);
  const session = run(['begin']).trim();
  run(['end', session]);
  assert.equal(json('.cache/helium/' + session + '.final.json').points.codex[300], 'disabled');
  put('raw.json', { agents: [{ name: 'dev', task: 'Update', write: ['extension/unit.js'] }] });
  assert.match(run(['run', 'raw.json']), /No verification/);
  assert.equal(read('trace'), 'GGGWG');
});
