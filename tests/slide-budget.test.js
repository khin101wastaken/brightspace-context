import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import test from 'node:test';
import {runDocumentWorker} from '../companion/document-worker.js';

const IMAGE_WORKER = new URL('../companion/document-image-worker.js', import.meta.url);
const TEXT_WORKER = new URL('../companion/document-text-worker.js', import.meta.url);
const BYTES = new Uint8Array([1, 2, 3]);

function makeWorkerClass() {
  const created = [];
  class FakeWorker extends EventEmitter {
    constructor(url, init) {
      super();
      Object.assign(this, {url, init, terminated: 0});
      this.stdout = {resumed: false, resume() { this.resumed = true; }};
      this.stderr = {resumed: false, resume() { this.resumed = true; }};
      created.push(this);
    }
    terminate() { this.terminated++; return Promise.resolve(0); }
  }
  return {WorkerClass: FakeWorker, created};
}

test('uses 384 MiB only for exact image worker URL and pptx extension', async () => {
  const {WorkerClass, created} = makeWorkerClass();
  const cases = [
    [IMAGE_WORKER, {extension: 'pptx', page: 1}, 384],
    [IMAGE_WORKER, {extension: 'pdf', page: 1}, 192],
    [TEXT_WORKER, {extension: 'pptx'}, 192],
    [TEXT_WORKER, {extension: 'pdf'}, 192],
    [new URL(IMAGE_WORKER.href + '?v=1'), {extension: 'pptx'}, 192],
    [new URL(IMAGE_WORKER.href + '#top'), {extension: 'pptx'}, 192],
    [new URL('../companion/other/document-image-worker.js', import.meta.url), {extension: 'pptx'}, 192],
    [IMAGE_WORKER.href, {extension: 'pptx'}, 192],
    [{href: IMAGE_WORKER.href}, {extension: 'pptx'}, 192],
    [IMAGE_WORKER, undefined, 192],
    [IMAGE_WORKER, {}, 192],
    [IMAGE_WORKER, {extension: 'PPTX'}, 192],
    [IMAGE_WORKER, {extension: 'docx'}, 192],
  ];
  for (const [url, options, expectedMb] of cases) {
    const promise = runDocumentWorker(url, 'Reader', BYTES, options, {WorkerClass});
    const worker = created.at(-1);
    assert.equal(worker.url, url);
    assert.equal(worker.init.resourceLimits.maxOldGenerationSizeMb, expectedMb);
    assert.equal(worker.init.stdout, true);
    assert.equal(worker.init.stderr, true);
    assert.equal(worker.init.transferList.length, 1);
    assert.equal(worker.init.transferList[0], worker.init.workerData.bytes.buffer);
    assert.equal(worker.stdout.resumed, true);
    assert.equal(worker.stderr.resumed, true);
    worker.emit('message', {result: 'ok'});
    assert.equal(await promise, 'ok');
    assert.equal(worker.terminated, 1);
  }
});

test('distinguishes OOM and generic worker errors without leaking details', async () => {
  const {WorkerClass, created} = makeWorkerClass();
  const runError = err => {
    const promise = runDocumentWorker(IMAGE_WORKER, 'Slide reader', BYTES, {extension: 'pptx'}, {WorkerClass});
    created.at(-1).emit('error', err);
    return promise.then(() => { assert.fail('expected rejection'); }, e => e.message);
  };
  const oomMsg = await runError(Object.assign(new Error('SECRET_OOM_TEXT'), {code: 'ERR_WORKER_OUT_OF_MEMORY', stack: 'SECRET_OOM_STACK'}));
  const genericMsg = await runError(Object.assign(new Error('SECRET_ERR_TEXT'), {code: 'ERR_CUSTOM_CODE', stack: 'SECRET_ERR_STACK'}));
  const bareMsg = await runError(new Error('SECRET_BARE_TEXT'));
  assert.notEqual(oomMsg, genericMsg);
  assert.match(oomMsg, /memory budget/i);
  assert.match(oomMsg, /original remains cached/i);
  assert.match(genericMsg, /stopped/i);
  assert.doesNotMatch(genericMsg, /memory budget/i);
  assert.match(genericMsg, /original remains cached/i);
  assert.equal(bareMsg, genericMsg);
  for (const leaked of ['ERR_WORKER_OUT_OF_MEMORY', 'SECRET_OOM_TEXT', 'SECRET_OOM_STACK',
    'ERR_CUSTOM_CODE', 'SECRET_ERR_TEXT', 'SECRET_ERR_STACK', 'SECRET_BARE_TEXT']) {
    assert.equal(oomMsg.includes(leaked), false);
    assert.equal(genericMsg.includes(leaked), false);
  }
});

test('terminates once and releases slots on message, error, exit, timeout, and abort', async () => {
  const {WorkerClass, created} = makeWorkerClass();
  const paths = [
    ['message', async (w, p) => { w.emit('message', {result: 42}); assert.equal(await p, 42); }],
    ['error', async (w, p) => { w.emit('error', Object.assign(new Error('raw'), {code: 'ERR_WORKER_OUT_OF_MEMORY'})); await assert.rejects(p, /memory budget/i); }],
    ['exit', async (w, p) => { w.emit('exit', 1); await assert.rejects(p, /exited without a result/i); }],
    ['timeout', (_w, p) => assert.rejects(p, /time budget/i)],
    ['abort', (_w, p, ac) => { ac.abort(); return assert.rejects(p, /cancelled/i); }],
  ];
  for (const [name, settle] of paths) {
    const ac = new AbortController();
    const p1 = runDocumentWorker(IMAGE_WORKER, 'Reader', BYTES, {extension: 'pptx'}, {
      WorkerClass, signal: ac.signal, timeoutMs: name === 'timeout' ? 10 : 5000,
    });
    const w1 = created.at(-1);
    const p2 = runDocumentWorker(IMAGE_WORKER, 'Reader', BYTES, {extension: 'pdf'}, {WorkerClass});
    const w2 = created.at(-1);
    assert.throws(() => runDocumentWorker(IMAGE_WORKER, 'Reader', BYTES, {}, {WorkerClass}), /busy/i);
    await settle(w1, p1, ac);
    w1.emit('message', {result: 'late'});
    if (name !== 'error') w1.emit('error', new Error('late'));
    w1.emit('exit', 1);
    assert.equal(w1.terminated, 1);
    const p3 = runDocumentWorker(IMAGE_WORKER, 'Reader', BYTES, {}, {WorkerClass});
    const w3 = created.at(-1);
    assert.throws(() => runDocumentWorker(IMAGE_WORKER, 'Reader', BYTES, {}, {WorkerClass}), /busy/i);
    w2.emit('message', {result: 'ok2'});
    w3.emit('message', {result: 'ok3'});
    await Promise.all([p2, p3]);
    assert.equal(w2.terminated, 1);
    assert.equal(w3.terminated, 1);
  }
});
