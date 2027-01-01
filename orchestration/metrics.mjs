import fs from 'node:fs';
import path from 'node:path';

// Only mission-level samples enter these comparisons. Never add the enclosing
// session, worker, repair or specialist deltas to a mission delta.
export function distribution(values) {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  const n = sorted.length;
  const median = n ? (sorted[Math.floor((n - 1) / 2)] + sorted[Math.floor(n / 2)]) / 2 : null;
  return { n, missing: values.length - n, median };
}
export function metrics(records) {
  const result = {};
  for (const route of ['solo', 'lead']) {
    const all = records.filter((c) => c.identity.route === route);
    const done = all.filter((c) => ['integrated', 'blocked', 'rejected'].includes(c.state));
    const accepted = done.filter((c) => c.state === 'integrated');
    const minutes = done.map((c) => c.humanMinutes);
    const totalTime = minutes.every(Number.isFinite) ? minutes.reduce((a, b) => a + b, 0) : null;
    const quota = {};
    for (const provider of ['gemini', 'codex']) {
      quota[provider] = {};
      for (const w of [300, 10080]) {
        const values = done.map((c) => c.points?.[provider]?.[w]);
        const stats = distribution(values);
        const valid = values.every((v) => Number.isFinite(v) && v >= 0);
        const sum = values.reduce((total, v) => (Number.isFinite(v) ? total + v : total), 0);
        quota[provider][w] = {
          ...stats,
          disabled: values.filter((v) => v === 'disabled').length,
          reset: values.filter((v) => v === 'window changed').length,
          negative: values.filter((v) => v < 0).length,
          pointsPerIntegrated:
            valid && accepted.length ? Number((sum / accepted.length).toFixed(4)) : null,
        };
      }
    }
    result[route] = {
      missions: all.length,
      pending: all.length - done.length,
      integrated: accepted.length,
      reportedRework: accepted.filter((c) => c.reworkAt).length,
      reworkWithinWeek: accepted.filter(
        (c) => c.reworkAt && Date.parse(c.reworkAt) - Date.parse(c.integratedAt) <= 7 * 86400000,
      ).length,
      firstPass: accepted.filter((c) => !c.repairAttempted).length,
      blocked: done.filter((c) => c.state === 'blocked').length,
      rejected: done.filter((c) => c.state === 'rejected').length,
      acceptedPerHumanHour: totalTime
        ? Number(((60 * accepted.length) / totalTime).toFixed(3))
        : null,
      humanMinutes: distribution(minutes),
      modelMs: distribution(done.map((c) => c.modelMs)),
      elapsedMs: distribution(
        accepted.map((c) => Date.parse(c.integratedAt) - Date.parse(c.created)),
      ),
      workerTokens: distribution(
        done.map((c) =>
          c.workerTokens?.length && c.workerTokens.every(Number.isFinite)
            ? c.workerTokens.reduce((a, b) => a + b, 0)
            : null,
        ),
      ),
      quota,
    };
  }
  return result;
}

// Reproduce the historical comparison without copying prompts or reporting identifiers.
// A session must enclose exactly one complete High implementation mission, and
// no other final session may overlap. Pair before subtracting, window by window.
export function history(cache) {
  const finals = [],
    leads = [],
    batches = new Map();
  let unreadable = 0;
  function collect(file, keep) {
    if (!fs.existsSync(file)) return;
    try {
      const stat = fs.lstatSync(file);
      if (!stat.isFile() || stat.size > 4000000) throw Error('Unexpected report');
      keep(JSON.parse(fs.readFileSync(file, 'utf8')));
    } catch {
      unreadable++;
    }
  }
  for (const entry of fs.existsSync(cache) ? fs.readdirSync(cache, { withFileTypes: true }) : []) {
    const file = path.join(cache, entry.name);
    if (entry.isFile() && entry.name.endsWith('.final.json'))
      collect(file, (s) => finals.push({ before: s.before, after: s.after, points: s.points }));
    if (!entry.isDirectory() || !/^[a-f0-9-]{36}$/.test(entry.name)) continue;
    collect(path.join(file, 'lead.json'), (l) =>
      leads.push({
        before: l.before,
        after: l.finished,
        points: l.total,
        batch: l.batch,
        route: l.identity?.route,
        reviewed: Boolean(l.specialist),
      }),
    );
    collect(path.join(file, 'report.json'), (b) => batches.set(b.id, b.model));
  }
  const high = leads.filter(
    (l) => l.route !== 'solo' && batches.get(l.batch) === 'gemini-helium-high' && l.after?.at,
  );
  const pairs = [];
  for (const s of finals) {
    if (
      !s.before?.at ||
      !s.after?.at ||
      s.before.at >= s.after.at ||
      finals.some((t) => t !== s && t.before?.at < s.after.at && t.after?.at > s.before.at)
    )
      continue;
    const matches = high.filter(
      (l) => s.before.at <= l.before?.at && l.before.at <= l.after.at && l.after.at <= s.after.at,
    );
    if (matches.length === 1) pairs.push([s, matches[0]]);
  }
  const windows = {};
  for (const w of [300, 10080]) {
    const values = [];
    for (const [s, l] of pairs) {
      const resets = [s.before, l.before, l.after, s.after].map((p) => p.codex?.[w]?.reset);
      const outer = s.points?.codex?.[w],
        inside = l.points?.codex?.[w];
      if (
        !Number.isFinite(resets[0]) ||
        new Set(resets).size !== 1 ||
        !Number.isFinite(outer) ||
        !Number.isFinite(inside)
      )
        continue;
      values.push({ outer, inside });
    }
    const outer = values.reduce((n, v) => n + v.outer, 0);
    const inside = values.reduce((n, v) => n + v.inside, 0);
    windows[w] = {
      comparable: values.length,
      outer,
      inside,
      outside: outer - inside,
      medianOutside: distribution(values.map((v) => v.outer - v.inside)).median,
    };
  }
  return {
    sessions: finals.length,
    highLeadMissions: high.length,
    pairs: pairs.length,
    pairsWithSpecialist: pairs.filter(([, l]) => l.reviewed).length,
    unreadable,
    codexAccountPoints: windows,
    warning: 'Overlapping intervals are not additive. Outside movement is not estimated savings.',
  };
}
