const MAX_BODY_BYTES = 8192;
const VERSION_RE = /^(?:\d{1,6}\.\d{1,6}\.\d{1,6}|\d{1,6}\.\d{1,6}\.\d{1,6}\.\d{1,6})$/;
const INSTALLATION_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const COUNTER_FIELDS = ["retrievals", "failures", "cacheHits", "syncs", "visualReads"];
const REPORT_FIELDS = ["schema", "installationId", "day", "version", "platform", ...COUNTER_FIELDS];
const encoder = new TextEncoder();
const decoder = new TextDecoder();

function json(body, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      ...extraHeaders,
    },
  });
}

function secretValue(value) {
  return typeof value === "string" && value.length >= 32;
}

async function hmacHex(secret, value) {
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign("HMAC", key, encoder.encode(value));
  return Array.from(new Uint8Array(signature), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function isUtcDay(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

function addUtcDays(day, amount) {
  const date = new Date(`${day}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + amount);
  return date.toISOString().slice(0, 10);
}

function todayUtc() {
  return new Date().toISOString().slice(0, 10);
}

async function readBoundedJson(request) {
  const length = request.headers.get("content-length");
  if (length !== null && (!/^\d+$/.test(length) || Number(length) > MAX_BODY_BYTES)) {
    return { error: 413 };
  }
  if (!request.body) return { error: 400 };

  const reader = request.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_BODY_BYTES) {
        await reader.cancel();
        return { error: 413 };
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  try {
    return { value: JSON.parse(decoder.decode(bytes)) };
  } catch {
    return { error: 400 };
  }
}

function validateReport(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const keys = Object.keys(value);
  if (keys.length !== REPORT_FIELDS.length || REPORT_FIELDS.some((key) => !Object.hasOwn(value, key))) return false;
  if (value.schema !== 1 || typeof value.installationId !== "string" || !INSTALLATION_ID_RE.test(value.installationId)) return false;
  if (!isUtcDay(value.day) || typeof value.version !== "string" || !VERSION_RE.test(value.version)) return false;
  if (value.platform !== "win32" && value.platform !== "darwin") return false;
  for (const field of COUNTER_FIELDS) {
    if (!Number.isInteger(value[field]) || value[field] < 0 || value[field] > 100000) return false;
  }
  return value.cacheHits <= value.retrievals;
}

async function rateLimit(db, key, now, windowMs, limit) {
  const windowStart = Math.floor(now / windowMs) * windowMs;
  const row = await db
    .prepare(
      `INSERT INTO rate_limits (bucket_key, window_start, count)
       VALUES (?, ?, 1)
       ON CONFLICT(bucket_key) DO UPDATE SET
         window_start = CASE WHEN rate_limits.window_start < ? THEN ? ELSE rate_limits.window_start END,
         count = CASE WHEN rate_limits.window_start < ? THEN 1 ELSE rate_limits.count + 1 END
       RETURNING count`,
    )
    .bind(key, windowStart, windowStart, windowStart, windowStart)
    .first();
  return !!row && row.count <= limit;
}

async function ingest(request, env) {
  if (!env.DB || !secretValue(env.ANALYTICS_HMAC_SECRET)) return json({ error: "service_unavailable" }, 503);

  const now = Date.now();
  const ip = request.headers.get("cf-connecting-ip");
  if (ip) {
    const ipKey = await hmacHex(env.ANALYTICS_HMAC_SECRET, `rate:ip:${ip}`);
    if (!(await rateLimit(env.DB, ipKey, now, 60_000, 60))) return json({ error: "rate_limited" }, 429);
  }

  const parsed = await readBoundedJson(request);
  if (parsed.error) return json({ error: parsed.error === 413 ? "body_too_large" : "invalid_json" }, parsed.error);
  if (!validateReport(parsed.value)) return json({ error: "invalid_report" }, 400);

  const report = parsed.value;
  const today = todayUtc();
  if (report.day > today || report.day < addUtcDays(today, -89)) return json({ error: "day_out_of_range" }, 400);

  const installationKey = await hmacHex(env.ANALYTICS_HMAC_SECRET, `installation:${report.installationId}`);
  const installationRateKey = await hmacHex(env.ANALYTICS_HMAC_SECRET, `rate:installation:${installationKey}`);
  if (!(await rateLimit(env.DB, installationRateKey, now, 86_400_000, 12))) {
    return json({ error: "rate_limited" }, 429);
  }

  const result = await env.DB
    .prepare(
      `INSERT INTO daily_usage
       (installation_key, day, version, platform, retrievals, failures, cache_hits, syncs, visual_reads)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(installation_key, day) DO NOTHING`,
    )
    .bind(
      installationKey,
      report.day,
      report.version,
      report.platform,
      report.retrievals,
      report.failures,
      report.cacheHits,
      report.syncs,
      report.visualReads,
    )
    .run();

  if (result.meta?.changes === 1) return json({ ok: true, duplicate: false }, 202);
  const previous = await env.DB
    .prepare(
      `SELECT version, platform, retrievals, failures, cache_hits, syncs, visual_reads
       FROM daily_usage WHERE installation_key = ? AND day = ?`,
    )
    .bind(installationKey, report.day)
    .first();
  if (
    previous &&
    previous.version === report.version &&
    previous.platform === report.platform &&
    previous.retrievals === report.retrievals &&
    previous.failures === report.failures &&
    previous.cache_hits === report.cacheHits &&
    previous.syncs === report.syncs &&
    previous.visual_reads === report.visualReads
  ) {
    return json({ ok: true, duplicate: true }, 200);
  }
  return json({ error: "daily_report_conflict" }, 409);
}

function adminConfigured(env) {
  return typeof env.ADMIN_USERNAME === "string" && env.ADMIN_USERNAME.length > 0 &&
    typeof env.ADMIN_PASSWORD === "string" && env.ADMIN_PASSWORD.length > 0;
}

async function sha256(value) {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(value)));
}

function sameBytes(left, right) {
  if (left.length !== right.length) return false;
  let difference = 0;
  for (let index = 0; index < left.length; index += 1) difference |= left[index] ^ right[index];
  return difference === 0;
}

async function isAdmin(request, env) {
  if (!adminConfigured(env)) return null;
  const authorization = request.headers.get("authorization") || "";
  const match = /^Basic ([A-Za-z0-9+/]+={0,2})$/i.exec(authorization);
  let suppliedUser = "";
  let suppliedPassword = "";
  if (match) {
    try {
      const decoded = atob(match[1]);
      const separator = decoded.indexOf(":");
      if (separator >= 0) {
        suppliedUser = decoder.decode(Uint8Array.from(decoded.slice(0, separator), (char) => char.charCodeAt(0)));
        suppliedPassword = decoder.decode(Uint8Array.from(decoded.slice(separator + 1), (char) => char.charCodeAt(0)));
      }
    } catch {
      // An invalid Basic header follows the same unauthorized path.
    }
  }
  const [candidate, expected] = await Promise.all([
    sha256(`${suppliedUser}\0${suppliedPassword}`),
    sha256(`${env.ADMIN_USERNAME}\0${env.ADMIN_PASSWORD}`),
  ]);
  return sameBytes(candidate, expected);
}

function unauthorized() {
  return new Response("Authentication required", {
    status: 401,
    headers: {
      "www-authenticate": 'Basic realm="Private Analytics", charset="UTF-8"',
      "cache-control": "no-store",
      "content-type": "text/plain; charset=utf-8",
      "x-content-type-options": "nosniff",
    },
  });
}

function dayTotals() {
  return { retrievals: 0, failures: 0, cacheHits: 0, syncs: 0, visualReads: 0 };
}

async function summary(env) {
  if (!env.DB) return json({ error: "service_unavailable" }, 503);
  const today = todayUtc();
  const endDay = addUtcDays(today, -1);
  const periodStart = addUtcDays(today, -30);
  const weekStart = addUtcDays(today, -7);
  const dailyQuery = `
    WITH RECURSIVE days(day, idx) AS (
      SELECT ? AS day, 0
      UNION ALL
      SELECT DATE(day, '+1 day'), idx + 1 FROM days WHERE idx < 29
    ), daily_counts AS (
      SELECT daily.day,
             COUNT(*) AS daily_active,
             SUM(CASE WHEN EXISTS (
               SELECT 1 FROM daily_usage previous
               WHERE previous.installation_key = daily.installation_key AND previous.day < daily.day
             ) THEN 1 ELSE 0 END) AS returningInstallations,
             SUM(daily.retrievals) AS retrievals,
             SUM(daily.failures) AS failures,
             SUM(daily.cache_hits) AS cache_hits,
             SUM(daily.syncs) AS syncs,
             SUM(daily.visual_reads) AS visual_reads
      FROM daily_usage AS daily
      WHERE daily.day BETWEEN ? AND ?
      GROUP BY daily.day
    )
    SELECT days.day,
           COALESCE(daily_counts.daily_active, 0) AS dailyActive,
           COALESCE(daily_counts.returningInstallations, 0) AS returningInstallations,
           COALESCE(daily_counts.retrievals, 0) AS retrievals,
           COALESCE(daily_counts.failures, 0) AS failures,
           COALESCE(daily_counts.cache_hits, 0) AS cacheHits,
           COALESCE(daily_counts.syncs, 0) AS syncs,
           COALESCE(daily_counts.visual_reads, 0) AS visualReads,
           (SELECT COUNT(DISTINCT recent.installation_key)
            FROM daily_usage AS recent
            WHERE recent.day BETWEEN DATE(days.day, '-6 days') AND days.day) AS weeklyActive
    FROM days LEFT JOIN daily_counts ON daily_counts.day = days.day
    ORDER BY days.day ASC`;
  const [dailyResult, returningResult, platformResult, versionResult] = await Promise.all([
    env.DB.prepare(dailyQuery).bind(periodStart, periodStart, endDay).all(),
    env.DB
      .prepare(
        `SELECT COUNT(DISTINCT recent.installation_key) AS returningWeekly
         FROM daily_usage AS recent
         WHERE recent.day BETWEEN ? AND ?
           AND EXISTS (
             SELECT 1 FROM daily_usage AS previous
             WHERE previous.installation_key = recent.installation_key AND previous.day < ?
           )`,
      )
      .bind(weekStart, endDay, weekStart)
      .first(),
    env.DB
      .prepare("SELECT platform, COUNT(*) AS reports FROM daily_usage WHERE day BETWEEN ? AND ? GROUP BY platform ORDER BY reports DESC")
      .bind(periodStart, endDay)
      .all(),
    env.DB
      .prepare("SELECT version, COUNT(*) AS reports FROM daily_usage WHERE day BETWEEN ? AND ? GROUP BY version ORDER BY reports DESC")
      .bind(periodStart, endDay)
      .all(),
  ]);

  const daily = (dailyResult.results || []).map(({ returningInstallations, ...entry }) => ({ ...entry, returning: returningInstallations }));
  const lastSeven = daily.filter((entry) => entry.day >= weekStart);
  const totals = dayTotals();
  for (const entry of lastSeven) {
    totals.retrievals += entry.retrievals;
    totals.failures += entry.failures;
    totals.cacheHits += entry.cacheHits;
    totals.syncs += entry.syncs;
    totals.visualReads += entry.visualReads;
  }
  const requests = totals.retrievals + totals.failures;
  const latestDay = daily[daily.length - 1] || {};
  return json({
    asOf: endDay,
    periodDays: 30,
    totals: {
      dailyActive: latestDay.dailyActive || 0,
      weeklyActive: latestDay.weeklyActive || 0,
      returningWeekly: returningResult?.returningWeekly || 0,
      ...totals,
      successRate: requests === 0 ? null : (totals.retrievals / requests) * 100,
      cacheHitRate: totals.retrievals === 0 ? null : (totals.cacheHits / totals.retrievals) * 100,
    },
    daily,
    platforms: platformResult.results || [],
    versions: versionResult.results || [],
  });
}
async function privateDashboard(request, env) {
  if (!adminConfigured(env)) return json({ error: "service_unavailable" }, 503);
  if (!(await isAdmin(request, env))) return unauthorized();
  if (!env.ASSETS) return json({ error: "service_unavailable" }, 503);
  const assetUrl = new URL("/index.html", request.url);
  const response = await env.ASSETS.fetch(new Request(assetUrl, { method: "GET" }));
  const headers = new Headers(response.headers);
  headers.set("cache-control", "no-store");
  headers.set("content-security-policy", "default-src 'none'; connect-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'");
  headers.set("referrer-policy", "no-referrer");
  headers.set("x-content-type-options", "nosniff");
  headers.set("x-frame-options", "DENY");
  return new Response(response.body, { status: response.status, headers });
}

async function adminSummary(request, env) {
  if (!adminConfigured(env)) return json({ error: "service_unavailable" }, 503);
  if (!(await isAdmin(request, env))) return unauthorized();
  return summary(env);
}

async function handle(request, env) {
  const url = new URL(request.url);
  if ((url.pathname === "/admin" || url.pathname === "/admin/") && request.method === "GET") {
    return privateDashboard(request, env);
  }
  if (url.pathname === "/v1/admin/summary" && request.method === "GET") return adminSummary(request, env);
  if (url.pathname === "/v1/daily" && request.method === "POST") return ingest(request, env);
  if (url.pathname === "/v1/daily" || url.pathname === "/v1/admin/summary" || url.pathname === "/admin") {
    return json({ error: "method_not_allowed" }, 405, { allow: url.pathname === "/v1/daily" ? "POST" : "GET" });
  }
  return json({ error: "not_found" }, 404);
}

export { addUtcDays, handle, summary, validateReport };

export default {
  fetch(request, env) {
    return handle(request, env);
  },
  scheduled(_controller, env) {
    if (!env.DB) throw new Error("D1 binding DB is missing");
    const cutoff = addUtcDays(todayUtc(), -89);
    return Promise.all([
      env.DB.prepare("DELETE FROM daily_usage WHERE day < ?").bind(cutoff).run(),
      env.DB.prepare("DELETE FROM rate_limits WHERE window_start < ?").bind(Date.now() - 48 * 60 * 60 * 1000).run(),
    ]);
  },
};
