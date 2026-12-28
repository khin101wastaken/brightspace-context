import assert from "node:assert/strict";
import { test } from "node:test";
import worker from "../analytics/worker.js";
import { createAnalyticsFixture } from "./analytics-fixture.js";

const idA = "11111111-1111-4111-8111-111111111111";
const idB = "22222222-2222-4222-8222-222222222222";
const version = "0.10.1.4";
const today = () => new Date().toISOString().slice(0, 10);
const dayOffset = (offset) => {
  const date = new Date(`${today()}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + offset);
  return date.toISOString().slice(0, 10);
};
const report = (installationId, day = dayOffset(-1), overrides = {}) => ({
  schema: 1,
  installationId,
  day,
  version,
  platform: "win32",
  retrievals: 8,
  failures: 1,
  cacheHits: 3,
  syncs: 1,
  visualReads: 2,
  ...overrides,
});
const request = (path, { method = "GET", body, headers = {} } = {}) =>
  new Request(`https://analytics.example${path}`, {
    method,
    headers: { "cf-connecting-ip": "198.51.100.4", ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
const post = (env, value) => worker.fetch(request("/v1/daily", { method: "POST", body: value }), env);
const basicAuth = (username, password) => `Basic ${Buffer.from(`${username}:${password}`).toString("base64")}`;


test("daily ingestion enforces the allowlist, pseudonymizes IDs, and is idempotent", async () => {
  const fixture = createAnalyticsFixture();
  try {
    const payload = report(idA);
    const first = await post(fixture.env, payload);
    assert.equal(first.status, 202);
    assert.deepEqual(await first.json(), { ok: true, duplicate: false });

    const retry = await post(fixture.env, payload);
    assert.equal(retry.status, 200);
    assert.deepEqual(await retry.json(), { ok: true, duplicate: true });

    const conflict = await post(fixture.env, { ...payload, retrievals: 9 });
    assert.equal(conflict.status, 409);
    assert.deepEqual(await conflict.json(), { error: "daily_report_conflict" });

    const row = fixture.database.prepare("SELECT installation_key FROM daily_usage").get();
    assert.ok(row.installation_key);
    assert.notEqual(row.installation_key, idA);
    assert.equal(fixture.database.prepare("SELECT COUNT(*) AS count FROM daily_usage WHERE installation_key = ?").get(idA).count, 0);
    assert.equal(fixture.database.prepare("SELECT COUNT(*) AS count FROM daily_usage").get().count, 1);
  } finally {
    fixture.close();
  }
});


test("ingestion rejects extra fields, bad types, oversized bodies, and missing HMAC secrets", async () => {
  const fixture = createAnalyticsFixture();
  try {
    assert.equal((await post(fixture.env, { ...report(idA), debug: true })).status, 400);
    assert.equal((await post(fixture.env, report(42))).status, 400);
    assert.equal((await post(fixture.env, report(idA, dayOffset(-1), { version: 0.1 }))).status, 400);
    assert.equal((await post(fixture.env, report(idA, dayOffset(-1), { cacheHits: 9 }))).status, 400);


    const oversized = new Request("https://analytics.example/v1/daily", {
      method: "POST",
      headers: { "cf-connecting-ip": "198.51.100.5", "content-type": "application/json" },
      body: `{"payload":"${"x".repeat(9000)}"}`,
    });
    const oversizedResponse = await worker.fetch(oversized, fixture.env);
    assert.equal(oversizedResponse.status, 413);

    const noSecretEnv = { ...fixture.env, ANALYTICS_HMAC_SECRET: "" };
    assert.equal((await post(noSecretEnv, report(idA))).status, 503);
    assert.equal(fixture.database.prepare("SELECT COUNT(*) AS count FROM daily_usage").get().count, 0);

  } finally {
    fixture.close();
  }
});


test("private dashboard and API require Basic auth and expose aggregate completed-day metrics", async () => {
  const fixture = createAnalyticsFixture();
  try {
    const older = report(idA, dayOffset(-10), { retrievals: 2, failures: 1, cacheHits: 1 });
    const yesterdayA = report(idA, dayOffset(-1), { retrievals: 10, failures: 2, cacheHits: 4, syncs: 1, visualReads: 3 });
    const yesterdayB = report(idB, dayOffset(-1), { platform: "darwin", version: "0.10.2", retrievals: 5, failures: 1, cacheHits: 2, syncs: 0, visualReads: 1 });
    const todayReport = report(idB, today(), { retrievals: 500, failures: 50 });
    for (const item of [older, yesterdayA, yesterdayB, todayReport]) assert.ok([200, 202].includes((await post(fixture.env, item)).status));

    const unauthenticatedDashboard = await worker.fetch(request("/admin"), fixture.env);
    assert.equal(unauthenticatedDashboard.status, 401);
    assert.equal((await worker.fetch(request("/index.html"), fixture.env)).status, 404);
    assert.match(unauthenticatedDashboard.headers.get("www-authenticate"), /^Basic/);
    assert.equal((await worker.fetch(request("/v1/admin/summary"), fixture.env)).status, 401);

    const missingAdmin = { ...fixture.env, ADMIN_PASSWORD: "" };
    assert.equal((await worker.fetch(request("/admin"), missingAdmin)).status, 503);

    const headers = { authorization: basicAuth(fixture.env.ADMIN_USERNAME, fixture.env.ADMIN_PASSWORD) };
    const dashboard = await worker.fetch(request("/admin", { headers }), fixture.env);
    assert.equal(dashboard.status, 200);
    assert.match(dashboard.headers.get("content-security-policy"), /frame-ancestors 'none'/);
    const dashboardHtml = await dashboard.text();
    assert.match(dashboardHtml, /Brightspace Context/);
    assert.match(dashboardHtml, /Semester syncs/);
    assert.match(dashboardHtml, /Cache hits/);

    const summaryResponse = await worker.fetch(request("/v1/admin/summary", { headers }), fixture.env);
    assert.equal(summaryResponse.status, 200);
    const serialized = await summaryResponse.text();
    assert.equal(serialized.includes(idA), false);
    assert.equal(serialized.includes(idB), false);
    const result = JSON.parse(serialized);
    assert.equal(result.asOf, dayOffset(-1));
    assert.equal(result.daily.length, 30);
    assert.equal(result.daily.at(-1).dailyActive, 2);
    assert.equal(result.daily.at(-1).weeklyActive, 2);
    assert.equal(result.totals.dailyActive, 2);
    assert.equal(result.totals.weeklyActive, 2);
    assert.equal(result.totals.returningWeekly, 1);
    assert.equal(result.totals.retrievals, 15);
    assert.equal(result.totals.failures, 3);
    assert.equal(result.totals.cacheHits, 6);
    assert.equal(result.totals.successRate, (15 / 18) * 100);
    assert.deepEqual(result.platforms.map((item) => item.platform).sort(), ["darwin", "win32"]);
    assert.deepEqual(result.versions.map((item) => item.version).sort(), ["0.10.1.4", "0.10.2"]);
    assert.equal(result.daily.some((item) => item.day === today()), false);
  } finally {
    fixture.close();
  }
});


test("scheduled cleanup removes reports older than 90 days and stale rate buckets", async () => {
  const fixture = createAnalyticsFixture();
  try {
    fixture.database
      .prepare("INSERT INTO daily_usage VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run("old-pseudonym", dayOffset(-90), version, "win32", 1, 0, 0, 0, 0);
    fixture.database.prepare("INSERT INTO rate_limits VALUES (?, ?, ?)").run("old-rate-key", Date.now() - 49 * 60 * 60 * 1000, 1);
    await worker.scheduled({}, fixture.env);
    assert.equal(fixture.database.prepare("SELECT COUNT(*) AS count FROM daily_usage").get().count, 0);

    assert.equal(fixture.database.prepare("SELECT COUNT(*) AS count FROM rate_limits").get().count, 0);
  } finally {
    fixture.close();
  }
});
