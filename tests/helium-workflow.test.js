import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { testList } from '../orchestration/verify.mjs';
const mission = {
  goal: 'Synthetic change',
  read: [],
  write: ['tests/example.test.js'],
  tests: ['tests/example.test.js'],
  reviewBudget: 0,
};
test('test list rejects commands and unassigned files', () => {
  for (const tests of [[], ['tests/other.test.js'], ['--import=bad']])
    assert.throws(() => testList({ ...mission, tests }));
});
for (const success of [true, false])
  test(
    'offline orchestrated run: ' + (success ? 'ready for review' : 'blocks failing candidate'),
    (t) => {
      const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'lead-check-'));
      t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
      const put = (name, data) => fs.writeFileSync(path.join(cwd, name), data);
      for (const file of ['scope', 'lead', 'verify', 'run', 'policy', 'context'])
        put(
          file + '.mjs',
          fs.readFileSync(new URL('../orchestration/' + file + '.mjs', import.meta.url)),
        );
      put(
        'usage.mjs',
        'const w={300:{remaining:50},10080:{remaining:50}};export const snapshot=async()=>({codex:w,gemini:w}),changes=()=>({});',
      );
      put('mission.json', JSON.stringify(mission));
      const plan = {
        agents: [{ name: 'dev', task: 'make fixture', write: mission.write }],
        review: null,
      };
      const source =
        "import test from 'node:test';test('fixture',()=>{" +
        (success ? '' : "throw Error('expected failure')") +
        '});';
      put(
        'fake.mjs',
        `import cp from 'node:child_process';import {syncBuiltinESMExports} from 'node:module';import fs from 'node:fs';import path from 'node:path';
 cp.execFile=(bin,args,{cwd},callback)=>{
   const model=args[args.indexOf('--model')+1];
   if(bin!=='agy')throw Error('Unexpected command');
   const lead=args.at(-1).includes('orchestration/decision.json');
   const file=lead?'orchestration/decision.json':'tests/example.test.js';
   fs.writeFileSync(path.join(cwd,file),lead?${JSON.stringify(JSON.stringify(plan))}:${JSON.stringify(source)});
   callback(null,{stdout:'{}'});
 };syncBuiltinESMExports();`,
      );
      const r = spawnSync(
        process.execPath,
        ['--import', './fake.mjs', 'run.mjs', 'orchestrate', 'mission.json'],
        { cwd, encoding: 'utf8', timeout: 30000 },
      );
      assert.equal(r.status, success ? 0 : 1, r.stderr);
      const summary = fs
        .readdirSync(path.join(cwd, '.cache/helium'))
        .map((id) => path.join(cwd, '.cache/helium', id, 'summary.json'))
        .find((p) => fs.existsSync(p));
      assert.ok(summary, r.stderr);
      const s = JSON.parse(fs.readFileSync(summary));
      assert.equal(s.leadModel, 'gemini-helium-high');
      assert.equal(s.workers[0].model, 'gemini-helium-high');
      assert.equal(s.status, success ? 'review' : 'blocked');
      assert.equal(s.verification.passed, success);
      assert.equal(fs.existsSync(path.join(cwd, mission.write[0])), false);
    },
  );

test('dashboard checks load their local dependency chain without agent access', async () => {
  const { verify } = await import('../orchestration/verify.mjs');
  const m = {
    goal: 'check',
    read: [
      'companion/manage.js',
      'companion/update-check.js',
      'companion/manage-assets/index.html',
      'companion/manage-assets/manage.js',
    ],
    write: ['tests/update-check.test.js'],
    tests: ['tests/update-check.test.js'],
  };
  const base = new Map([...m.read, ...m.write].map((f) => [f, fs.readFileSync(f)]));
  const result = verify(m, base, new Map());
  assert.ok(result.passed, result.output);
});
