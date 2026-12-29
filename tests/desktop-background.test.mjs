import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { loadBackground, saveBackground } from '../packaging/desktop/background.mjs';

test('a saved true value survives a restart', async () => {
  const data = Buffer.from('{"version":1,"background":true}');
  const fs = {
    lstat: async () => ({ isFile: () => true, isSymbolicLink: () => false, size: data.length }),
    readFile: async () => data,
  };
  assert.equal(await loadBackground('synthetic', fs), true);
});

const DIR = 'synthetic',
  FILE = path.join(DIR, 'background.json');
const V1 = '{"version":1,"background":true}';
const err = (code, msg = code) => Object.assign(new Error(msg), { code });
const makeFs = (seed, opts = {}) => {
  const files = new Map(seed === undefined ? [] : [[FILE, Buffer.from(seed)]]);
  const ops = [];
  const need = (p) => {
    if (!files.has(p)) throw err('ENOENT');
    return files.get(p);
  };
  return {
    ops,
    files,
    bytes: () => files.get(FILE),
    writes: () => ops.filter((o) => o[0] === 'writeFile' || o[0] === 'rename' || o[0] === 'unlink'),
    lstat: async (p) => {
      ops.push(['lstat', p]);
      if (opts.lstatErr) throw opts.lstatErr;
      return {
        isFile: () => true,
        isSymbolicLink: () => false,
        size: need(p).length,
        ...opts.stat,
      };
    },
    readFile: async (p) => {
      ops.push(['readFile', p]);
      return opts.readData ?? Buffer.from(need(p));
    },
    writeFile: async (p, data, o) => {
      ops.push(['writeFile', p, o]);
      assert.equal(o?.flag, 'wx');
      assert.equal(o?.flush, true);
      assert.equal(path.dirname(p), DIR);
      assert.notEqual(p, FILE);
      if (files.has(p)) throw err('EEXIST');
      files.set(p, Buffer.from(data));
      if (opts.writeErr) throw opts.writeErr;
    },
    rename: async (from, to) => {
      ops.push(['rename', from, to]);
      if (opts.renameErr) throw opts.renameErr;
      files.set(to, need(from));
      files.delete(from);
    },
    unlink: async (p) => {
      ops.push(['unlink', p]);
      if (opts.unlinkErr) throw opts.unlinkErr;
      need(p);
      files.delete(p);
    },
  };
};

test('missing file loads false without writing and allows save/reload', async () => {
  const fs = makeFs();
  assert.equal(await loadBackground(DIR, fs), false);
  assert.deepEqual(fs.writes(), []);
  await saveBackground(DIR, true, fs);
  const firstTemp = fs.writes()[0][1],
    n = fs.writes().length;
  assert.deepEqual([...fs.files.keys()], [FILE]);
  assert.equal(fs.bytes().toString('utf8'), V1);
  assert.equal(await loadBackground(DIR, fs), true);
  assert.equal(fs.writes().length, n);
  await saveBackground(DIR, false, fs);
  assert.notEqual(fs.writes().filter((o) => o[0] === 'writeFile')[1][1], firstTemp);
  assert.equal(await loadBackground(DIR, fs), false);
});

test('v0 migrates once atomically for both booleans, whitespace, and key order', async () => {
  for (const [raw, expected] of [
    ['{"version":0,"keepRunning":false}', false],
    [' \n\t{ "keepRunning" : true ,\r\n "version" : 0 }\n ', true],
  ]) {
    const fs = makeFs(raw);
    assert.equal(await loadBackground(DIR, fs), expected);
    assert.deepEqual([...fs.files.keys()], [FILE]);
    assert.equal(fs.bytes().toString('utf8'), `{"version":1,"background":${expected}}`);
    const writes = fs.writes();
    assert.deepEqual(
      writes.map((o) => o[0]),
      ['writeFile', 'rename'],
    );
    assert.equal(await loadBackground(DIR, fs), expected);
    assert.equal(fs.writes().length, writes.length);
  }
  const v1 = makeFs(' { "background" : false , "version" : 1 } '),
    esc = makeFs('{"\\u0076ersion":1,"\\u0062ackground":true}');
  assert.equal(await loadBackground(DIR, v1), false);
  assert.deepEqual(v1.writes(), []);
  assert.equal(await loadBackground(DIR, esc), true);
  assert.deepEqual(esc.writes(), []);
});

test('rejects non-boolean save input without touching fs', async () => {
  const fs = makeFs(V1);
  for (const bad of [1, 0, 'true', null, undefined, {}])
    await assert.rejects(() => saveBackground(DIR, bad, fs), TypeError);
  assert.deepEqual(fs.ops, []);
});

test('rejects invalid files and preserves existing bytes on load and save', async () => {
  assert.equal(await loadBackground(DIR, makeFs(V1.padEnd(256, ' '))), true);
  const bad = [
    ['{bad'],
    ['[]'],
    ['{"version":2,"background":true}'],
    ['{"version":-0,"keepRunning":true}'],
    ['{"version":"1","background":true}'],
    ['{"version":0,"background":true}'],
    ['{"version":1,"keepRunning":true}'],
    ['{"version":1,"background":true,"extra":1}'],
    ['{"version":1,"background":"true"}'],
    ['{"version":1,"version":1,"background":true}'],
    ['{"version":1,"ver\\u0073ion":1,"background":true}'],
    ['{"version":1,"background":{"a":1,"b":"}"},"background":true}'],
    ['{"version":1,"background":true,"\\u0062ackground":true}'],
    [Buffer.from([0x7b, 0xff, 0x7d])],
    [Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(V1)])],
    [V1.padEnd(257, ' ')],
    [V1, { readData: Buffer.alloc(257, 0x20) }],
    [V1, { stat: { isSymbolicLink: () => true } }],
    [V1, { stat: { isFile: () => false } }],
  ];
  for (const [raw, opts] of bad) {
    const expected = Buffer.from(raw),
      fs = makeFs(raw, opts);
    await assert.rejects(() => loadBackground(DIR, fs));
    await assert.rejects(() => saveBackground(DIR, false, fs));
    assert.deepEqual(fs.bytes(), expected);
    assert.deepEqual(fs.writes(), []);
  }
  const eacces = err('EACCES'),
    blocked = makeFs(V1, { lstatErr: eacces });
  await assert.rejects(
    () => loadBackground(DIR, blocked),
    (e) => e === eacces,
  );
  await assert.rejects(
    () => saveBackground(DIR, false, blocked),
    (e) => e === eacces,
  );
});

test('cleans up temp file on failed write or rename without masking error', async () => {
  const raw = '{"version":0,"keepRunning":true}',
    writeErr = new Error('disk full'),
    renameErr = new Error('rename failed');
  const fs1 = makeFs(raw, { writeErr });
  await assert.rejects(
    () => loadBackground(DIR, fs1),
    (e) => e === writeErr,
  );
  assert.deepEqual([...fs1.files.keys()], [FILE]);
  assert.deepEqual(
    fs1.writes().map((o) => o[0]),
    ['writeFile', 'unlink'],
  );
  const fs2 = makeFs(raw, { renameErr, unlinkErr: new Error('unlink failed') });
  await assert.rejects(
    () => saveBackground(DIR, false, fs2),
    (e) => e === renameErr,
  );
  assert.equal(fs2.bytes().toString('utf8'), raw);
  assert.deepEqual(
    fs2.writes().map((o) => o[0]),
    ['writeFile', 'rename', 'unlink'],
  );
});
