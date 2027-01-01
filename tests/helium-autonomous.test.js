import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import {
  parseAutonomousArgs,
  validateManifest,
  processAdvisoryEnvelope,
  validateReviewVerdict,
  runAutonomous,
  autonomousStatus,
  HIGH_MODEL,
} from '../orchestration/autonomous.mjs';
import { hash } from '../orchestration/scope.mjs';

const GOOD_QUOTA = {
  300: { remaining: 80, reset: 9999999999 },
  10080: { remaining: 75, reset: 9999999999 },
};
const FIXED_NOW = Date.parse('2026-12-31T18:00:00.000Z');
const FUTURE_MS = FIXED_NOW + 60 * 60 * 1000;

test('an explicit zero-repair mission cannot spend on a correction', async () => {
  await withTempDir(async (dir) => {
    const calls = [];
    const manifest = makeTwoMissionManifest();
    manifest.tasks[0].mission.repairBudget = 0;
    const deps = baseDeps(dir, {
      worker: makeStandardWorker(calls),
      verify: () => ({ passed: false, passCount: 0, output: 'expected failure' }),
    });
    await assert.rejects(runAutonomous({ manifest, start: true, deps }), { code: 'REPAIR_BUDGET' });
    assert.equal(calls.length, 1);
    assert.equal(autonomousStatus(undefined, deps)[0].usedCalls, 1);
  });
});

test('a global STOP arriving during metering prevents reservation and dispatch', async () => {
  await withTempDir(async (dir) => {
    const calls = [];
    const deps = baseDeps(dir, {
      worker: makeStandardWorker(calls),
      meter: async () => {
        fs.writeFileSync('.helium/STOP', 'pause');
        return { gemini: GOOD_QUOTA };
      },
    });
    await assert.rejects(runAutonomous({ manifest: makeTwoMissionManifest(), start: true, deps }), {
      code: 'STOP_SENTINEL',
    });
    assert.equal(autonomousStatus(undefined, deps)[0].usedCalls, 0);
    assert.equal(calls.length, 0);
  });
});

test('resume checks the saved bytes and event history before spending', async () => {
  await withTempDir(async (dir) => {
    const calls = [],
      manifest = makeTwoMissionManifest();
    const deps = baseDeps(dir, {
      worker: makeStandardWorker(calls, {
        onBuild() {
          fs.writeFileSync('.helium/STOP', 'stop');
        },
      }),
    });
    await assert.rejects(runAutonomous({ manifest, start: true, deps }), { code: 'STOP_SENTINEL' });
    fs.unlinkSync('.helium/STOP');
    const [{ runId }] = autonomousStatus(undefined, deps);
    const editsPath = path.join(deps.cacheDir, runId, 'tasks', 'task-alpha', 'edits.json');
    const edits = JSON.parse(fs.readFileSync(editsPath));
    edits.files[0][1] = Buffer.from('different').toString('base64');
    fs.writeFileSync(editsPath, JSON.stringify(edits));
    const resume = () => runAutonomous({ manifest, start: true, deps, runId });
    await assert.rejects(resume, { code: 'CANDIDATE_TAMPERED' });
    const firstEvent = path.join(deps.rootDir, runId, 'events', '00001.json');
    const event = JSON.parse(fs.readFileSync(firstEvent));
    event.data.maxCalls = 999;
    fs.writeFileSync(firstEvent, JSON.stringify(event));
    await assert.rejects(resume, { code: 'JOURNAL_MISMATCH' });
    assert.equal(calls.length, 1);
  });
});

test('uncertain result during patch creation never causes a second paid build', async () => {
  await withTempDir(async (dir) => {
    const calls = [],
      manifest = makeTwoMissionManifest();
    const deps = baseDeps(dir, {
      worker: makeStandardWorker(calls),
      patchFor() {
        throw Error('interrupted before artifact was written');
      },
    });
    await assert.rejects(runAutonomous({ manifest, start: true, deps }), /interrupted/);
    const [{ runId }] = autonomousStatus(undefined, deps);
    await assert.rejects(runAutonomous({ manifest, start: true, deps, runId }), {
      code: 'UNCERTAIN_DISPATCH_HELD',
    });
    assert.equal(calls.length, 1);
  });
});

test('expired advice after metering fails before a worker starts', async () => {
  await withTempDir(async (dir) => {
    const calls = [];
    const manifest = makeTwoMissionManifest({
      advisory: {
        bindings: [
          { decisionId: DECISION_A, taskId: 'task-alpha', revision: 1, revisionUuid: REV_UUID_A },
        ],
      },
    });
    let clock = FIXED_NOW;
    const deps = baseDeps(dir, {
      now: () => clock,
      advisoryAdapter: () => [makeAdviceEnvelope(DECISION_A, 'task-alpha', REV_UUID_A)],
      worker: makeStandardWorker(calls),
      meter: async () => {
        clock = FUTURE_MS;
        return { gemini: GOOD_QUOTA };
      },
    });
    await assert.rejects(runAutonomous({ manifest, start: true, deps }), { code: 'EXPIRED' });
    assert.equal(calls.length, 0);
  });
});

const DECISION_A = '11111111-1111-4111-8111-111111111111';
const REV_UUID_A = '22222222-2222-4222-8222-222222222222';
const DECISION_B = '33333333-3333-4333-8333-333333333333';
const REV_UUID_B = '44444444-4444-4444-8444-444444444444';
const ENVELOPE_ID = '55555555-5555-4555-8555-555555555555';

function makeTwoMissionManifest(overrides = {}) {
  return {
    version: 1,
    maxCalls: 12,
    maxSeconds: 1200,
    requireAdvice: false,
    tasks: [
      {
        id: 'task-alpha',
        dependencies: [],
        mission: {
          goal: 'Create extension/alpha.js and tests/alpha.test.js.',
          read: [],
          write: ['extension/alpha.js', 'tests/alpha.test.js'],
          tests: ['tests/alpha.test.js'],
          reviewBudget: 0,
          maxAddedLines: 40,
        },
      },
      {
        id: 'task-beta',
        dependencies: ['task-alpha'],
        mission: {
          goal: 'Create extension/beta.js and tests/beta.test.js.',
          read: [],
          write: ['extension/beta.js', 'tests/beta.test.js'],
          tests: ['tests/beta.test.js'],
          reviewBudget: 0,
          maxAddedLines: 40,
        },
      },
    ],
    ...overrides,
  };
}

function fakePatchFor(base, edits) {
  const chunks = [];
  for (const [file, data] of edits) {
    const oldLines = base.get(file) ? base.get(file).toString('utf8').split('\n') : [];
    const newLines = data.toString('utf8').split('\n');
    chunks.push(`diff --git a/a/${file} b/b/${file}`);
    chunks.push(`@@ -${oldLines.length ? 1 : 0},${oldLines.length} +1,${newLines.length} @@`);
    for (const line of oldLines) chunks.push(`-${line}`);
    for (const line of newLines) chunks.push(`+${line}`);
  }
  return Buffer.from(chunks.join('\n') + '\n', 'utf8');
}

function extractDigest(prompt) {
  const match = /patchDigest MUST equal "([a-f0-9]{64})"/.exec(prompt);
  assert.ok(match, 'reviewer prompt must include patchDigest');
  return match[1];
}

function makeApproveVerdict(digest, summary = 'Patch matches requirements and tests.') {
  return Buffer.from(
    JSON.stringify({ verdict: 'approve', patchDigest: digest, summary, issues: [] }),
    'utf8',
  );
}

function makeReviseVerdict(digest, issues, summary = 'Needs targeted revision.') {
  return Buffer.from(
    JSON.stringify({ verdict: 'revise', patchDigest: digest, summary, issues }),
    'utf8',
  );
}

async function withTempDir(fn) {
  const orig = process.cwd();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'helium-auto-test-'));
  try {
    process.chdir(dir);
    return await fn(dir);
  } finally {
    process.chdir(orig);
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function baseDeps(dir, overrides = {}) {
  let clock = FIXED_NOW;
  return {
    rootDir: path.join(dir, '.helium', 'autonomous'),
    cacheDir: path.join(dir, '.cache', 'helium', 'autonomous'),
    now: () => {
      clock += 10;
      return clock;
    },
    meter: async () => ({ at: new Date(clock).toISOString(), gemini: GOOD_QUOTA, codex: null }),
    patchFor: fakePatchFor,
    verify: (_mission, _base, edits) => ({
      passed: edits.size > 0,
      passCount: 1,
      output: edits.size > 0 ? '# pass 1\n# fail 0\n' : 'no edits',
    }),
    ...overrides,
  };
}

function makeStandardWorker(calls, options = {}) {
  return async (agent, workerBase, _log, selected) => {
    assert.equal(selected, HIGH_MODEL);
    calls.push({ name: agent.name, write: [...agent.write], task: agent.task });
    if (agent.name === 'reviewer') {
      const digest = extractDigest(agent.task);
      assert.deepEqual(agent.read, ['orchestration/candidate.md']);
      assert.equal(hash(workerBase.get(agent.read[0])), digest);
      assert.ok(!agent.task.includes('diff --git '));
      const custom = options.onReview?.(agent, digest, calls.length);
      return new Map([[agent.write[0], custom ?? makeApproveVerdict(digest)]]);
    }
    const custom = options.onBuild?.(agent, workerBase, calls.length);
    if (custom) return custom;
    const out = new Map();
    for (const f of agent.write) {
      out.set(f, Buffer.from(`// generated ${f}\nexport const ok = true;\n`, 'utf8'));
    }
    return out;
  };
}

function makeAdviceEnvelope(decisionId, taskId, revisionUuid, choice = 'proceed', extra = {}) {
  return {
    authenticated: true,
    source: 'neon-relay',
    authMethod: 'host-verified',
    envelopeId: ENVELOPE_ID,
    decision: {
      decisionId,
      taskId,
      revisionUuid,
      expiresAt: FUTURE_MS,
      choice,
    },
    ...extra,
  };
}

function makeDeploymentInput(overrides = {}) {
  return {
    deploymentId: 'dep-001',
    targetUrl: 'https://relay.example.com/hook',
    pinnedOrigins: ['https://relay.example.com'],
    expiresAt: '2027-01-01T18:00:00.000Z',
    now: '2026-12-31T18:00:00.000Z',
    requestedBy: 'agent-runner',
    revocation: {
      checked: true,
      revoked: false,
      revokedIds: [],
      checkedAt: '2026-12-31T17:59:00.000Z',
    },
    approval: {
      approved: true,
      approverType: 'human',
      approverId: 'human-owner',
      subjectId: 'dep-001',
      approvedAt: '2026-12-31T17:55:00.000Z',
      expiresAt: '2027-01-01T18:00:00.000Z',
    },
    ...overrides,
  };
}

test('example has a shared six-call limit and two ordered synthetic tasks', async () => {
  const file = new URL('../orchestration/autonomous-example.json', import.meta.url);
  const data = JSON.parse(fs.readFileSync(file));
  assert.equal(data.maxCalls, 6);
  assert.equal(data.maxSeconds, 1080);
  assert.deepEqual(
    data.tasks.map((t) => t.dependencies),
    [[], ['sample-a']],
  );
  await withTempDir(async (dir) => {
    const calls = [];
    const deps = baseDeps(dir, { worker: makeStandardWorker(calls) });
    const summary = await runAutonomous({ manifest: data, start: true, deps });
    assert.equal(summary.status, 'completed');
    const stateFile = path.join(deps.rootDir, summary.runId, 'state.json');
    const original = fs.readFileSync(stateFile, 'utf8');
    await runAutonomous({ manifest: data, start: true, runId: summary.runId, deps });
    assert.equal(calls.length, 4);
    assert.equal(fs.readFileSync(stateFile, 'utf8'), original);
  });
});

test('the real ESM verifier drives one repair and records each worker separately even with a missing meter sample', async () => {
  await withTempDir(async (dir) => {
    const file = new URL('../orchestration/autonomous-example.json', import.meta.url);
    const manifest = JSON.parse(fs.readFileSync(file));
    const calls = [];
    let meterReads = 0;
    const worker = makeStandardWorker(calls, {
      onBuild(agent) {
        assert.match(agent.task, /ES module imports/);
        const id = agent.write[0];
        const first = id.includes('sample-a');
        if (!first && calls.length === 3)
          return new Map([[id, Buffer.from("const test = require('node:test');\n")]]);
        if (!first) assert.match(agent.task, /Node rejected CommonJS require/);
        const source =
          "import test from 'node:test';\nimport assert from 'node:assert/strict';\n" +
          (first
            ? "test('addition', () => assert.equal(2 + 2, 4));\n"
            : "test('multiplication', () => assert.equal(6 * 7, 42));\n");
        return new Map([[id, Buffer.from(source)]]);
      },
    });
    const deps = baseDeps(dir, {
      verify: undefined,
      patchFor: undefined,
      async meter(mode) {
        assert.equal(mode, 'gemini');
        if (++meterReads === 2) throw Error('post-call sample unavailable');
        return { gemini: GOOD_QUOTA };
      },
      async worker(agent, base, log, model) {
        log.tokens = { total_tokens: 100 + calls.length, other: 'private payload' };
        log.raw = 'private payload';
        return worker(agent, base, log, model);
      },
    });
    const result = await runAutonomous({ manifest, start: true, deps });
    assert.equal(result.status, 'completed');
    assert.equal(result.ledger.usedCalls, 5);
    assert.equal(meterReads, 10);
    assert.deepEqual(
      result.measurements.map((m) => m.phase),
      ['build', 'review', 'build', 'repair', 'review'],
    );
    assert.deepEqual(
      result.measurements.map((m) => m.totalTokens),
      [100, 101, 102, 103, 104],
    );
    assert.equal(result.measurements[0].geminiPoints[300], 'unavailable');
    assert.equal(result.measurements[1].geminiPoints[300], 0);
    assert.equal(
      result.modelMs,
      result.measurements.reduce((sum, m) => sum + m.workerMs, 0),
    );
    assert.deepEqual(autonomousStatus(result.runId, deps).measurements, result.measurements);
    assert.doesNotMatch(JSON.stringify(result), /private payload/);
  });
});

test('a local configuration failure cannot cause blind repairs or forward test output', async () => {
  await withTempDir(async (dir) => {
    const calls = [];
    const deps = baseDeps(dir, {
      worker: makeStandardWorker(calls),
      verify: () => ({ passed: false, output: 'private fixture details\nERR_MODULE_NOT_FOUND' }),
    });
    await assert.rejects(runAutonomous({ manifest: makeTwoMissionManifest(), start: true, deps }), {
      code: 'VERIFY_BLOCKED',
    });
    assert.equal(calls.length, 1);
    const [{ runId }] = autonomousStatus(undefined, deps);
    assert.doesNotMatch(JSON.stringify(autonomousStatus(runId, deps)), /private fixture details/);
  });
});

test('ambiguous deployment sources and conflicting advice bindings fail before dispatch', async () => {
  await withTempDir(async (dir) => {
    const manifest = makeTwoMissionManifest({ deployment: makeDeploymentInput() });
    const deps = baseDeps(dir, { deployment: makeDeploymentInput() });
    await assert.rejects(runAutonomous({ manifest, start: true, deps }), {
      code: 'AMBIGUOUS_DEPLOYMENT',
    });
    manifest.advisory = {
      bindings: [
        { taskId: 'task-alpha', decisionId: DECISION_A, revision: 1, revisionUuid: REV_UUID_A },
        { taskId: 'task-alpha', decisionId: DECISION_B, revision: 2, revisionUuid: REV_UUID_B },
      ],
    };
    assert.throws(() => validateManifest(manifest), /one advisory binding/);
    assert.deepEqual(autonomousStatus(undefined, deps), []);
  });
});

test('parseAutonomousArgs enforces dry-run default and strict flags', () => {
  assert.deepEqual(parseAutonomousArgs(['manifest.json']), {
    manifestPath: 'manifest.json',
    start: false,
    runId: undefined,
    advicePath: undefined,
    deploymentPath: undefined,
  });
  const parsed = parseAutonomousArgs([
    'manifest.json',
    '--start',
    '--run',
    DECISION_A,
    '--advice',
    'advice.json',
    '--deployment',
    'deploy.json',
  ]);
  assert.equal(parsed.start, true);
  assert.equal(parsed.runId, DECISION_A);
  assert.equal(parsed.advicePath, 'advice.json');
  assert.equal(parsed.deploymentPath, 'deploy.json');
  assert.throws(() => parseAutonomousArgs([]));
  assert.throws(() => parseAutonomousArgs(['manifest.json', '--unknown']));
  assert.throws(() => parseAutonomousArgs(['manifest.json', '--start', '--start']));
  assert.throws(() => parseAutonomousArgs(['manifest.json', '--run', 'not-a-uuid']));
});

test('manifest validation rejects duplicates, cycles, overlaps, cross-reads, Codex, and non-High', async () => {
  await withTempDir(async () => {
    const valid = makeTwoMissionManifest();
    const plan = validateManifest(valid);
    assert.deepEqual(plan.numericMap, [
      [1, 'task-alpha'],
      [2, 'task-beta'],
    ]);

    // Duplicate task ID
    const dup = makeTwoMissionManifest();
    dup.tasks[1].id = 'task-alpha';
    assert.throws(() => validateManifest(dup), /Duplicate task id/);

    // Dependency cycle
    const cycle = makeTwoMissionManifest();
    cycle.tasks[0].dependencies = ['task-beta'];
    assert.throws(() => validateManifest(cycle), /cycle/i);

    // Unknown dependency
    const unknownDep = makeTwoMissionManifest();
    unknownDep.tasks[0].dependencies = ['ghost'];
    assert.throws(() => validateManifest(unknownDep), /Unknown dependency/);

    // Overlapping write outputs across tasks
    const overlap = makeTwoMissionManifest();
    overlap.tasks[1].mission.write = ['extension/alpha.js', 'tests/beta.test.js'];
    assert.throws(() => validateManifest(overlap), /Overlapping write output/);

    // Reading another task's unapproved output
    fs.mkdirSync('extension', { recursive: true });
    fs.writeFileSync('extension/alpha.js', 'export const x = 1;\n');
    const crossRead = makeTwoMissionManifest();
    crossRead.tasks[1].mission.read = ['extension/alpha.js'];
    assert.throws(() => validateManifest(crossRead), /cannot read unapproved output/);

    // Codex specialist review forbidden
    const codex = makeTwoMissionManifest();
    codex.tasks[0].mission.reviewBudget = 1;
    assert.throws(() => validateManifest(codex), /disables Codex specialist review/);

    // Non-High effort forbidden
    const xhigh = makeTwoMissionManifest();
    xhigh.tasks[0].mission.effort = 'xhigh';
    assert.throws(() => validateManifest(xhigh), /High effort only/);

    // Insufficient time per call
    const tinyTime = makeTwoMissionManifest({ maxCalls: 4, maxSeconds: 2 });
    assert.throws(() => validateManifest(tinyTime), /at least 1 second per allowed call/);

    // Missing advisory binding when requireAdvice is true
    const reqAdvice = makeTwoMissionManifest({ requireAdvice: true });
    assert.throws(() => validateManifest(reqAdvice), /Missing required advisory binding/);
  });
});

test('dry-run is offline default and performs zero worker or state mutations', async () => {
  await withTempDir(async (dir) => {
    let workerCalls = 0;
    const result = await runAutonomous({
      manifest: makeTwoMissionManifest(),
      deps: baseDeps(dir, {
        worker: async () => {
          workerCalls += 1;
          throw new Error('must not dispatch in dry-run');
        },
        meter: async () => {
          throw new Error('must not meter in dry-run');
        },
      }),
    });
    assert.equal(result.mode, 'dry-run');
    assert.equal(result.status, 'ok');
    assert.equal(workerCalls, 0);
    assert.equal(fs.existsSync(path.join(dir, '.helium', 'autonomous')), false);
    assert.deepEqual(
      result.tasks.map((t) => [t.numId, t.id]),
      [
        [1, 'task-alpha'],
        [2, 'task-beta'],
      ],
    );
  });
});

test('multi-mission run executes in order with separate High reviewer and two repair cycles preserving prior edits', async () => {
  await withTempDir(async (dir) => {
    const calls = [];
    let alphaBuilds = 0;
    let alphaReviews = 0;
    let preservedOnRepair1 = false;
    let preservedOnRepair2 = false;

    const worker = makeStandardWorker(calls, {
      onBuild: (agent, workerBase) => {
        if (agent.write.includes('extension/alpha.js')) {
          alphaBuilds += 1;
          if (alphaBuilds === 1) {
            return new Map([
              [
                'extension/alpha.js',
                Buffer.from('export const keep = 1;\nexport const val = 0;\n'),
              ],
              ['tests/alpha.test.js', Buffer.from('// alpha test\n')],
            ]);
          }
          if (alphaBuilds === 2) {
            preservedOnRepair1 =
              workerBase.get('extension/alpha.js')?.toString().includes('keep = 1') ?? false;
            return new Map([
              [
                'extension/alpha.js',
                Buffer.from('export const keep = 1;\nexport const val = 1;\n'),
              ],
            ]);
          }
          preservedOnRepair2 =
            workerBase.get('extension/alpha.js')?.toString().includes('val = 1') ?? false;
          return new Map([
            ['extension/alpha.js', Buffer.from('export const keep = 1;\nexport const val = 2;\n')],
          ]);
        }
        return null;
      },
      onReview: (agent, digest) => {
        if (agent.task.includes('Task ID: task-alpha')) {
          alphaReviews += 1;
          if (alphaReviews === 1) return makeReviseVerdict(digest, ['Bump val from 1 to 2']);
        }
        return makeApproveVerdict(digest);
      },
    });

    const summary = await runAutonomous({
      manifest: makeTwoMissionManifest(),
      start: true,
      deps: baseDeps(dir, {
        worker,
        verify: (_mission, _base, edits) => {
          const alpha = edits.get('extension/alpha.js');
          if (alpha && alpha.toString().includes('val = 0')) {
            return { passed: false, passCount: 0, output: 'not ok 1 - val must be positive' };
          }
          return { passed: true, passCount: 1, output: '# pass 1\n# fail 0\n' };
        },
      }),
    });

    assert.equal(summary.status, 'completed');
    assert.equal(preservedOnRepair1, true);
    assert.equal(preservedOnRepair2, true);
    // alpha: build + repair1 (test fail) + repair2 (review revise) + 2 reviews = 5; beta: build + review = 2
    assert.equal(summary.ledger.usedCalls, 7);
    assert.equal(summary.tasks[0].repairs, 2);
    assert.equal(summary.tasks[0].reviewVerdict, 'approve');
    assert.equal(summary.tasks[1].status, 'completed');
    assert.equal(summary.noCheckoutEdits, true);
    assert.equal(summary.noCommits, true);

    // Checkout untouched
    assert.equal(fs.existsSync('extension/alpha.js'), false);
    assert.equal(fs.existsSync('extension/beta.js'), false);

    // candidate.patch saved locally with matching digest and preserved prior edits
    const alphaPatch = fs.readFileSync(
      path.join(
        dir,
        '.cache',
        'helium',
        'autonomous',
        summary.runId,
        'tasks',
        'task-alpha',
        'candidate.patch',
      ),
    );
    assert.equal(hash(alphaPatch), summary.tasks[0].patchDigest);
    assert.match(alphaPatch.toString(), /keep = 1/);
    assert.match(alphaPatch.toString(), /val = 2/);
    assert.match(alphaPatch.toString(), /\/\/ alpha test/);

    // Verify order: beta never built before alpha approved
    const firstBetaIdx = calls.findIndex((c) => c.write.includes('extension/beta.js'));
    const lastAlphaReviewIdx = calls.findLastIndex(
      (c) => c.name === 'reviewer' && c.task.includes('Task ID: task-alpha'),
    );
    assert.ok(lastAlphaReviewIdx < firstBetaIdx);

    // Status command works offline and matches summary
    const status = autonomousStatus(summary.runId, {
      rootDir: path.join(dir, '.helium', 'autonomous'),
    });
    assert.equal(status.status, 'completed');
    assert.equal(status.ledger.usedCalls, 7);
  });
});

test('repair limit exceeded after two failed correction cycles blocks task', async () => {
  await withTempDir(async (dir) => {
    const calls = [];
    await assert.rejects(
      () =>
        runAutonomous({
          manifest: makeTwoMissionManifest(),
          start: true,
          deps: baseDeps(dir, {
            worker: makeStandardWorker(calls),
            verify: () => ({ passed: false, passCount: 0, output: 'not ok 1 - always failing' }),
          }),
        }),
      /Repair limit exceeded/,
    );
    // 1 initial build + 2 repairs = 3 calls, no reviewer call, no task-beta call
    assert.equal(calls.length, 3);
    assert.ok(calls.every((c) => c.name === 'dev' && c.write.includes('extension/alpha.js')));
  });
});

test('invalid reviewer verdict fails closed and is rejected', async () => {
  assert.throws(() => validateReviewVerdict(Buffer.from('not json'), 'a'.repeat(64)), /valid JSON/);
  assert.throws(
    () =>
      validateReviewVerdict(
        Buffer.from(
          JSON.stringify({
            verdict: 'approve',
            patchDigest: 'b'.repeat(64),
            summary: 'ok',
            issues: [],
          }),
        ),
        'a'.repeat(64),
      ),
    /patchDigest/,
  );
  assert.throws(
    () =>
      validateReviewVerdict(
        Buffer.from(
          JSON.stringify({
            verdict: 'approve',
            patchDigest: 'a'.repeat(64),
            summary: 'ok',
            issues: ['bad'],
          }),
        ),
        'a'.repeat(64),
      ),
    /approve verdict must not list open issues/,
  );
  assert.throws(
    () =>
      validateReviewVerdict(
        Buffer.from(
          JSON.stringify({
            verdict: 'revise',
            patchDigest: 'a'.repeat(64),
            summary: 'fix',
            issues: [],
          }),
        ),
        'a'.repeat(64),
      ),
    /at least one concrete issue/,
  );

  await withTempDir(async (dir) => {
    const calls = [];
    await assert.rejects(
      () =>
        runAutonomous({
          manifest: makeTwoMissionManifest(),
          start: true,
          deps: baseDeps(dir, {
            worker: makeStandardWorker(calls, {
              onReview: () =>
                Buffer.from(
                  JSON.stringify({
                    verdict: 'maybe',
                    patchDigest: 'bad',
                    summary: 'x',
                    issues: [],
                  }),
                ),
            }),
          }),
        }),
      /verdict must be/,
    );
    assert.equal(calls.length, 2);
  });
});

test('STOP sentinel stops cleanly and resume skips completed task preserving spent reservations', async () => {
  await withTempDir(async (dir) => {
    const calls = [];
    const rootDir = path.join(dir, '.helium', 'autonomous');
    let runId;

    const worker = makeStandardWorker(calls, {
      onReview: (_agent, digest) => {
        const ids = fs.readdirSync(rootDir).filter((d) => /^[a-f0-9-]{36}$/.test(d));
        runId = ids[0];
        fs.writeFileSync(path.join(rootDir, runId, 'STOP'), 'stop now\n');
        return makeApproveVerdict(digest);
      },
    });

    await assert.rejects(
      () =>
        runAutonomous({
          manifest: makeTwoMissionManifest(),
          start: true,
          deps: baseDeps(dir, { worker }),
        }),
      (err) => err.code === 'STOP_SENTINEL',
    );
    assert.ok(runId);
    assert.equal(calls.length, 2); // task-alpha build + review only
    const paused = autonomousStatus(runId, { rootDir });
    assert.equal(paused.status, 'stopped');
    assert.equal(paused.ledger.usedCalls, 2);
    assert.equal(paused.tasks[0].status, 'completed');
    assert.equal(paused.tasks[1].status, 'pending');

    // Remove STOP sentinel and resume
    fs.unlinkSync(path.join(rootDir, runId, 'STOP'));
    const resumedCalls = [];
    const completed = await runAutonomous({
      manifest: makeTwoMissionManifest(),
      start: true,
      runId,
      deps: baseDeps(dir, { worker: makeStandardWorker(resumedCalls) }),
    });
    assert.equal(completed.status, 'completed');
    assert.equal(resumedCalls.length, 2); // task-beta build + review only; task-alpha skipped
    assert.ok(resumedCalls.every((c) => !c.task.includes('task-alpha')));
    assert.equal(completed.ledger.usedCalls, 4); // preserved prior 2 + new 2
  });
});

test('uncertain dispatch is held on restart and never retried', async () => {
  await withTempDir(async (dir) => {
    const rootDir = path.join(dir, '.helium', 'autonomous');
    let attempts = 0;

    await assert.rejects(
      () =>
        runAutonomous({
          manifest: makeTwoMissionManifest(),
          start: true,
          deps: baseDeps(dir, {
            worker: async () => {
              attempts += 1;
              throw new Error('agy failed ETIMEDOUT');
            },
          }),
        }),
      /ETIMEDOUT/,
    );
    const runId = fs.readdirSync(rootDir).find((d) => /^[a-f0-9-]{36}$/.test(d));
    assert.equal(attempts, 1);

    await assert.rejects(
      () =>
        runAutonomous({
          manifest: makeTwoMissionManifest(),
          start: true,
          runId,
          deps: baseDeps(dir, {
            worker: async () => {
              attempts += 1;
              throw new Error('must never retry uncertain dispatch');
            },
          }),
        }),
      (err) => err.code === 'UNCERTAIN_DISPATCH_HELD',
    );
    assert.equal(attempts, 1);
    const status = autonomousStatus(runId, { rootDir });
    assert.equal(status.status, 'held');
    assert.equal(status.ledger.usedCalls, 1);
    assert.equal(status.tasks[0].status, 'uncertain');
  });
});

test('stale input, modified manifest, and changed revision fail closed on resume', async () => {
  await withTempDir(async (dir) => {
    fs.mkdirSync('extension', { recursive: true });
    fs.writeFileSync('extension/shared.js', 'export const v = 1;\n');
    const rootDir = path.join(dir, '.helium', 'autonomous');
    const manifest = makeTwoMissionManifest();
    manifest.tasks[0].mission.read = ['extension/shared.js'];
    let runId;

    await assert.rejects(
      () =>
        runAutonomous({
          manifest,
          start: true,
          deps: baseDeps(dir, {
            worker: makeStandardWorker([], {
              onReview: (_agent, digest) => {
                runId = fs.readdirSync(rootDir).find((d) => /^[a-f0-9-]{36}$/.test(d));
                fs.writeFileSync(path.join(rootDir, runId, 'STOP'), 'stop\n');
                return makeApproveVerdict(digest);
              },
            }),
          }),
        }),
      (err) => err.code === 'STOP_SENTINEL',
    );
    fs.unlinkSync(path.join(rootDir, runId, 'STOP'));

    // Modified manifest
    const modifiedManifest = makeTwoMissionManifest({ maxCalls: 14 });
    modifiedManifest.tasks[0].mission.read = ['extension/shared.js'];
    await assert.rejects(
      () =>
        runAutonomous({
          manifest: modifiedManifest,
          start: true,
          runId,
          deps: baseDeps(dir, { worker: makeStandardWorker([]) }),
        }),
      (err) => err.code === 'STALE_MANIFEST',
    );

    // Changed revision
    await assert.rejects(
      () =>
        runAutonomous({
          manifest,
          start: true,
          runId,
          deps: baseDeps(dir, {
            revision: () => ({ branch: 'main', head: 'different' }),
            worker: makeStandardWorker([]),
          }),
        }),
      /Stale mission, revision/,
    );

    // Changed input file
    fs.writeFileSync('extension/shared.js', 'export const v = 2;\n');
    await assert.rejects(
      () =>
        runAutonomous({
          manifest,
          start: true,
          runId,
          deps: baseDeps(dir, { worker: makeStandardWorker([]) }),
        }),
      /Stale mission, revision, input or fixture/,
    );
  });
});

test('cumulative call budget blocks dispatch including reviewer', async () => {
  await withTempDir(async (dir) => {
    const calls = [];
    await assert.rejects(
      () =>
        runAutonomous({
          manifest: makeTwoMissionManifest({ maxCalls: 3 }),
          start: true,
          deps: baseDeps(dir, { worker: makeStandardWorker(calls) }),
        }),
      (err) => err.code === 'BUDGET_EXHAUSTED',
    );
    assert.equal(calls.length, 3);
  });
});

test('missing or depleted Gemini quota fails closed without wasting a reservation', async () => {
  await withTempDir(async (dir) => {
    const quotaCalls = [];
    const rootDir = path.join(dir, '.helium', 'autonomous');
    await assert.rejects(
      () =>
        runAutonomous({
          manifest: makeTwoMissionManifest(),
          start: true,
          deps: baseDeps(dir, {
            meter: async () => ({
              at: new Date(FIXED_NOW).toISOString(),
              gemini: {
                300: { remaining: 0, reset: 9999999999 },
                10080: { remaining: 50, reset: 9999999999 },
              },
              codex: null,
            }),
            worker: makeStandardWorker(quotaCalls),
          }),
        }),
      /Missing or depleted Gemini quota/,
    );
    assert.equal(quotaCalls.length, 0);
    const runs = autonomousStatus(undefined, { rootDir });
    assert.equal(runs.length, 1);
    assert.equal(runs[0].status, 'blocked');
    assert.equal(runs[0].usedCalls, 0);
  });
});

test('Neon advisory policy validates UUID revision mapping, expiry, replay, choices, and missing required advice', async () => {
  const bindings = [
    {
      decisionId: DECISION_A,
      taskId: 'task-alpha',
      revision: 1,
      revisionUuid: REV_UUID_A,
      allowedChoices: ['proceed', 'hold', 'skip'],
    },
    {
      decisionId: DECISION_B,
      taskId: 'task-beta',
      revision: 2,
      revisionUuid: REV_UUID_B,
      allowedChoices: ['proceed', 'hold', 'skip'],
    },
  ];
  const approvedTaskIds = ['task-alpha', 'task-beta'];

  // Valid envelope
  const ok = processAdvisoryEnvelope(
    makeAdviceEnvelope(DECISION_A, 'task-alpha', REV_UUID_A, 'proceed'),
    { approvedTaskIds, bindings, seenIds: new Set(), nowMs: FIXED_NOW },
  );
  assert.equal(ok.ok, true);
  assert.equal(ok.revision, 1);
  assert.equal(ok.revisionUuid, REV_UUID_A);
  assert.equal(ok.choice, 'proceed');

  // Unauthenticated rejected
  const unauth = processAdvisoryEnvelope(
    makeAdviceEnvelope(DECISION_A, 'task-alpha', REV_UUID_A, 'proceed', { authenticated: false }),
    { approvedTaskIds, bindings, seenIds: new Set(), nowMs: FIXED_NOW },
  );
  assert.equal(unauth.ok, false);
  assert.equal(unauth.code, 'UNAUTHENTICATED');

  // Extra arbitrary field / spending authority rejected
  const extra = processAdvisoryEnvelope(
    makeAdviceEnvelope(DECISION_A, 'task-alpha', REV_UUID_A, 'proceed', { maxCalls: 999 }),
    { approvedTaskIds, bindings, seenIds: new Set(), nowMs: FIXED_NOW },
  );
  assert.equal(extra.ok, false);
  assert.equal(extra.code, 'INVALID_ENVELOPE');

  // Wrong UUID revision rejected
  const badRev = processAdvisoryEnvelope(
    makeAdviceEnvelope(DECISION_A, 'task-alpha', REV_UUID_B, 'proceed'),
    { approvedTaskIds, bindings, seenIds: new Set(), nowMs: FIXED_NOW },
  );
  assert.equal(badRev.ok, false);
  assert.equal(badRev.code, 'REVISION_UUID_MISMATCH');

  // Task mismatch rejected
  const badTask = processAdvisoryEnvelope(
    makeAdviceEnvelope(DECISION_A, 'task-beta', REV_UUID_A, 'proceed'),
    { approvedTaskIds, bindings, seenIds: new Set(), nowMs: FIXED_NOW },
  );
  assert.equal(badTask.ok, false);
  assert.equal(badTask.code, 'TASK_MISMATCH');

  // Expired rejected
  const expired = processAdvisoryEnvelope(
    makeAdviceEnvelope(DECISION_A, 'task-alpha', REV_UUID_A, 'proceed'),
    { approvedTaskIds, bindings, seenIds: new Set(), nowMs: FUTURE_MS + 1 },
  );
  assert.equal(expired.ok, false);
  assert.equal(expired.code, 'EXPIRED');

  // Replay rejected
  const replay = processAdvisoryEnvelope(
    makeAdviceEnvelope(DECISION_A, 'task-alpha', REV_UUID_A, 'proceed'),
    { approvedTaskIds, bindings, seenIds: new Set([DECISION_A]), nowMs: FIXED_NOW },
  );
  assert.equal(replay.ok, false);
  assert.equal(replay.code, 'REPLAY');

  // Missing required advice fails closed, then cross-restart replay rejected, valid resume works
  await withTempDir(async (dir) => {
    const manifest = makeTwoMissionManifest({
      requireAdvice: true,
      advisory: { bindings },
    });
    const rootDir = path.join(dir, '.helium', 'autonomous');

    await assert.rejects(
      () =>
        runAutonomous({
          manifest,
          start: true,
          deps: baseDeps(dir, { worker: makeStandardWorker([]) }),
        }),
      (err) => err.code === 'ADVICE_MISSING',
    );

    // Valid advice with hold stops cleanly before dispatch
    const callsHold = [];
    await assert.rejects(
      () =>
        runAutonomous({
          manifest,
          start: true,
          deps: baseDeps(dir, {
            advisoryAdapter: () => [
              makeAdviceEnvelope(DECISION_A, 'task-alpha', REV_UUID_A, 'hold'),
              makeAdviceEnvelope(DECISION_B, 'task-beta', REV_UUID_B, 'proceed'),
            ],
            worker: makeStandardWorker(callsHold),
          }),
        }),
      (err) => err.code === 'ADVISORY_HOLD',
    );
    assert.equal(callsHold.length, 0);

    // Valid skip advice blocks dependent task advancement
    const callsSkip = [];
    await assert.rejects(
      () =>
        runAutonomous({
          manifest,
          start: true,
          deps: baseDeps(dir, {
            advisoryAdapter: () => [
              makeAdviceEnvelope(DECISION_A, 'task-alpha', REV_UUID_A, 'skip'),
              makeAdviceEnvelope(DECISION_B, 'task-beta', REV_UUID_B, 'proceed'),
            ],
            worker: makeStandardWorker(callsSkip),
          }),
        }),
      (err) => err.code === 'ADVISORY_SKIP',
    );
    assert.equal(callsSkip.length, 0);

    // Valid proceed advice runs task-alpha, stops at STOP sentinel before task-beta
    const calls = [];
    let runId;
    await assert.rejects(
      () =>
        runAutonomous({
          manifest,
          start: true,
          deps: baseDeps(dir, {
            advisoryAdapter: () => [
              makeAdviceEnvelope(DECISION_A, 'task-alpha', REV_UUID_A, 'proceed'),
              makeAdviceEnvelope(DECISION_B, 'task-beta', REV_UUID_B, 'proceed'),
            ],
            worker: makeStandardWorker(calls, {
              onReview: (_agent, digest) => {
                const ids = fs.readdirSync(rootDir).filter((d) => /^[a-f0-9-]{36}$/.test(d));
                runId = ids
                  .sort()
                  .find((id) => autonomousStatus(id, { rootDir }).status === 'running');
                fs.writeFileSync(path.join(rootDir, runId, 'STOP'), 'stop\n');
                return makeApproveVerdict(digest);
              },
            }),
          }),
        }),
      (err) => err.code === 'STOP_SENTINEL',
    );
    fs.unlinkSync(path.join(rootDir, runId, 'STOP'));

    // Replaying already-consumed decision across restart is rejected
    await assert.rejects(
      () =>
        runAutonomous({
          manifest,
          start: true,
          runId,
          deps: baseDeps(dir, {
            advisoryAdapter: () => [
              makeAdviceEnvelope(DECISION_A, 'task-alpha', REV_UUID_A, 'proceed'),
            ],
            worker: makeStandardWorker([]),
          }),
        }),
      (err) => err.code === 'REPLAY',
    );

    // Clean resume without resubmitting consumed envelope succeeds
    const done = await runAutonomous({
      manifest,
      start: true,
      runId,
      deps: baseDeps(dir, { worker: makeStandardWorker([]) }),
    });
    assert.equal(done.status, 'completed');
    assert.equal(done.tasks[0].advisoryChoice, 'proceed');
    assert.equal(done.tasks[1].advisoryChoice, 'proceed');
  });
});

test('deployment readiness gate enforces bootstrap-6 fail-closed checks', async () => {
  await withTempDir(async (dir) => {
    const manifest = makeTwoMissionManifest();
    const ok = await runAutonomous({
      manifest,
      deps: baseDeps(dir, { deployment: makeDeploymentInput() }),
    });
    assert.equal(ok.deploymentReady, true);

    await assert.rejects(
      () =>
        runAutonomous({
          manifest,
          deps: baseDeps(dir, {
            deployment: makeDeploymentInput({
              targetUrl: 'http://user:supersecret@evil.example.com/x',
            }),
          }),
        }),
      (err) => {
        assert.equal(err.code, 'DEPLOYMENT_NOT_READY');
        assert.doesNotMatch(err.message, /supersecret/);
        assert.match(err.message, /INSECURE_PROTOCOL/);
        assert.match(err.message, /URL_CREDENTIALS_NOT_ALLOWED/);
        return true;
      },
    );
    // Invalid URLs are rejected before the pin check. Test an otherwise valid host separately.
    await assert.rejects(
      () =>
        runAutonomous({
          manifest,
          deps: baseDeps(dir, {
            deployment: makeDeploymentInput({ targetUrl: 'https://other.example.org/' }),
          }),
        }),
      /ORIGIN_NOT_PINNED/,
    );
    await assert.rejects(
      () =>
        runAutonomous({
          manifest,
          deps: baseDeps(dir, {
            deployment: makeDeploymentInput(),
            now: () => FIXED_NOW + 86400001,
          }),
        }),
      { code: 'DEPLOYMENT_NOT_READY' },
    );

    await assert.rejects(
      () =>
        runAutonomous({
          manifest,
          deps: baseDeps(dir, {
            deployment: makeDeploymentInput({
              approval: {
                ...makeDeploymentInput().approval,
                approverId: 'agent-runner',
              },
            }),
          }),
        }),
      (err) => err.code === 'DEPLOYMENT_NOT_READY' && /SELF_APPROVAL_NOT_ALLOWED/.test(err.message),
    );
  });
});

test('shareable summary redacts secrets, emails, and absolute CLI paths', async () => {
  await withTempDir(async (dir) => {
    const rootDir = path.join(dir, '.helium', 'autonomous');
    const cacheDir = path.join(dir, '.cache', 'helium', 'autonomous');
    await assert.rejects(() =>
      runAutonomous({
        manifest: makeTwoMissionManifest(),
        start: true,
        deps: baseDeps(dir, {
          worker: async () => {
            throw new Error(
              'Failed with Bearer topsecret999 api_key=mykey123 alice@example.com at C:\\Users\\alice\\secret.json and /home/alice/key.pem',
            );
          },
        }),
      }),
    );
    const runId = fs.readdirSync(rootDir).find((d) => /^[a-f0-9-]{36}$/.test(d));
    const summaryRaw = fs.readFileSync(path.join(cacheDir, runId, 'summary.json'), 'utf8');
    assert.doesNotMatch(
      summaryRaw,
      /topsecret999|mykey123|alice@example\.com|C:\\\\Users|\/home\/alice/,
    );
    assert.match(summaryRaw, /\[REDACTED\]/);
    assert.match(summaryRaw, /\[REDACTED_EMAIL\]/);
    assert.match(summaryRaw, /\[path\]/);
  });
});

test('CLI integration runs autonomous dry-run default, paid --start with fake agy, and autonomous-status', (t) => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'auto-cli-check-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const put = (name, data) => fs.writeFileSync(path.join(cwd, name), data);
  const modules = new URL('../orchestration/', import.meta.url);
  for (const file of fs.readdirSync(modules).filter((name) => name.endsWith('.mjs'))) {
    put(file, fs.readFileSync(new URL(file, modules)));
  }
  put(
    'usage.mjs',
    'const w={300:{remaining:80,reset:9999999999},10080:{remaining:80,reset:9999999999}};export const snapshot=async()=>({at:new Date().toISOString(),codex:null,gemini:w}),changes=()=>({gemini:{300:0,10080:0}});',
  );
  const manifest = {
    version: 1,
    maxCalls: 8,
    maxSeconds: 600,
    tasks: [
      {
        id: 'sample-a',
        dependencies: [],
        mission: {
          goal: 'Create tests/sample-a.test.js.',
          read: [],
          write: ['tests/sample-a.test.js'],
          tests: ['tests/sample-a.test.js'],
          reviewBudget: 0,
          repairBudget: 0,
          maxAddedLines: 20,
        },
      },
      {
        id: 'sample-b',
        dependencies: ['sample-a'],
        mission: {
          goal: 'Create tests/sample-b.test.js.',
          read: [],
          write: ['tests/sample-b.test.js'],
          tests: ['tests/sample-b.test.js'],
          reviewBudget: 0,
          repairBudget: 0,
          maxAddedLines: 20,
        },
      },
    ],
  };
  put('manifest.json', JSON.stringify(manifest));
  put(
    'fake.mjs',
    `import cp from 'node:child_process';import {syncBuiltinESMExports} from 'node:module';import fs from 'node:fs';import path from 'node:path';
cp.execFile=(bin,args,{cwd},callback)=>{
  if(bin!=='agy')throw Error('Unexpected command: '+bin);
  const prompt=args.at(-1);
  if(prompt.includes('orchestration/review-verdict.json')){
    const digest=prompt.match(/patchDigest MUST equal "([a-f0-9]{64})"/)[1];
    fs.writeFileSync(path.join(cwd,'orchestration/review-verdict.json'),JSON.stringify({verdict:'approve',patchDigest:digest,summary:'Looks good.',issues:[]}));
  }else if(prompt.includes('tests/sample-a.test.js')){
    fs.writeFileSync(path.join(cwd,'tests/sample-a.test.js'),"import test from 'node:test';import assert from 'node:assert/strict';test('a',()=>assert.equal(2+2,4));\\n");
  }else{
    fs.writeFileSync(path.join(cwd,'tests/sample-b.test.js'),"import test from 'node:test';import assert from 'node:assert/strict';test('b',()=>assert.equal(6*7,42));\\n");
  }
  callback(null,{stdout:'{}'});
};syncBuiltinESMExports();`,
  );

  const dry = spawnSync(process.execPath, ['run.mjs', 'autonomous', 'manifest.json'], {
    cwd,
    encoding: 'utf8',
    timeout: 30000,
  });
  assert.equal(dry.status, 0, dry.stderr);
  assert.equal(JSON.parse(dry.stdout).mode, 'dry-run');
  assert.equal(fs.existsSync(path.join(cwd, '.helium')), false);

  const paid = spawnSync(
    process.execPath,
    ['--import', './fake.mjs', 'run.mjs', 'autonomous', 'manifest.json', '--start'],
    { cwd, encoding: 'utf8', timeout: 30000 },
  );
  assert.equal(paid.status, 0, paid.stderr);
  const summary = JSON.parse(paid.stdout);
  assert.equal(summary.status, 'completed');
  assert.equal(summary.ledger.usedCalls, 4);
  assert.equal(fs.existsSync(path.join(cwd, 'tests/sample-a.test.js')), false);
  assert.equal(fs.existsSync(path.join(cwd, 'tests/sample-b.test.js')), false);

  const status = spawnSync(process.execPath, ['run.mjs', 'autonomous-status'], {
    cwd,
    encoding: 'utf8',
    timeout: 15000,
  });
  assert.equal(status.status, 0, status.stderr);
  assert.equal(JSON.parse(status.stdout).length, 1);
});
