import { spawn, execFile } from 'node:child_process';
import { createInterface } from 'node:readline';
import { promisify } from 'node:util';
import { classifyFailure, idleReset } from './quota-signals.mjs';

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
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let stderr = '';
    child.stderr.on('data', (chunk) => { stderr = (stderr + chunk).slice(-4096); });
    const timeout = setTimeout(() => finish(null, { code: 'ETIMEDOUT' }), 20000);
    let done = false;
    function finish(value, error) {
      if (done) return;
      done = true;
      clearTimeout(timeout);
      child.stdin.end();
      child.kill();
      if (value) resolve(value);
      else reject({ code: error?.code, message: error?.message, name: error?.name, stderr });
    }
    const send = (id, method, params) =>
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    child.on('error', (error) => finish(null, error));
    child.stdin.on('error', (error) => finish(null, error));
    child.once('close', () => finish());
    createInterface({ input: child.stdout }).on('line', (line) => {
      try {
        const msg = JSON.parse(line);
        if (msg.error) return finish(null, msg.error);
        if (msg.id === 1) {
          send(undefined, 'initialized');
          send(2, 'account/rateLimits/read', {});
        }
        if (msg.id === 2) finish(codexWindows(msg.result ?? {}));
      } catch (error) {
        finish(null, error);
      }
    });
    send(1, 'initialize', { clientInfo: { name: 'helium_runner', version: '1.0' } });
  });
}

async function readGemini() {
  const { stdout } = await promisify(execFile)('agy', ['usage', '--json'], {
    timeout: 20000, windowsHide: true,
  });
  return geminiWindows(JSON.parse(stdout) ?? {});
}

function valid(w) {
  return Number.isFinite(w?.remaining) && w.remaining >= 0 && w.remaining <= 100 &&
    Number.isFinite(w.reset) && w.reset > 0;
}

export async function snapshot(readers = { codex: readCodex, gemini: readGemini }, mode = 'both') {
  if (!['both', 'gemini', 'codex'].includes(mode)) throw Error('Invalid meter mode');
  const errors = {};
  async function read(provider) {
    if (mode !== 'both' && mode !== provider) return null;
    try {
      const windows = await readers[provider]();
      const result = {};
      for (const minutes of [300, 10080]) {
        if (valid(windows?.[minutes])) result[minutes] = windows[minutes];
        else errors[provider] = 'invalid-response';
      }
      return Object.keys(result).length ? result : null;
    } catch (error) {
      errors[provider] = classifyFailure(error, error?.stderr);
      return null;
    }
  }
  const [codex, gemini] = await Promise.all([read('codex'), read('gemini')]);
  const result = { at: new Date().toISOString(), codex, gemini };
  if (mode !== 'both') result.disabled = [mode === 'gemini' ? 'codex' : 'gemini'];
  if (Object.keys(errors).length) {
    result.errors = errors;
    if (process.env.CODEX_SANDBOX_NETWORK_DISABLED === '1' || process.env.CODEX_WINDOWS_SANDBOX_PACKAGE_FAMILY)
      result.hint = 'Sandbox detected. Check approved CLI access before retrying quota queries.';
  }
  return result;
}

export function changes(before, after) {
  const result = {};
  for (const source of ['codex', 'gemini']) {
    result[source] = {};
    for (const minutes of [300, 10080]) {
      const a = before[source]?.[minutes],
        b = after[source]?.[minutes];
      let value = 'unavailable';
      if (before.disabled?.includes(source) || after.disabled?.includes(source)) {
        value = 'disabled';
      } else if (Number.isFinite(a?.reset) && Number.isFinite(b?.reset) && a.reset !== b.reset) {
        const idle = source === 'gemini' && minutes === 300 &&
          idleReset({ ...a, at: before.at }, { ...b, at: after.at });
        value = idle ? 0 : 'window changed';
      } else if (valid(a) && valid(b)) {
        value = Number((a.remaining - b.remaining).toFixed(4));
      }
      result[source][minutes] = value;
    }
  }
  return result;
}
