import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { put, validate, read } from './scope.mjs';

export function testList(m) {
  if (
    !Array.isArray(m.read) ||
    !Array.isArray(m.write) ||
    (m.testInputs !== undefined && !Array.isArray(m.testInputs))
  )
    throw Error('Specify read, write and optional testInputs as arrays');
  validate({
    agents: [
      { name: 'fixture', task: m.goal, read: [...m.read, ...(m.testInputs ?? [])], write: m.write },
    ],
  });
  const files = new Set([...m.read, ...m.write]);
  if (
    !Array.isArray(m.tests) ||
    !m.tests.length ||
    m.tests.length > 12 ||
    new Set(m.tests).size !== m.tests.length ||
    m.tests.some((f) => !files.has(f) || !/^tests\/[\w/-]+\.test\.m?js$/.test(f))
  )
    throw Error('Specify 1-12 tests from the mission files');
  return m.tests;
}

export function verify(m, base, edits, fixtures = dependencies(m)) {
  const tests = testList(m);
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'helium-tests-'));
  try {
    for (const file of [...m.read, ...m.write]) {
      const data = edits.get(file) ?? base.get(file);
      if (!data) throw Error('Missing test input ' + file);
      put(cwd, file, data);
    }
    for (const [f, data] of fixtures) put(cwd, f, data);
    put(cwd, 'package.json', '{"type":"module"}');
    const env = {};
    for (const key of ['SystemRoot', 'WINDIR', 'LANG', 'TZ'])
      if (process.env[key]) env[key] = process.env[key];
    const run = (args) =>
      spawnSync(process.execPath, ['--permission', '--allow-fs-read=' + cwd, ...args], {
        cwd,
        env,
        windowsHide: true,
        encoding: 'utf8',
        timeout: 30000,
        maxBuffer: 512000,
      });
    for (const file of edits.keys()) {
      if (!/\.[cm]?js$/.test(file)) continue;
      const r = run(['--check', file]);
      if (r.status !== 0)
        return {
          passed: false,
          output: r.stderr || 'Syntax check failed ' + file,
          error: r.error?.code,
        };
    }
    // Node 22 requires the experimental spelling, also supported on Node 24.
    const r = run([
      '--test',
      '--experimental-test-isolation=none',
      '--test-reporter=tap',
      ...tests,
    ]);
    const output = (r.stdout ?? '') + (r.stderr ?? '');
    const passed =
      r.status === 0 &&
      /^# pass [1-9]\d*$/m.test(output) &&
      /^# fail 0$/m.test(output) &&
      !/^# (skipped|todo) [1-9]/m.test(output);
    return {
      passed,
      tests,
      passCount: Number(output.match(/^# pass (\d+)$/m)?.[1] ?? 0),
      output: output.slice(-16000),
      error: r.error?.code,
    };
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
}

// Trusted fixture profiles are selected by the parent, never by generated imports.
export function dependencies(m) {
  const files = new Set([...m.read, ...m.write]);
  const result = new Map();
  const add = (f) => {
    if (files.has(f)) return;
    const bytes = read('.', f);
    if (!bytes) throw Error('Missing fixture ' + f);
    result.set(f, bytes);
  };
  if (files.has('companion/manage.js') || files.has('companion/codex-setup.js')) {
    for (const f of ['companion/codex-setup.js', 'companion/files.js', 'companion/version.js'])
      add(f);
    const dir = 'node_modules/smol-toml';
    const manifest = dir + '/package.json';
    add(manifest);
    const pkg = JSON.parse(result.get(manifest));
    if (
      pkg.name !== 'smol-toml' ||
      pkg.version !== JSON.parse(read('.', 'package-lock.json')).packages[dir]?.version
    )
      throw Error('Install the locked smol-toml dependency');
    for (const entry of fs.readdirSync(dir + '/dist', { withFileTypes: true })) {
      if (!entry.isFile()) throw Error('Unexpected smol-toml dist entry');
      if (/^[\w.-]+\.(?:js|cjs|mjs)$/.test(entry.name)) add(dir + '/dist/' + entry.name);
    }
  }
  for (const f of m.testInputs ?? []) add(f);
  return result;
}
