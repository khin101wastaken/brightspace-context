const WINDOW_MS = 18_000_000;
const DRIFT_MS = 60_000;
const ISO_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(Z|[+-](\d{2}):(\d{2}))$/;
const RULES = [
  ['access-denied', /\b(?:eperm|eacces)\b|\b(?:permission|access)[\s_-]+(?:is )?denied\b/i],
  ['cli-missing', /\benoent\b/i],
  ['timeout', /\betimedout\b/i],
  ['auth', /\b(?:sign[\s_-]*in|unauthorized)\b/i],
  ['network', /\b(?:connection|network|dns|econnrefused|econnreset|enotfound|eai_again)\b/i],
  ['invalid-response', /\bsyntaxerror\b/i],
];

const str = (v) => (typeof v === 'string' ? v : '');
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

function parseIsoMs(value) {
  const m = typeof value === 'string' ? ISO_RE.exec(value) : null;
  if (!m) return null;
  const [y, mo, d, h, mi, s] = m.slice(1, 7).map(Number);
  if (m[8] !== undefined && (Number(m[8]) > 23 || Number(m[9]) > 59)) return null;
  const c = new Date(Date.UTC(y, mo - 1, d, h, mi, s));
  if (c.getUTCFullYear() !== y || c.getUTCMonth() !== mo - 1 || c.getUTCDate() !== d) return null;
  if (c.getUTCHours() !== h || c.getUTCMinutes() !== mi || c.getUTCSeconds() !== s) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

function parseSample(sample) {
  if (!sample || typeof sample !== 'object' || Array.isArray(sample)) return null;
  const atMs = parseIsoMs(sample.at);
  const reset = num(sample.reset);
  const remaining = num(sample.remaining);
  return atMs !== null && reset !== null && remaining !== null ? { atMs, resetMs: reset * 1000, remaining } : null;
}

export function classifyFailure(error, stderr = '') {
  const err = error && typeof error === 'object' ? error : {};
  const text = `${str(err.code)}\n${str(err.name)}\n${str(err.message)}\n${str(stderr)}`;
  for (const [label, pattern] of RULES) {
    if ((label === 'timeout' && err.killed === true) || pattern.test(text)) return label;
  }
  return 'unknown';
}

export function idleReset(prev, next) {
  const a = parseSample(prev);
  const b = parseSample(next);
  if (!a || !b || a.remaining !== 100 || b.remaining !== 100) return false;
  const gap = b.atMs - a.atMs;
  if (gap <= 0 || gap >= WINDOW_MS || b.resetMs <= a.resetMs || a.resetMs <= b.atMs) return false;
  return Math.abs(a.resetMs - (a.atMs + WINDOW_MS)) <= DRIFT_MS &&
    Math.abs(b.resetMs - (b.atMs + WINDOW_MS)) <= DRIFT_MS;
}
