import { spawn, execFile } from 'node:child_process';
import { createInterface } from 'node:readline';
import { promisify } from 'node:util';

export function codexWindows(data) {
  const bucket = data.rateLimitsByLimitId?.codex ?? data.rateLimits;
  const result = {};
  for (const w of [bucket?.primary, bucket?.secondary]) {
    if (!Number.isFinite(w?.usedPercent) || !Number.isFinite(w.resetsAt)) continue;
    result[w.windowDurationMins] = { remaining: 100 - w.usedPercent, reset: w.resetsAt };
  }
  return result;
}

export function geminiWindows(data) {
  const group = data.command?.data?.groups?.find((g) => g.name === 'Gemini Models');
  const result = {};
  for (const b of group?.buckets ?? []) {
    const minutes = { '5h': 300, weekly: 10080 }[b.window];
    const reset = Date.parse(b.reset_time) / 1000;
    if (minutes && Number.isFinite(reset) && Number.isFinite(b.remaining_fraction))
      result[minutes] = { remaining: b.remaining_fraction * 100, reset };
  }
  return result;
}

// Use the signed-in CLI's local JSON-RPC endpoint without starting a conversation.
function readCodex() {
  return new Promise((resolve, reject) => {
    const child = spawn('codex', ['app-server'], {
      stdio: ['pipe', 'pipe', 'ignore'],
      windowsHide: true,
    });
    const timeout = setTimeout(() => finish(), 20000);
    let done = false;
    function finish(value) {
      if (done) return;
      done = true;
      clearTimeout(timeout);
      child.stdin.end();
      child.kill();
      if (value) resolve(value);
      else reject(new Error('Codex quota unavailable'));
    }
    const send = (id, method, params) =>
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    child.on('error', () => finish());
    child.stdin.on('error', () => finish());
    child.once('close', () => finish());
    createInterface({ input: child.stdout }).on('line', (line) => {
      try {
        const msg = JSON.parse(line);
        if (msg.error) return finish();
        if (msg.id === 1) {
          send(undefined, 'initialized');
          send(2, 'account/rateLimits/read', {});
        }
        if (msg.id === 2) finish(codexWindows(msg.result));
      } catch {
        finish();
      }
    });
    send(1, 'initialize', { clientInfo: { name: 'helium_runner', version: '1.0' } });
  });
}

export async function snapshot() {
  const [codex, gemini] = await Promise.all([
    readCodex().catch(() => null),
    promisify(execFile)('agy', ['usage', '--json'], { timeout: 20000, windowsHide: true })
      .then(({ stdout }) => geminiWindows(JSON.parse(stdout)))
      .catch(() => null),
  ]);
  return { at: new Date().toISOString(), codex, gemini };
}

export function changes(before, after) {
  const result = {};
  for (const source of ['codex', 'gemini']) {
    result[source] = {};
    for (const minutes of [300, 10080]) {
      const a = before[source]?.[minutes],
        b = after[source]?.[minutes];
      result[source][minutes] =
        !a || !b
          ? 'unavailable'
          : a.reset !== b.reset
            ? 'window changed'
            : Number((a.remaining - b.remaining).toFixed(4));
    }
  }
  return result;
}
