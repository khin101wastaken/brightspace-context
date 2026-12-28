import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { audit, validate, put, hash } from '../orchestration/scope.mjs';
import { changes } from '../orchestration/usage.mjs';

const agent = { name: 'one', task: 'edit', read: ['docs/input.md'], write: ['docs/out.md'] };
function temp(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'scope-test-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}
test('contracts reject aliases, overlaps and traversal', () => {
  for (const f of [
    'docs/OUT.md',
    'docs/out.md',
    'docs/../env.md',
    'docs/con.md',
    'docs/.env.js',
    'C:/bad.md',
  ])
    assert.throws(() => validate({ agents: [agent, { ...agent, name: 'two', write: [f] }] }));
  assert.equal(validate({ agents: [agent] }).length, 2);
});
test('a single unauthorized edit invalidates all output', (t) => {
  const root = temp(t);
  const base = new Map([
    ['docs/input.md', Buffer.from('input')],
    ['docs/out.md', null],
  ]);
  put(root, 'docs/input.md', 'input');
  put(root, 'docs/out.md', 'ok');
  assert.equal(audit(root, agent, base).size, 1);
  put(root, 'docs/extra.md', 'bad');
  assert.throws(() => audit(root, agent, base), /Outside scope/);
  fs.unlinkSync(path.join(root, 'docs/extra.md'));
  fs.writeFileSync(path.join(root, 'docs/input.md'), 'bad');
  assert.throws(() => audit(root, agent, base), /Changed context/);
});
test('resets and missing measurements never appear as zero cost', () => {
  const result = changes({ codex: { 300: { reset: 1 } } }, { codex: { 300: { reset: 2 } } });
  assert.equal(result.codex[300], 'window changed');
  assert.equal(result.gemini[300], 'unavailable');
});
test('review pins content and guards against stale inputs', (t) => {
  const root = temp(t),
    id = 'a'.repeat(36),
    dir = path.join(root, '.cache', 'helium', id);
  const cli = fileURLToPath(new URL('../orchestration/run.mjs', import.meta.url));
  const run = (cmd, pin = '') =>
    spawnSync(process.execPath, [cli, cmd, id, pin], { cwd: root, encoding: 'utf8' });
  const patch =
    'diff --git a/b/docs/out.md b/b/docs/out.md\nnew file mode 100644\n--- /dev/null\n+++ b/b/docs/out.md\n@@ -0,0 +1 @@\n+ok\n';
  put(dir, 'candidate.patch', patch);
  put(
    dir,
    'report.json',
    JSON.stringify({
      status: 'review',
      patchHash: hash(patch),
      inputs: [
        ['docs/out.md', null],
        ['docs/input.md', hash('input')],
      ],
    }),
  );
  put(root, 'docs/input.md', 'input');
  const pin = run('review').stdout.trim().split(' ').pop();
  assert.match(run('apply', 'bad').stderr, /digest mismatch/);
  fs.writeFileSync(path.join(root, 'docs/input.md'), 'changed');
  assert.match(run('apply', pin).stderr, /Stale/);
  fs.writeFileSync(path.join(root, 'docs/input.md'), 'input');
  assert.equal(run('apply', pin).status, 0);
  assert.equal(fs.readFileSync(path.join(root, 'docs/out.md'), 'utf8').trim(), 'ok');
});
