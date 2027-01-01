import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { check } from './lead.mjs';
import { worker, patchFor, reviewInput, specialist } from './agents.mjs';
import { snapshot, changes } from './usage.mjs';
import { validate, read, put, hash } from './scope.mjs';
import { policy, assess, correction } from './policy.mjs';
import { prepare, unchanged, requireQuota, pins, signature } from './mission.mjs';
import { verify } from './verify.mjs';
import { now, dirFor, load, write, record, checkpoint } from './journal.mjs';

const high = 'gemini-helium-high';
const meter = (log) => snapshot(undefined, log?.mode ?? 'gemini');
const saveLead = (log) => write(path.join(dirFor(log.id), 'lead.json'), log);
export const getLead = (id) => load(path.join(dirFor(id), 'lead.json'));
export const getBatch = (id) => load(path.join(dirFor(id), 'report.json'));
const saveBatch = (b) => write(path.join(dirFor(b.id), 'report.json'), b);
export const checks = (result) =>
  result && { passed: result.passed, passCount: result.passCount, error: result.error };

export function summarize(log, batch, state) {
  const dir = dirFor(log.id);
  const file = path.join(dir, 'review.txt');
  const summary = {
    lead: log.id,
    batch: log.batch,
    route: log.identity?.route,
    status: state ?? (log.failure ? 'blocked' : (batch?.status ?? 'planned')),
    error: log.failure,
    leadModel: log.model,
    leadTokens: log.tokens,
    workers: batch?.workers,
    repair: batch?.repair,
    size: batch?.size,
    reviewPolicy: batch?.reviewPolicy,
    settings: batch?.settings,
    verification: batch?.verification,
    integration: batch?.integration,
    appliedAt: batch?.appliedAt,
    integratedAt: batch?.integratedAt,
    question: log.plan?.review,
    review: fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : undefined,
    testBodiesOmitted: log.testBodiesOmitted,
    specialist: log.specialist,
    totalQuotaPoints: log.total ?? log.points,
    calls: log.calls,
    modelMs: log.modelMs,
    reviewCommand:
      batch?.status === 'review' &&
      !log.failure &&
      (!state || ['review', 'reviewed'].includes(state))
        ? 'node orchestration/run.mjs review ' + log.batch
        : undefined,
  };
  write(path.join(dir, 'summary.json'), summary);
  return summary;
}

// Reserve every call before invoking a provider. Time is cumulative wall time in
// model phases (parallel workers share a deadline). Human and staging delays are excluded.
async function dispatch(log, phase, count, fn) {
  if (!log) return fn(270000); // legacy raw plan, already limited to three isolated jobs
  const { maxCalls, maxSeconds } = log.identity.budget;
  const left = maxSeconds * 1000 - log.modelMs;
  if (log.calls + count > maxCalls || left < 1000) throw Error('Mission model budget exhausted');
  log.calls += count;
  record(log.id, phase, { calls: log.calls, batch: log.batch, attempt: randomUUID() });
  saveLead(log);
  const start = Date.now();
  try {
    return await fn(Math.min(270000, left));
  } finally {
    log.modelMs += Math.max(0, Date.now() - start);
    saveLead(log);
  }
}

function finish(log, batch, state) {
  if (log.before && log.finished) log.total = changes(log.before, log.finished);
  saveLead(log);
  const summary = summarize(log, batch, state);
  record(log.id, summary.status, {
    batch: log.batch,
    calls: log.calls,
    modelMs: log.modelMs,
    points: summary.totalQuotaPoints,
    reason: log.failure ?? null,
    check: checks(batch?.verification),
    planHash: log.plan && signature(log.plan),
    patchHash: batch?.patchHash,
    outputs: batch?.outputs,
    reviewPolicy: batch?.reviewPolicy,
    leadTokens: log.tokens?.total_tokens,
    workerTokens: batch?.workers.map((w) => w.tokens?.total_tokens),
    repairTokens: batch?.repair?.tokens?.total_tokens,
    repairAttempted: Boolean(batch?.repair),
    specialistTokens: log.specialist?.tokens,
    specialistPoints: log.specialist?.points,
    reviewHash: summary.review && hash(summary.review),
  });
  console.log(summary.status, 'Summary', path.join(dirFor(log.id), 'summary.json'));
  if (summary.totalQuotaPoints) console.log('Mission', summary.totalQuotaPoints);
  if (summary.reviewCommand) console.log(summary.reviewCommand);
}

export async function planMission(m, route, mode) {
  const { agent, base, identity, plan } = prepare(m, route);
  const id = randomUUID(),
    dir = dirFor(id);
  const log = { id, mode, identity, inputs: identity.inputs, mission: m, calls: 0, modelMs: 0 };
  console.log('Lead', id);
  record(id, 'authorized', {
    created: now(),
    authority: 'local CLI',
    identity,
    mission: m,
    mode,
    calls: 0,
    modelMs: 0,
  });
  saveLead(log);
  try {
    if (plan) log.plan = plan;
    else {
      log.before = await meter(log);
      requireQuota(log.before);
      base.set(agent.write[0], null);
      const edits = await dispatch(log, 'planning', 1, (timeout) =>
        worker(agent, base, log, high, timeout),
      );
      log.plan = check(m, JSON.parse(edits.get(agent.write[0]).toString()));
    }
    write(path.join(dir, 'decision.json'), log.plan, true);
  } catch (e) {
    log.failure = e.message;
    throw e;
  } finally {
    if (log.before) {
      log.after = await meter(log);
      log.points = changes(log.before, log.after);
    }
    finish(log);
  }
  return id;
}

export function pinned(id, allowed) {
  const log = getLead(id),
    c = checkpoint(id);
  if (!c || !allowed.includes(c.state) || log.id !== id || log.batch !== c.batch)
    throw Error(
      'No matching mission in expected state. Inspect status or recover before continuing.',
    );
  unchanged(c.identity, log.identity);
  unchanged(c.identity.missionHash, signature(log.mission));
  unchanged(c.planHash, signature(log.plan));
  if (c.state === 'planned')
    unchanged(c.planHash, signature(load(path.join(dirFor(id), 'decision.json'))));
  unchanged([c.calls, c.modelMs, c.mode], [log.calls, log.modelMs, log.mode]);
  return log;
}

export async function execute(id) {
  const log = pinned(id, ['planned']);
  const plan = check(log.mission, log.plan);
  const prepared = prepare(log.mission, log.identity.route);
  unchanged(log.identity, prepared.identity);
  put(dirFor(id), 'started', now());
  try {
    await runBatch(plan, log, prepared);
  } catch (e) {
    log.failure = e.message;
    throw e;
  } finally {
    const b = log.batch && getBatch(log.batch);
    const pending =
      b?.status === 'awaiting-review' &&
      log.failure?.startsWith('Insufficient review reserve') &&
      !log.specialist &&
      !fs.existsSync(path.join(dirFor(id), 'specialist-started'));
    finish(log, b, pending ? 'awaiting-review' : undefined);
  }
}

async function reviewWithCodex(log, patch) {
  const dir = dirFor(log.id);
  const input = reviewInput(patch, log);
  const mode = log.mode === 'both' ? 'both' : 'codex';
  const before = await snapshot(undefined, mode);
  requireQuota(before, 'codex');
  await dispatch(log, 'specialist', 1, async (timeout) => {
    put(dir, 'specialist-started', now());
    try {
      specialist(log.plan.review, input, dir, log, before, timeout);
    } finally {
      if (log.specialist) {
        log.specialist.after = await snapshot(undefined, mode);
        log.specialist.points = changes(before, log.specialist.after);
        if (mode === 'both') log.finished = log.specialist.after;
      }
    }
  });
}

export async function resumeReview(id) {
  const log = pinned(id, ['awaiting-review']);
  const c = checkpoint(id);
  const report = getBatch(log.batch);
  const patch = fs.readFileSync(path.join(dirFor(log.batch), 'candidate.patch'));
  if (
    !check(log.mission, log.plan).review ||
    log.specialist ||
    fs.existsSync(path.join(dirFor(id), 'specialist-started')) ||
    report.lead !== id ||
    report.status !== 'awaiting-review' ||
    !report.verification?.passed ||
    c.patchHash !== report.patchHash ||
    hash(patch) !== report.patchHash
  )
    throw Error('No pending specialist review');
  unchanged(log.identity, prepare(log.mission, log.identity.route).identity);
  try {
    await reviewWithCodex(log, patch);
    delete log.failure;
    report.status = 'review';
    saveBatch(report);
  } catch (e) {
    log.failure = e.message;
    throw e;
  } finally {
    finish(
      log,
      report,
      log.failure?.startsWith('Insufficient review reserve') && !log.specialist
        ? 'awaiting-review'
        : undefined,
    );
  }
}

export async function runBatch(plan, log, prepared, mode = 'gemini') {
  const settings = policy(log?.mission ?? plan);
  const files = validate(plan);
  const base = prepared?.base ?? new Map(files.map((f) => [f, read('.', f)]));
  for (const agent of plan.agents)
    for (const f of agent.read ?? []) if (!base.get(f)) throw Error('Missing input ' + f);
  const id = randomUUID(),
    dir = dirFor(id);
  const report = {
    id,
    lead: log?.id,
    model: settings.model,
    settings,
    status: 'blocked',
    inputs: pins(base),
    fixtures: prepared?.identity.fixtures,
    workers: plan.agents.map(({ name, write }) => ({ name, write })),
    before: await meter(log ?? { mode }),
  };
  if (log) {
    log.batch = id;
    log.before ??= report.before;
    log.finished = report.before;
    saveLead(log);
  }
  console.log('Batch', id);
  saveBatch(report);
  requireQuota(report.before);
  report.status = 'running';
  saveBatch(report);
  const reserve = plan.review ? 1 : 0;
  if (log && log.calls + plan.agents.length + reserve > log.identity.budget.maxCalls)
    throw Error('Insufficient calls for assignments and requested review');
  const jobs = await dispatch(log, 'running', plan.agents.length, (timeout) =>
    Promise.allSettled(
      plan.agents.map((a, i) =>
        worker(
          {
            ...a,
            task: [
              a.task,
              log?.mission.nonGoals && 'Exclusions: ' + log.mission.nonGoals,
              log?.mission.risk && 'Risk: ' + log.mission.risk,
              'Combined added-line ceiling including tests: ' + settings.limit,
            ]
              .filter(Boolean)
              .join('\n'),
          },
          base,
          report.workers[i],
          settings.model,
          timeout,
        ),
      ),
    ),
  );
  report.after = await meter(log ?? { mode });
  report.points = changes(report.before, report.after);
  if (log) log.finished = report.after;
  report.status = 'rejected';
  saveBatch(report);
  if (!log) console.log('Legacy plan. No verification or repair.', report.workers, report.points);
  if (jobs.some((j) => j.status === 'rejected')) throw Error('Batch rejected. Inspect report.json');
  const edits = new Map(jobs.flatMap((j) => [...j.value]));
  let patch;
  for (let attempt = 0; attempt <= 1; attempt++) {
    patch = patchFor(base, edits);
    report.size = assess(patch, [...edits.keys()], settings);
    if (report.size.overBudget) {
      report.status = 'over-budget';
      put(dir, 'over-budget.patch', patch);
      saveBatch(report);
      throw Error('Line budget exceeded: ' + report.size.added + ' > ' + settings.limit);
    }
    if (!log) break;
    report.status = 'testing';
    saveBatch(report);
    record(log.id, 'testing', { modelMs: log.modelMs });
    report.verification = verify(log.mission, base, edits, prepared.fixtures);
    if (report.verification.passed) break;
    report.status = 'tests-failed';
    saveBatch(report);
    const agent = attempt === 0 && settings.repairs ? correction(plan, report.verification) : null;
    if (!agent) throw Error('Candidate checks failed. See report.json');
    if (log.calls + 1 + reserve > log.identity.budget.maxCalls)
      throw Error('Mission model budget exhausted before repair');
    const repair = (report.repair = {
      name: agent.name,
      firstCheck: report.verification,
      before: await meter(log),
    });
    put(dir, 'initial.patch', patch);
    report.status = 'repairing';
    saveBatch(report);
    try {
      requireQuota(repair.before);
      const snapshotFiles = new Map([...base, ...edits]);
      const fixes = await dispatch(log, 'repairing', 1, (timeout) =>
        worker(agent, snapshotFiles, repair, settings.model, timeout),
      );
      for (const [f, data] of fixes) {
        if (base.get(f)?.equals(data)) edits.delete(f);
        else edits.set(f, data);
      }
    } catch (e) {
      report.status = 'repair-failed';
      throw e;
    } finally {
      repair.after = await meter(log);
      repair.points = changes(repair.before, repair.after);
      log.finished = repair.after;
      saveBatch(report);
    }
  }
  put(dir, 'candidate.patch', patch);
  report.patchHash = hash(patch);
  report.outputs = pins(edits);
  const skip = report.size.cosmetic && !log?.mission.reviewQuestion;
  report.reviewPolicy = skip
    ? 'skip-cosmetic'
    : log && plan.review
      ? 'specialist'
      : 'not-requested';
  if (log)
    record(log.id, 'verified', {
      patchHash: report.patchHash,
      outputs: report.outputs,
      check: checks(report.verification),
    });
  if (report.reviewPolicy === 'specialist') {
    report.status = 'awaiting-review';
    saveBatch(report);
    await reviewWithCodex(log, patch);
  }
  report.status = 'review';
  saveBatch(report);
}
