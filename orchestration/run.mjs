import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import { put } from './scope.mjs';
import { snapshot, changes } from './usage.mjs';
import { currentTurn, contextReport } from './context.mjs';
import { cache, checkpoint, brief, entries, exclusive, load, unlock } from './journal.mjs';
import { prepare } from './mission.mjs';
import { execute, planMission, runBatch, resumeReview } from './workflow.mjs';
import { inspect, integrate, recover, reject, measure } from './lifecycle.mjs';
import { smallJson, makeBrief, acceptAdvice, consult } from './advice.mjs';
import { metrics, history } from './metrics.mjs';
import { parseAutonomousArgs, runAutonomous, autonomousStatus } from './autonomous.mjs';

const [cmd, ...args] = process.argv.slice(2);
const [arg, digest] = args;
const help = [
  'node orchestration/run.mjs COMMAND   (from the checkout root)',
  'Offline: preflight FILE [--lead] | status [LEAD] | recover LEAD | unlock NONCE',
  'Offline: metrics [--history] | measure LEAD MINUTES [--rework]',
  'Offline: autonomous-status [RUN_ID] | autonomous MANIFEST.json [--run ID] [--advice FILE] [--deployment FILE]',
  'Offline: review BATCH | apply BATCH DIGEST | integrate BATCH [MINUTES] | reject BATCH [MINUTES]',
  'Advisory only: brief PUBLIC.json | advice ID REPLY.json',
  'Quota reads: usage [--both] | begin [--both|--context] | end SESSION [--context]',
  'Paid: solo FILE [--both] | orchestrate FILE [--both] | plan FILE [--both] | execute LEAD',
  'Paid: autonomous MANIFEST.json --start [--run ID] [--advice FILE] [--deployment FILE]',
  'Paid: resume-review LEAD | consult ID | run PLAN [--both] (legacy unverified)',
].join('\n');

async function session(start, id) {
  if (start) {
    const before = await snapshot(undefined, id ? 'both' : 'gemini');
    const turn = id === '--context' ? await currentTurn(before.at) : undefined;
    id = randomUUID();
    fs.mkdirSync(cache, { recursive: true });
    put(cache, id + '.json', JSON.stringify({ before, turn }));
    console.log(id);
    if (before.errors) console.error('Quota diagnostics', before.errors, before.hint ?? '');
    if (turn?.unavailable) console.error('Context unavailable:', turn.unavailable);
    return;
  }
  if (!/^[0-9a-f-]{36}$/.test(id)) throw Error('Invalid session');
  const { before, turn } = load(cache + '/' + id + '.json');
  const after = await snapshot(undefined, before.disabled?.includes('codex') ? 'gemini' : 'both'),
    points = changes(before, after);
  let context;
  if (turn || digest === '--context') {
    const latest = await currentTurn(after.at);
    const sameTurn =
      latest.started &&
      latest.started <= before.at &&
      (!turn?.started || turn.started === latest.started);
    context = contextReport(
      sameTurn ? latest : (turn ?? { unavailable: 'turn-mismatch' }),
      before,
      after,
    );
  }
  put(cache, id + '.final.json', JSON.stringify({ before, after, points, context }, null, 2));
  console.log(points);
  if (before.errors || after.errors)
    console.error('Quota diagnostics', { begin: before.errors, end: after.errors });
  if (context) console.log('Codex account samples (overlap, do not sum)', context);
}

async function main() {
  if (!cmd || cmd === 'help' || cmd === '--help') return console.log(help);
  const exact = (n, flags = []) => {
    if (args.length !== n && !(args.length === n + 1 && flags.includes(args[n]))) throw Error(help);
  };
  const mode = args.at(-1) === '--both' ? 'both' : 'gemini';
  switch (cmd) {
    case 'usage':
      exact(0, ['--both']);
      return console.log(await snapshot(undefined, mode));
    case 'begin':
      exact(0, ['--both', '--context']);
      return session(true, arg);
    case 'end':
      exact(1, ['--context']);
      return session(false, arg);
    case 'preflight': {
      exact(1, ['--lead']);
      const { identity } = prepare(load(arg), digest ? 'lead' : 'solo');
      return console.log(
        'Offline preflight OK',
        identity.route,
        identity.budget,
        'files',
        identity.inputs.length,
        'local fixtures',
        identity.fixtures.length,
      );
    }
    case 'metrics':
      exact(0, ['--history']);
      return console.log(JSON.stringify(arg ? history(cache) : metrics(entries()), null, 2));
    case 'status':
      if (args.length > 1) throw Error(help);
      if (arg) return console.log(JSON.stringify(brief(checkpoint(arg)), null, 2));
      return console.log(
        entries()
          .map((c) => [c.id, c.state, c.identity.route, c.mission.goal.slice(0, 65)].join(' '))
          .join('\n') || 'No journaled missions.',
      );
    case 'unlock':
      exact(1);
      return unlock(arg);
    case 'autonomous-status':
      if (args.length > 1) throw Error(help);
      return console.log(JSON.stringify(autonomousStatus(arg), null, 2));
    case 'autonomous': {
      const opts = parseAutonomousArgs(args);
      if (!opts.start) return console.log(JSON.stringify(await runAutonomous(opts), null, 2));
      return exclusive(cmd, async () => {
        console.log(JSON.stringify(await runAutonomous(opts), null, 2));
      });
    }
  }
  return exclusive(cmd, async () => {
    switch (cmd) {
      case 'solo':
      case 'orchestrate':
      case 'plan': {
        exact(1, ['--both']);
        const id = await planMission(load(arg), cmd === 'solo' ? 'solo' : 'lead', mode);
        if (cmd !== 'plan') await execute(id);
        return;
      }
      case 'run':
        exact(1, ['--both']);
        return runBatch(load(arg), null, null, mode);
      case 'execute':
        exact(1);
        return execute(arg);
      case 'resume-review':
        exact(1);
        return resumeReview(arg);
      case 'review':
        exact(1, ['']);
        return inspect(arg);
      case 'apply':
        exact(2);
        return inspect(arg, digest);
      case 'integrate':
      case 'reject':
        if (args.length !== 1 && args.length !== 2) throw Error(help);
        return cmd === 'integrate' ? integrate(arg, digest) : reject(arg, digest);
      case 'recover':
        exact(1);
        return recover(arg);
      case 'measure':
        exact(2, ['--rework']);
        return measure(arg, digest, args[2] === '--rework');
      case 'brief':
        exact(1);
        return console.log(JSON.stringify(makeBrief(smallJson(arg)), null, 2));
      case 'advice':
      case 'consult': {
        exact(cmd === 'consult' ? 1 : 2);
        const answer =
          cmd === 'consult' ? await consult(arg) : acceptAdvice(arg, smallJson(digest));
        return console.log('Advisory only. No dispatch or approval.', answer);
      }
      default:
        throw Error(help);
    }
  });
}
try {
  await main();
} catch (e) {
  console.error(e.message);
  process.exitCode = 1;
}
