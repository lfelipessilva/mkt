import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import pg from "pg";
import {
  PostgreSqlContainer,
  type StartedPostgreSqlContainer,
} from "@testcontainers/postgresql";
import { runMigrations } from "../../src/shared/db/migrate.js";

const { Pool } = pg;

describe("Migration 011: postforme_provider", { timeout: 60000 }, () => {
  let container: StartedPostgreSqlContainer | null = null;
  let pool: pg.Pool;

  before(async () => {
    let connectionString = process.env.DATABASE_URL;
    if (!connectionString) {
      container = await new PostgreSqlContainer("postgres:16-alpine").start();
      connectionString = container.getConnectionUri();
    }
    pool = new Pool({ connectionString });
  });

  after(async () => {
    if (pool) {
      await pool.end();
    }
    if (container) {
      await container.stop();
    }
  });

  it("adds platform, reach and profile_visits to posts and metrics", async () => {
    await runMigrations(pool);

    const postCols = await pool.query<{ column_name: string }>(
      `SELECT column_name FROM information_schema.columns WHERE table_name = 'tiktok_posts'`
    );
    const postColNames = new Set(postCols.rows.map((row) => row.column_name));
    assert.ok(postColNames.has("platform"));
    assert.ok(postColNames.has("reach"));
    assert.ok(postColNames.has("profile_visits"));

    const metricCols = await pool.query<{ column_name: string }>(
      `SELECT column_name FROM information_schema.columns WHERE table_name = 'tiktok_metrics'`
    );
    const metricColNames = new Set(metricCols.rows.map((row) => row.column_name));
    assert.ok(metricColNames.has("reach"));
    assert.ok(metricColNames.has("profile_visits"));
  });
});
