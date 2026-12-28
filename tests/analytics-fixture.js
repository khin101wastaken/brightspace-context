import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

const schema = readFileSync(new URL("../analytics/schema.sql", import.meta.url), "utf8");
const dashboard = readFileSync(new URL("../analytics/public/index.html", import.meta.url), "utf8");

class Statement {
  constructor(database, sql) {
    this.database = database;
    this.sql = sql;
    this.parameters = [];
  }

  bind(...parameters) {
    this.parameters = parameters;
    return this;
  }

  first() {
    return this.database.prepare(this.sql).get(...this.parameters) ?? null;
  }

  all() {
    return { results: this.database.prepare(this.sql).all(...this.parameters) };
  }

  run() {
    const result = this.database.prepare(this.sql).run(...this.parameters);
    return { meta: { changes: Number(result.changes) } };
  }
}

class SyntheticD1 {
  constructor(database) {
    this.database = database;
  }

  prepare(sql) {
    return new Statement(this.database, sql);
  }
}

export function createAnalyticsFixture({ adminUsername = "analytics-test", adminPassword = "local-test-password-please-change", hmacSecret = "local-test-hmac-secret-at-least-32-chars" } = {}) {
  const database = new DatabaseSync(":memory:");
  database.exec(schema);
  const env = {
    DB: new SyntheticD1(database),
    ANALYTICS_HMAC_SECRET: hmacSecret,
    ADMIN_USERNAME: adminUsername,
    ADMIN_PASSWORD: adminPassword,
    ASSETS: {
      async fetch() {
        return new Response(dashboard, { headers: { "content-type": "text/html; charset=utf-8" } });
      },
    },
  };
  return { env, database, close: () => database.close() };
}
