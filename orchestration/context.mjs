import { createReadStream, globSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { changes } from './usage.mjs';

// Project only counters. Never persist a log line, thread ID, path or message.
export async function turnSamples(lines, cutoff) {
  let last, turn;
  for await (const line of lines) {
    if (!line.includes('"token_count"') && !line.includes('"task_started"')) continue;
    let event;
    try { event = JSON.parse(line); } catch { continue; }
    const p = event?.payload;
    const time = Date.parse(event?.timestamp);
    if (event?.type !== 'event_msg' || !Number.isFinite(time) || time > cutoff) continue;
    const at = new Date(time).toISOString();
    if (p?.type === 'task_started') {
      turn = { started: at, previous: last };
      last = undefined;
      continue;
    }
    if (p?.type !== 'token_count') continue;
    const usage = p.info?.last_token_usage;
    if (turn && !turn.input && usage) {
      const { input_tokens: total, cached_input_tokens: cached } = usage;
      if (Number.isSafeInteger(total) && total >= 0) {
        turn.input = { at, total };
        if (Number.isSafeInteger(cached) && cached >= 0 && cached <= total)
          Object.assign(turn.input, { cached, uncached: total - cached });
      }
    }
    const limits = p.rate_limits;
    if (limits?.limit_id !== 'codex') continue;
    const codex = {};
    for (const w of [limits.primary, limits.secondary]) {
      if (![300, 10080].includes(w?.window_minutes) || !Number.isFinite(w.used_percent) ||
          w.used_percent < 0 || w.used_percent > 100 || !Number.isSafeInteger(w.resets_at)) continue;
      codex[w.window_minutes] = { remaining: 100 - w.used_percent, reset: w.resets_at };
    }
    if (!Object.keys(codex).length) continue;
    last = { at, codex };
    if (turn) turn.first ??= last;
  }
  return turn ?? { unavailable: 'no-turn' };
}

export async function currentTurn(at) {
  const id = process.env.CODEX_THREAD_ID;
  if (!/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id ?? ''))
    return { unavailable: 'no-thread' };
  try {
    const cwd = join(process.env.CODEX_HOME || join(homedir(), '.codex'), 'sessions');
    const files = globSync(`????/??/??/rollout-*-${id}.jsonl`, { cwd });
    if (files.length !== 1) return { unavailable: 'no-unique-log' };
    const input = createReadStream(join(cwd, files[0]));
    try {
      return await turnSamples(createInterface({ input, crlfDelay: Infinity }), Date.parse(at));
    } finally { input.destroy(); }
  } catch { return { unavailable: 'log-unreadable' }; }
}

export function contextReport(turn, before, after) {
  const delta = (a, b) => changes(a ?? {}, b ?? {}).codex;
  return {
    ...turn,
    previousToFirst: delta(turn.previous, turn.first),
    firstToBegin: turn.first?.at > before.at ? 'first sample after begin' : delta(turn.first, before),
    previousToBegin: delta(turn.previous, before),
    previousToEnd: delta(turn.previous, after),
  };
}
