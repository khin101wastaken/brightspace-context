import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { policy, assess, correction } from '../orchestration/policy.mjs';

test('line limit needs a reason above 400 and counts additions including +++ content', () => {
  assert.throws(() => policy({ maxAddedLines: 401 }));
  assert.throws(() => policy({ repairBudget: 2 }));
  const p = policy({ maxAddedLines: 401, budgetReason: 'Separate native implementations needed' });
  assert.equal(p.limit, 401);
  const patch = Buffer.from('@@ -1 +1 @@\n+++x\n+y\n-old');
  assert.equal(assess(patch, ['docs/x.md'], policy({ maxAddedLines: 1 })).overBudget, true);
  assert.equal(assess(patch, ['docs/x.md'], p).cosmetic, true);
  assert.equal(assess(patch, ['extension/code.js'], p).cosmetic, false);
  assert.equal(assess(Buffer.from('@@\n+url(test)'), ['extension/x.css'], p).cosmetic, false);
});
test('only unambiguous owners can receive corrections and test files become context', () => {
  const agents = [
    { name: 'a', task: 'A', write: ['extension/a.js', 'tests/a.test.js'] },
    { name: 'b', task: 'B', write: ['extension/b.js'] },
  ];
  const fail = (output) => correction({ agents }, { output: 'not ok 1 - test\n' + output });
  assert.equal(fail('unknown'), null);
  assert.equal(fail('extension/a.js ERR_MODULE_NOT_FOUND'), null);
  const a = fail('extension/a.js:3');
  assert.deepEqual(a.write, ['extension/a.js']);
  assert.deepEqual(a.read, ['tests/a.test.js']);
});
for (const mode of ['fix', 'still-broken', 'scope', 'disabled', 'over-budget', 'cosmetic']) {
  test('isolated runner: ' + mode, (t) => {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'repair-'));
    t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
    const put = (file, s) => {
      const p = path.join(cwd, file);
      fs.mkdirSync(path.dirname(p), { recursive: true });
      fs.writeFileSync(p, s);
    };
    const modules = new URL('../orchestration/', import.meta.url);
    for (const f of fs.readdirSync(modules).filter(name => name.endsWith('.mjs')))
      put(f, fs.readFileSync(new URL(f, modules)));
    put(
      'usage.mjs',
      'const w={300:{remaining:50},10080:{remaining:50}};export const snapshot=async()=>({codex:w,gemini:w}),changes=()=>({});',
    );
    const cosmetic = mode === 'cosmetic';
    const file = cosmetic ? 'extension/style.css' : 'extension/example.js';
    const spec = 'tests/example.test.js';
    put(
      spec,
      "import test from 'node:test';" +
        (cosmetic
          ? "test('css',()=>{});"
          : "import {value} from '../extension/example.js';test('answer',()=>{if(value!==42)throw Error('wrong answer')});"),
    );
    const mission = {
      goal: 'demo',
      tests: [spec],
      read: [spec],
      write: [file],
      reviewBudget: 1,
      effort: mode === 'fix' ? 'xhigh' : 'high',
      repairBudget: mode === 'disabled' ? 0 : 1,
      maxAddedLines: mode === 'over-budget' ? 1 : 400,
    };
    put('mission.json', JSON.stringify(mission));
    const plan = {
      agents: [{ name: 'dev', task: 'solve', write: [file], read: [spec] }],
      review: cosmetic ? 'review css' : null,
    };
    put(
      'mock.mjs',
      `import cp from 'node:child_process';import {syncBuiltinESMExports} from 'node:module';import fs from 'node:fs';import path from 'node:path';
 const file=${JSON.stringify(file)}, mode=${JSON.stringify(mode)};
 cp.execFile=(bin,args,{cwd},cb)=>{
 const lead=args.at(-1).includes('orchestration/decision.json');
 const dest=path.join(cwd,file);
 const repair=fs.existsSync(dest);
 fs.appendFileSync('calls',lead?'L':repair?'R':'W');
 if(lead)fs.writeFileSync(path.join(cwd,'orchestration/decision.json'),${JSON.stringify(JSON.stringify(plan))});
 else {
 if(repair && !args.at(-1).includes('not ok'))throw Error('missing diagnostics');
 fs.writeFileSync(dest,mode==='cosmetic'?'body {color:red}':'// fixture\\nexport const value='+(repair?(mode==='still-broken'?2:42):1)+';');
 if(repair&&mode==='scope')fs.writeFileSync(path.join(cwd,'extension/extra.js'),'bad');
 }
 cb(null,{stdout:'{"usage":{"total_tokens":100}}'});
 };syncBuiltinESMExports();`,
    );
    const result = spawnSync(
      process.execPath,
      ['--import', './mock.mjs', 'run.mjs', 'orchestrate', 'mission.json'],
      { cwd, encoding: 'utf8', timeout: 30000 },
    );
    const success = mode === 'fix' || cosmetic;
    assert.equal(result.status, success ? 0 : 1, result.stderr);
    const calls = fs.readFileSync(path.join(cwd, 'calls'), 'utf8');
    assert.equal(calls, ['fix', 'still-broken', 'scope'].includes(mode) ? 'LWR' : 'LW');
    const root = path.join(cwd, '.cache/helium');
    const s = JSON.parse(
      fs.readFileSync(
        fs
          .readdirSync(root)
          .map((id) => path.join(root, id, 'summary.json'))
          .find((p) => fs.existsSync(p)),
      ),
    );
    assert.equal(s.status, success ? 'review' : 'blocked');
    if (mode === 'fix') {
      assert.equal(s.repair.model, 'gemini-helium-xhigh');
      assert.equal(s.repair.tokens.total_tokens, 100);
      assert.equal(s.verification.passed, true);
      assert.equal(s.repair.firstCheck.passed, false);
    }
    if (cosmetic) assert.equal(s.reviewPolicy, 'skip-cosmetic');
    if (mode === 'scope') assert.match(s.repair.error, /Outside scope/);
    assert.equal(fs.existsSync(path.join(cwd, file)), false);
  });
}
