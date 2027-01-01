import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { hash, read } from './scope.mjs';
import { verify, dependencies } from './verify.mjs';
import { prepare, unchanged, pins, fingerprint, revision } from './mission.mjs';
import { now, dirFor, checkpoint, record, write, brief } from './journal.mjs';
import { getLead, getBatch, pinned, summarize, checks } from './workflow.mjs';

function candidate(id, report) {
  const patch = fs.readFileSync(path.join(dirFor(id), 'candidate.patch'));
  if (hash(patch) !== report.patchHash) throw Error('Candidate modified');
  return patch;
}
function inputsMatch(files) {
  return files.every(([f, h]) => fingerprint(read('.', f)) === h);
}
function resultingFiles(c) {
  const expected = new Map(c.identity.inputs);
  for (const [f, h] of c.outputs) expected.set(f, h);
  return [...expected];
}
function checkBatch(c, b) {
  if (
    b.id !== c.batch ||
    b.lead !== c.id ||
    !b.verification?.passed ||
    c.patchHash !== b.patchHash ||
    c.reviewPolicy !== b.reviewPolicy
  )
    throw Error('Batch mismatch');
  unchanged(c.identity.inputs, b.inputs);
  unchanged(c.identity.fixtures, b.fixtures);
  unchanged(c.outputs, b.outputs);
  if (c.reviewPolicy === 'specialist') {
    const review = fs.readFileSync(path.join(dirFor(c.id), 'review.txt'));
    if (!c.reviewHash || hash(review) !== c.reviewHash) throw Error('Specialist findings changed');
  }
}
function next(log, b, state, data = {}) {
  const c = record(log.id, state, data);
  project(log, b, c);
  return c;
}

function project(log, b, c) {
  if (b && ['applied', 'integrated', 'integration-failed', 'rejected'].includes(c.state)) {
    b.status = c.state;
    b.integration = c.integration;
    b.appliedAt = c.appliedAt;
    b.integratedAt = c.integratedAt;
    write(path.join(dirFor(c.batch), 'report.json'), b);
  }
  summarize(log, b, c.state);
}

export function inspect(id, digest) {
  const b = getBatch(id);
  if (b.status !== 'review') throw Error('Batch unavailable');
  const patch = candidate(id, b);
  const pin = hash(Buffer.concat([Buffer.from(JSON.stringify(b.inputs)), patch]));
  const log = b.lead && pinned(b.lead, ['review', 'reviewed']);
  const c = log && checkpoint(log.id);
  if (c) {
    checkBatch(c, b);
    unchanged(c.identity, prepare(log.mission, log.identity.route).identity);
    if (c.reviewHash)
      console.log('Read specialist findings in', path.join(dirFor(c.id), 'review.txt'));
    if (log.testBodiesOmitted)
      console.log('Specialist review omitted test bodies. Inspect full tests.');
  }
  if (!inputsMatch(b.inputs)) throw Error('Stale input');
  if (digest === undefined) {
    process.stdout.write(patch);
    if (log) next(log, b, 'reviewed', { reviewDigest: pin });
    console.log('Review digest', pin);
    return;
  }
  if (pin !== digest || (c && c.reviewDigest !== digest)) throw Error('Review digest mismatch');
  const apply = (args) => {
    // Match patchFor exactly on Windows. A checkout-wide autocrlf conversion
    // would change approved bytes and make crash recovery ambiguous.
    const result = spawnSync(
      'git',
      [
        '-c',
        'core.autocrlf=false',
        '-c',
        'core.whitespace=cr-at-eol',
        'apply',
        '-p2',
        '--whitespace=error',
        ...args,
        '-',
      ],
      {
        input: patch,
        windowsHide: true,
        timeout: 30000,
      },
    );
    if (result.status !== 0) throw Error(result.stderr?.toString() || 'Apply failed');
  };
  apply(['--check']);
  if (log) {
    next(log, b, 'approved', { approval: { digest, at: now(), authority: 'local CLI' } });
    record(log.id, 'applying');
    if (!inputsMatch([...b.inputs, ...b.fixtures])) throw Error('Stale input');
  }
  apply([]);
  if (log) {
    if (!inputsMatch(resultingFiles(c)))
      throw Error('Applied bytes differ. Inspect before recovery.');
    next(log, b, 'applied', { appliedAt: now() });
  } else {
    b.status = 'applied';
    b.appliedAt = now();
    write(path.join(dirFor(id), 'report.json'), b);
  }
  console.log('Applied to working tree only');
}

function minutes(value) {
  if (value === undefined) return null;
  if (!/^\d{1,5}(\.\d{1,2})?$/.test(value)) throw Error('Expected nonnegative human minutes');
  return Number(value);
}

export function integrate(id, time) {
  const humanMinutes = minutes(time);
  const b = getBatch(id);
  const log = pinned(b.lead, ['applied', 'integration-failed']);
  const c = checkpoint(log.id);
  checkBatch(c, b);
  const fixtures = dependencies(log.mission);
  unchanged(c.identity.fixtures, pins(fixtures));
  const base = new Map(c.identity.inputs.map(([f]) => [f, read('.', f)]));
  unchanged(resultingFiles(c), pins(base));
  const edits = new Map(c.outputs.map(([f]) => [f, base.get(f)]));
  record(c.id, 'integrating');
  let result;
  try {
    result = verify(log.mission, base, edits, fixtures);
    if (!inputsMatch([...resultingFiles(c), ...c.identity.fixtures]))
      throw Error('Inputs changed during integration');
    write(path.join(dirFor(id), 'integration.json'), result);
    if (!result.passed) throw Error('Integration failed. Inspect integration.json.');
  } catch (e) {
    next(log, b, 'integration-failed', { reason: e.message, integration: checks(result) });
    throw e;
  }
  next(log, b, 'integrated', {
    reason: null,
    integration: checks(result),
    humanMinutes,
    resultRevision: revision(),
    integratedAt: now(),
  });
  console.log('Applied mission suite passed:', result.passCount, 'tests. No commit or release.');
}

export function measure(id, time, rework) {
  const c = checkpoint(id);
  if (!['blocked', 'integrated', 'rejected'].includes(c?.state))
    throw Error('Expected a closed mission');
  if (rework && c.state !== 'integrated') throw Error('Only integrated changes can need rework');
  record(id, c.state, {
    humanMinutes: minutes(time),
    reworkAt: c.reworkAt ?? (rework ? now() : null),
  });
  console.log('Recorded total human minutes for', id);
}

export function reject(id, time) {
  const b = getBatch(id);
  const log = pinned(b.lead, ['review', 'reviewed', 'awaiting-review', 'blocked']);
  if (log.batch !== id) throw Error('Batch mismatch');
  next(log, b, 'rejected', { humanMinutes: minutes(time), disposition: 'declined locally' });
  console.log('Rejected. Working tree unchanged.');
}

export function recover(id) {
  let c = checkpoint(id, true);
  if (!c) throw Error('No journal. Inspect legacy lead and batch reports manually.');
  const log = getLead(id);
  if (log.id !== id || log.batch !== c.batch)
    throw Error('Conflicting identifiers. Inspect locally.');
  unchanged(c.identity, log.identity);
  const b = c.batch && getBatch(c.batch);
  const prior = c.state;
  if (['applying', 'approved'].includes(prior)) {
    checkBatch(c, b);
    candidate(c.batch, b);
    unchanged(c.identity.revision, revision());
    unchanged(c.identity.fixtures, pins(dependencies(c.mission)));
    if (prior === 'applying' && inputsMatch(resultingFiles(c)))
      c = next(log, b, 'applied', { appliedAt: now(), recovered: true });
    else if (inputsMatch(c.identity.inputs))
      c = next(log, b, 'review', { reviewDigest: null, approval: null, recovered: true });
    else throw Error('Ambiguous tree after apply. Inspect manually. No files changed.');
  } else if (prior === 'integrating') {
    c = next(log, b, 'integration-failed', {
      reason: 'Interrupted checks. Inspect before rerunning integration.',
    });
  } else if (
    [
      'planned',
      'review',
      'reviewed',
      'awaiting-review',
      'applied',
      'integrated',
      'integration-failed',
      'rejected',
      'blocked',
    ].includes(prior)
  ) {
    if (['planned', 'review', 'reviewed', 'awaiting-review'].includes(prior)) {
      pinned(id, [prior]);
      unchanged(c.identity, prepare(log.mission, c.identity.route).identity);
      if (b) {
        candidate(c.batch, b);
        if (prior === 'awaiting-review') {
          if (
            b.status !== 'awaiting-review' ||
            fs.existsSync(path.join(dirFor(id), 'specialist-started'))
          )
            throw Error('Conflicting specialist records. Inspect manually.');
        } else {
          checkBatch(c, b);
          if (b.status !== 'review') throw Error('Conflicting review state');
        }
      }
    }
    project(log, b, c);
  } else {
    throw Error(
      'Interrupted ' + prior + ' phase. Inspect markers and provider history. No automatic retry.',
    );
  }
  console.log(brief(c));
}
