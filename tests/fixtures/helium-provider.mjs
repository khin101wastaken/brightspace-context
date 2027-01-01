// Loaded only in disposable CLI tests. No real provider executable may run.
import cp from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { EventEmitter } from 'node:events';
import { syncBuiltinESMExports } from 'node:module';
const mark = (s) => fs.appendFileSync('trace', s);
const mode = process.env.FIXTURE_MODE;
const original = cp.spawnSync;
cp.spawnSync = (bin, args, opts) => {
  if (bin === 'codex') {
    mark('S');
    if (mode === 'specialist-failure') return { status: 1, stderr: 'sensitive' };
    return {
      status: 0,
      stdout: JSON.stringify({
        type: 'item.completed',
        item: { type: 'agent_message', text: 'Inspect the boundary.' },
      }),
    };
  }
  if (bin !== 'git' && bin !== process.execPath) throw Error('Unexpected process');
  if (
    mode === 'interrupt' &&
    bin === 'git' &&
    args.includes('apply') &&
    !args.includes('--check')
  ) {
    const result = original(bin, args, opts);
    if (result.status === 0) process.exit(88);
    return result;
  }
  return original(bin, args, opts);
};
cp.spawn = (bin, args) => {
  if (bin !== 'codex' || args[0] !== 'app-server') throw Error('Unexpected process');
  mark('C');
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    kill: () => child.stdout.end(),
  });
  const bucket = (minutes) => ({
    windowDurationMins: minutes,
    resetsAt: 2050000000,
    usedPercent: mode === 'reserve' ? 99 : 10,
  });
  child.stdin.on('data', (chunk) => {
    const { id } = JSON.parse(chunk);
    if (id)
      queueMicrotask(() =>
        child.stdout.write(
          JSON.stringify({
            id,
            result: {
              rateLimits: {
                primary: bucket(300),
                secondary: bucket(10080),
              },
            },
          }) + '\n',
        ),
      );
  });
  return child;
};
cp.execFile = (bin, args, opts, callback) => {
  if (bin !== 'agy') throw Error('Unexpected provider');
  const ok = (data) => callback(null, { stdout: JSON.stringify(data) });
  if (args[0] === 'usage') {
    mark('G');
    if (mode === 'missing') return callback(Object.assign(Error('private'), { code: 'ENOENT' }));
    const buckets = ['5h', 'weekly'].map((window) => ({
      window,
      remaining_fraction: mode === 'depleted' && window === 'weekly' ? 0 : 0.9,
      reset_time: '2030-01-01T00:00:00Z',
    }));
    return ok({ command: { data: { groups: [{ name: 'Gemini Models', buckets }] } } });
  }
  if (
    !args.includes('--sandbox') ||
    !args.includes('--no-server') ||
    !opts.env ||
    'FIXTURE_MODE' in opts.env ||
    'NODE_OPTIONS' in opts.env
  )
    throw Error('Unsafe flags or environment');
  const prompt = args.at(-1);
  if (prompt.includes('orchestration/decision.json')) {
    mark('L');
    fs.writeFileSync(
      path.join(opts.cwd, 'orchestration/decision.json'),
      JSON.stringify({
        agents: [
          {
            name: 'dev',
            task: 'Update implementation',
            read: ['tests/unit.test.js'],
            write: ['extension/unit.js'],
          },
        ],
        review: null,
      }),
    );
  } else if (prompt.includes('orchestration/advice.json')) {
    mark('A');
    const packet = JSON.parse(prompt.split('\n').at(-1));
    fs.writeFileSync(
      path.join(opts.cwd, 'orchestration/advice.json'),
      JSON.stringify({
        id: packet.id,
        revision: packet.revision,
        choice: 'A',
        rationale: 'Reduce risk.',
        question: '',
      }),
    );
  } else {
    mark('W');
    if (fs.existsSync(path.join(opts.cwd, 'tests/fixture.js'))) throw Error('Leaked local fixture');
    fs.writeFileSync(
      path.join(opts.cwd, 'extension/unit.js'),
      mode === 'wrong' ? 'export const n=1;\n' : 'export const n=42;\n',
    );
  }
  return ok({ usage: { total_tokens: 120 } });
};
syncBuiltinESMExports();
