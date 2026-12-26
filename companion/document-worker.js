import {Worker} from 'node:worker_threads';

// Keep CPU-heavy document readers off MCP's event loop. Their output streams must
// never mix with the protocol on stdout. Limit the two kinds of work together.
let active = 0;
export function runDocumentWorker(url, label, bytes, options, {
  signal, timeoutMs = 20000, WorkerClass = Worker,
} = {}) {
  signal?.throwIfAborted();
  if (active >= 2) throw new Error('Document reader is busy. Retry after the current reading finishes.');
  return new Promise((resolve, reject) => {
    const input = new Uint8Array(bytes);
    const worker = new WorkerClass(url, {
      workerData: {bytes: input, options},
      transferList: [input.buffer],
      resourceLimits: {maxOldGenerationSizeMb: 192},
      stdout: true, stderr: true,
    });
    active++;
    worker.stdout?.resume();
    worker.stderr?.resume();
    let finished = false;
    const done = (error, result) => {
      if (finished) return;
      finished = true;
      active--;
      clearTimeout(timer);
      signal?.removeEventListener('abort', cancel);
      void worker.terminate();
      if (error) reject(error);
      else resolve(result);
    };
    const cancel = () => done(new Error(label + ' cancelled.'));
    const timer = setTimeout(() => done(new Error(label + ' exceeded its time budget. The original remains cached.')), timeoutMs);
    signal?.addEventListener('abort', cancel, {once: true});
    worker.once('message', message => done(message.error ? new Error(message.error) : null, message.result));
    worker.once('error', () => done(new Error(label + ' stopped or exceeded its memory budget. The original remains cached.')));
    worker.once('exit', () => done(new Error(label + ' exited without a result. The original remains cached.')));
  });
}
