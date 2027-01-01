import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { loadBackground, saveBackground } from '../packaging/desktop/background.mjs';

const deferred = () => {
  let resolve;
  return { promise: new Promise((r) => { resolve = r; }), resolve };
};

const makeFs = (seeds = {}, onWrite) => {
  const files = new Map(Object.entries(seeds).map(([p, v]) => [path.resolve(p), Buffer.from(v)]));
  const ops = [];
  const need = (p) => {
    const key = path.resolve(p);
    if (!files.has(key)) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
    return files.get(key);
  };
  return {
    ops,
    files,
    readJson: (p) => JSON.parse(need(p).toString('utf8')),
    lstat: async (p) => {
      ops.push('lstat');
      return { isFile: () => true, isSymbolicLink: () => false, size: need(p).length };
    },
    readFile: async (p) => {
      ops.push('readFile');
      return Buffer.from(need(p));
    },
    writeFile: async (p, data, opts) => {
      ops.push('writeFile');
      assert.equal(opts?.flag, 'wx');
      assert.equal(opts?.flush, true);
      files.set(path.resolve(p), Buffer.from(data));
      await onWrite?.(p);
    },
    rename: async (from, to) => {
      ops.push('rename');
      files.set(path.resolve(to), need(from));
      files.delete(path.resolve(from));
    },
    unlink: async (p) => {
      ops.push('unlink');
      files.delete(path.resolve(p));
    },
  };
};

test('paused v0 migration does not overwrite a later explicit save', async () => {
  const file = path.join('dir-a', 'background.json');
  const entered = deferred(), gate = deferred();
  let writes = 0;
  const fs = makeFs({ [file]: '{"version":0,"keepRunning":true}' }, async () => {
    if (++writes === 1) {
      entered.resolve();
      await gate.promise;
    }
  });
  const migrated = loadBackground('dir-a', fs);
  await entered.promise;
  const saved = saveBackground('./dir-a', false, fs);
  await Promise.resolve();
  await Promise.resolve();
  assert.deepEqual(fs.ops, ['lstat', 'readFile', 'writeFile']);
  gate.resolve();
  assert.equal(await migrated, true);
  await saved;
  assert.deepEqual(fs.ops, [
    'lstat', 'readFile', 'writeFile', 'rename',
    'lstat', 'readFile', 'writeFile', 'rename',
  ]);
  assert.deepEqual([...fs.files.keys()], [path.resolve(file)]);
  assert.deepEqual(fs.readJson(file), { version: 1, background: false });
  assert.equal(await loadBackground('dir-a', fs), false);
});

test('other directories proceed while a migration is paused', async () => {
  const fileA = path.join('dir-a', 'background.json');
  const fileB = path.join('dir-b', 'background.json');
  const entered = deferred(), gate = deferred();
  const fs = makeFs(
    { [fileA]: '{"version":0,"keepRunning":true}', [fileB]: '{"version":1,"background":false}' },
    async (p) => {
      if (path.resolve(path.dirname(p)) === path.resolve('dir-a')) {
        entered.resolve();
        await gate.promise;
      }
    },
  );
  const migratedA = loadBackground('dir-a', fs);
  await entered.promise;
  assert.equal(await loadBackground('dir-b', fs), false);
  await saveBackground('dir-b', true, fs);
  assert.deepEqual(fs.readJson(fileB), { version: 1, background: true });
  gate.resolve();
  assert.equal(await migratedA, true);
  assert.deepEqual(fs.readJson(fileA), { version: 1, background: true });
});

test('failed operation preserves original error and lets queued work succeed', async () => {
  const file = path.join('dir-c', 'background.json');
  const entered = deferred(), gate = deferred();
  const boom = new Error('disk full');
  let writes = 0;
  const fs = makeFs({ [file]: '{"version":0,"keepRunning":true}' }, async () => {
    if (++writes === 1) {
      entered.resolve();
      await gate.promise;
      throw boom;
    }
  });
  const failing = loadBackground('dir-c', fs);
  await entered.promise;
  const recovered = saveBackground('dir-c', false, fs);
  gate.resolve();
  await assert.rejects(() => failing, (err) => err === boom);
  await recovered;
  assert.deepEqual([...fs.files.keys()], [path.resolve(file)]);
  assert.deepEqual(fs.readJson(file), { version: 1, background: false });
  assert.equal(await loadBackground('dir-c', fs), false);
});

test('H08 case-variant Windows path aliases serialize on win32 without overwriting explicit save', async () => {
  const norm = (p) => (process.platform === 'win32' ? path.resolve(p).toLowerCase() : path.resolve(p));
  const files = new Map([[norm(path.join('Vault', 'background.json')), Buffer.from('{"version":0,"keepRunning":true}')]]);
  const ops = [];
  const entered = deferred(), gate = deferred();
  let writes = 0;
  const need = (p) => {
    const key = norm(p);
    if (!files.has(key)) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
    return files.get(key);
  };
  const fs = {
    lstat: async (p) => {
      ops.push('lstat');
      return { isFile: () => true, isSymbolicLink: () => false, size: need(p).length };
    },
    readFile: async (p) => {
      ops.push('readFile');
      return Buffer.from(need(p));
    },
    writeFile: async (p, data, opts) => {
      ops.push('writeFile');
      assert.equal(opts?.flag, 'wx');
      assert.equal(opts?.flush, true);
      files.set(norm(p), Buffer.from(data));
      if (++writes === 1) {
        entered.resolve();
        await gate.promise;
      }
    },
    rename: async (from, to) => {
      ops.push('rename');
      files.set(norm(to), need(from));
      files.delete(norm(from));
    },
    unlink: async (p) => {
      ops.push('unlink');
      files.delete(norm(p));
    },
  };
  const migrating = loadBackground('Vault', fs);
  await entered.promise;
  const saving = saveBackground(path.resolve('vault'), false, fs);
  await Promise.resolve();
  await Promise.resolve();
  if (process.platform === 'win32') {
    assert.deepEqual(ops, ['lstat', 'readFile', 'writeFile']);
  }
  gate.resolve();
  assert.equal(await migrating, true);
  await saving;
  if (process.platform === 'win32') {
    assert.deepEqual(JSON.parse(need(path.join('vault', 'background.json')).toString('utf8')), { version: 1, background: false });
    assert.equal(await loadBackground('VAULT', fs), false);
  }
});

test('H08 Greek final sigma and medial sigma aliases serialize on win32', async () => {
  const norm = (p) =>
    process.platform === 'win32'
      ? [...path.resolve(p)].map((ch) => { const u = ch.toUpperCase(); return u.length === 1 ? u : ch; }).join('')
      : path.resolve(p);
  const files = new Map([[norm(path.join('dir-\u03c3', 'background.json')), Buffer.from('{"version":0,"keepRunning":true}')]]);
  const ops = [];
  const entered = deferred(), gate = deferred();
  let writes = 0;
  const need = (p) => {
    const key = norm(p);
    if (!files.has(key)) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
    return files.get(key);
  };
  const fs = {
    lstat: async (p) => {
      ops.push('lstat');
      return { isFile: () => true, isSymbolicLink: () => false, size: need(p).length };
    },
    readFile: async (p) => {
      ops.push('readFile');
      return Buffer.from(need(p));
    },
    writeFile: async (p, data, opts) => {
      ops.push('writeFile');
      assert.equal(opts?.flag, 'wx');
      assert.equal(opts?.flush, true);
      files.set(norm(p), Buffer.from(data));
      if (++writes === 1) {
        entered.resolve();
        await gate.promise;
      }
    },
    rename: async (from, to) => {
      ops.push('rename');
      files.set(norm(to), need(from));
      files.delete(norm(from));
    },
    unlink: async (p) => {
      ops.push('unlink');
      files.delete(norm(p));
    },
  };
  const migrating = loadBackground('dir-\u03c3', fs);
  await entered.promise;
  const saving = saveBackground('dir-\u03c2', false, fs);
  await Promise.resolve();
  await Promise.resolve();
  if (process.platform === 'win32') {
    assert.deepEqual(ops, ['lstat', 'readFile', 'writeFile']);
  }
  gate.resolve();
  assert.equal(await migrating, true);
  await saving;
  if (process.platform === 'win32') {
    assert.deepEqual(JSON.parse(need(path.join('dir-\u03c2', 'background.json')).toString('utf8')), { version: 1, background: false });
  }
});
