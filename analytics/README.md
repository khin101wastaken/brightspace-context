# Private analytics Worker

This folder contains the Cloudflare Worker, D1 schema, and private read-only dashboard for opt-in daily aggregate reports. The Worker stores a keyed HMAC of each installation ID and, when available, the Cloudflare client IP for rate limiting. It does not store raw installation IDs, raw IP addresses, or request bodies. The dashboard API returns only aggregated counts and dates.

## Companion configuration

The desktop companion starts with reporting off. On Windows and macOS, users can enable daily usage reports in the local dashboard. Only days with recorded activity are eligible for submission after the UTC day ends. Turning reporting off clears the local installation ID and queued reports. The Worker retains reports already received for up to 90 days.

The companion uses the shared collector at `https://brightspace-context-analytics.brightspace-catalog-prototype.workers.dev/v1/daily` when `BRIGHTSPACE_ANALYTICS_URL` is unset. To use another collector, set the variable to its full HTTPS URL ending in `/v1/daily` before launching the companion. An explicitly empty value disables reporting. Changing the destination requires fresh consent.

[Private analytics dashboard](https://brightspace-context-analytics.brightspace-catalog-prototype.workers.dev/admin)

## Local setup

1. Install Wrangler in your local tool environment if it is not already available; it is intentionally not a project dependency.
2. Copy `analytics/wrangler.toml.example` to `analytics/wrangler.toml` and replace the D1 ID with a local placeholder value such as `00000000-0000-0000-0000-000000000000`.
3. Create `analytics/.dev.vars` with local-only values:

   ```text
   ANALYTICS_HMAC_SECRET=replace-with-a-random-string-at-least-32-characters
   ADMIN_USERNAME=local-admin
   ADMIN_PASSWORD=replace-with-a-long-local-password
   ```

4. Start the local Worker from the repository root:

   ```sh
   npx wrangler dev --config analytics/wrangler.toml
   ```

Wrangler creates the local D1 database from the configured binding. Apply the schema locally with:

```sh
npx wrangler d1 execute brightspace-context-analytics --local --file=analytics/schema.sql --config analytics/wrangler.toml
```

Open the local `/admin` route. The browser requests Basic authentication. Keep `.dev.vars` and `wrangler.toml` local.

## D1 and deployment setup

Run the commands from the repository root with Wrangler authenticated to the target Cloudflare account. The example config enables a `workers.dev` endpoint and schedules cleanup at 03:17 UTC daily.

1. Copy the example config to `analytics/wrangler.toml` and create the D1 database. For an existing deployment, reuse its database ID and skip creation.

   ```sh
   npx wrangler d1 create brightspace-context-analytics
   ```

2. Put the returned database ID in `analytics/wrangler.toml`, then create the remote schema:

   ```sh
   npx wrangler d1 execute brightspace-context-analytics --remote --file=analytics/schema.sql --config analytics/wrangler.toml
   ```

3. Set three secrets. Generate a fresh random HMAC secret with at least 32 characters and choose a strong dashboard password:

   ```sh
   npx wrangler secret put ANALYTICS_HMAC_SECRET --config analytics/wrangler.toml
   npx wrangler secret put ADMIN_USERNAME --config analytics/wrangler.toml
   npx wrangler secret put ADMIN_PASSWORD --config analytics/wrangler.toml
   ```

4. Deploy after applying the schema and configuring the secrets. Record the HTTPS origin printed by Wrangler.

   ```sh
   npx wrangler deploy --config analytics/wrangler.toml
   ```

5. Check that an unauthenticated request to `/admin` returns HTTP 401. Sign in and confirm that the dashboard loads the 30-day summary. Use the deployed origin with `/v1/daily` appended when configuring the companion.

The Worker accepts `POST /v1/daily`. `GET /admin` and `GET /v1/admin/summary` require HTTP Basic authentication. Do not put secret values in the config or commit `analytics/wrangler.toml` / `.dev.vars`.

## Report contract

The body must be exactly this object, with no extra keys:

```json
{
  "schema": 1,
  "installationId": "lowercase UUIDv4",
  "day": "YYYY-MM-DD",
  "version": "three or four numeric components (including 0.10.1.4)",
  "platform": "win32 or darwin",
  "retrievals": 0,
  "failures": 0,
  "cacheHits": 0,
  "syncs": 0,
  "visualReads": 0
}
```

All counters are integers from 0 through 100000. `cacheHits` cannot exceed `retrievals`. `retrievals` count successful document requests including cache hits; `failures` count failed retrievals; `syncs` count successful semester syncs; and `visualReads` count successful image reads. Days are UTC, cannot be future dates, and must fall within the 90-day retention window. Reports for today are accepted, but the dashboard shows completed UTC days only (yesterday through the prior 29 days).

The first report for an installation and day returns `202`. An identical retry returns `200` and `{ "duplicate": true }`. A changed payload for an already reported day returns `409`; reports are immutable for that day. This makes client retries safe without replacing prior data.

## Abuse controls and limits

The Worker rate-limits Cloudflare client IPs to 60 submissions per minute and pseudonymous installations to 12 submissions per day. Rate-limit keys are HMACs, and scheduled cleanup removes expired rate buckets and reports outside the rolling 90-day window. This limits repeated submissions from one IP/installation and prevents same-day report replacement. Since the endpoint is public and installations are not authenticated, a determined sender can rotate IPs and installation IDs; the aggregate dashboard therefore should not be treated as a security or billing source.

No raw request body is logged or persisted. Missing D1 or HMAC configuration fails ingestion closed; missing dashboard credentials fails private routes closed. D1 retains per-installation daily aggregate rows to calculate returning activity, but the dashboard API exposes only aggregates.

## Local synthetic integration test

The test suite uses Node's built-in `node:sqlite` module and does not add a package dependency:

```sh
node --test tests/analytics-worker.test.js
```
