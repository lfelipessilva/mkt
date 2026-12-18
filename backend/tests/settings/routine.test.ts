import { describe, it, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import pg from "pg";
import type { FastifyInstance } from "fastify";
import { runMigrations } from "../../src/shared/db/migrate.js";
import { closePool } from "../../src/shared/db/client.js";
import { buildApp } from "../../src/app.js";
import { DEFAULT_WINDOWS } from "../../src/domain/automation/windows.js";

const { Pool } = pg;

describe("Routine settings endpoints", { timeout: 60000 }, () => {
  let pool: pg.Pool;
  let app: FastifyInstance;

  const testToken = "test-routine-token";
  const authHeaders = { authorization: `Bearer ${testToken}` };

  const savedEnv = {
    AUTOMATION_TZ: process.env.AUTOMATION_TZ,
    TZ: process.env.TZ,
    AUTO_POST_WINDOWS: process.env.AUTO_POST_WINDOWS,
  };

  before(async () => {
    process.env.API_TOKEN = testToken;
    delete process.env.AUTOMATION_TZ;
    delete process.env.TZ;
    delete process.env.AUTO_POST_WINDOWS;
    const connectionString =
      process.env.DATABASE_URL ||
      "postgresql://luisfelipe@localhost:5432/redhorse_test";
    process.env.DATABASE_URL = connectionString;
    pool = new Pool({ connectionString });
    await runMigrations(pool);
    app = buildApp();
    await app.ready();
  });

  after(async () => {
    if (app) await app.close();
    await closePool();
    if (pool) await pool.end();
    for (const [key, value] of Object.entries(savedEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  beforeEach(async () => {
    await pool.query("DELETE FROM app_settings");
  });

  it("GET /api/v1/settings/routine returns defaults when no settings exist", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/api/v1/settings/routine",
      headers: authHeaders,
    });

    assert.equal(res.statusCode, 200);
    const body = JSON.parse(res.body);
    assert.equal(body.count_per_day, 3);
    assert.deepEqual(body.windows, DEFAULT_WINDOWS);
    assert.equal(body.timezone, "America/Sao_Paulo");
  });

  it("PUT /api/v1/settings/routine saves count, windows and enables auto dispatch", async () => {
    const payload = {
      count_per_day: 4,
      windows: [{ id: "morning", start: "08:00", end: "10:00" }],
    };

    const putRes = await app.inject({
      method: "PUT",
      url: "/api/v1/settings/routine",
      headers: authHeaders,
      payload,
    });

    assert.equal(putRes.statusCode, 200);
    const putBody = JSON.parse(putRes.body);
    assert.equal(putBody.count_per_day, 4);
    assert.deepEqual(putBody.windows, payload.windows);
    assert.equal(putBody.timezone, "America/Sao_Paulo");

    const getRes = await app.inject({
      method: "GET",
      url: "/api/v1/settings/routine",
      headers: authHeaders,
    });
    assert.equal(getRes.statusCode, 200);
    const getBody = JSON.parse(getRes.body);
    assert.equal(getBody.count_per_day, 4);
    assert.deepEqual(getBody.windows, payload.windows);
    assert.equal(getBody.windows[0].id, "morning");

    const enabledRes = await pool.query(
      "SELECT value FROM app_settings WHERE key = 'auto_dispatch_enabled'"
    );
    assert.equal(enabledRes.rows[0].value, true);

    const countRes = await pool.query(
      "SELECT value FROM app_settings WHERE key = 'auto_post_count_per_day'"
    );
    assert.equal(countRes.rows[0].value, 4);

    const windowsRes = await pool.query(
      "SELECT value FROM app_settings WHERE key = 'auto_post_windows'"
    );
    assert.deepEqual(windowsRes.rows[0].value, payload.windows);
  });

  it("PUT /api/v1/settings/routine rejects invalid windows and count with 400 without changing saved state", async () => {
    const initialPayload = {
      count_per_day: 2,
      windows: [{ id: "morning", start: "07:00", end: "09:00" }],
    };
    const initialPut = await app.inject({
      method: "PUT",
      url: "/api/v1/settings/routine",
      headers: authHeaders,
      payload: initialPayload,
    });
    assert.equal(initialPut.statusCode, 200);

    const invalidPayloads = [
      {
        count_per_day: 3,
        windows: [{ id: "morning", start: "10:00", end: "09:00" }],
      },
      {
        count_per_day: 3,
        windows: [{ id: "morning", start: "09:00", end: "09:00" }],
      },
      {
        count_per_day: 9,
        windows: [{ id: "morning", start: "08:00", end: "10:00" }],
      },
      {
        count_per_day: 3,
        windows: [],
      },
      {
        count_per_day: 3,
        windows: [
          { id: "w1", start: "08:00", end: "09:00" },
          { id: "w2", start: "09:00", end: "10:00" },
          { id: "w3", start: "10:00", end: "11:00" },
          { id: "w4", start: "11:00", end: "12:00" },
          { id: "w5", start: "12:00", end: "13:00" },
          { id: "w6", start: "13:00", end: "14:00" },
          { id: "w7", start: "14:00", end: "15:00" },
        ],
      },
    ];

    for (const payload of invalidPayloads) {
      const res = await app.inject({
        method: "PUT",
        url: "/api/v1/settings/routine",
        headers: authHeaders,
        payload,
      });
      assert.equal(res.statusCode, 400, `Expected 400 for ${JSON.stringify(payload)}`);
      const body = JSON.parse(res.body);
      assert.equal(body.error, "validation_error");
    }

    const getRes = await app.inject({
      method: "GET",
      url: "/api/v1/settings/routine",
      headers: authHeaders,
    });
    assert.equal(getRes.statusCode, 200);
    const body = JSON.parse(getRes.body);
    assert.equal(body.count_per_day, 2);
    assert.deepEqual(body.windows, initialPayload.windows);
  });

  it("PUT /api/v1/settings/routine preserves existing window ids including morning", async () => {
    const windows = [
      { id: "morning", start: "06:30", end: "08:15" },
      { id: "custom_abc", start: "14:00", end: "16:00" },
    ];
    const res = await app.inject({
      method: "PUT",
      url: "/api/v1/settings/routine",
      headers: authHeaders,
      payload: { count_per_day: 3, windows },
    });

    assert.equal(res.statusCode, 200);
    const body = JSON.parse(res.body);
    assert.deepEqual(body.windows, windows);

    const getRes = await app.inject({
      method: "GET",
      url: "/api/v1/settings/routine",
      headers: authHeaders,
    });
    assert.equal(getRes.statusCode, 200);
    assert.deepEqual(JSON.parse(getRes.body).windows, windows);
  });

  it("rolls back the whole transaction when an upsert fails mid-way", async () => {
    const { saveRoutineSettings } = await import(
      "../../src/domain/settings/store.js"
    );

    const queries: string[] = [];
    let insertCount = 0;
    let released = false;
    const fakeClient = {
      query: async (sql: string) => {
        queries.push(sql);
        if (sql.includes("INSERT INTO app_settings")) {
          insertCount += 1;
          if (insertCount === 3) {
            throw new Error("boom on third upsert");
          }
        }
        return { rows: [] };
      },
      release: () => {
        released = true;
      },
    };
    const fakePool = {
      connect: async () => fakeClient,
    } as unknown as pg.Pool;

    await assert.rejects(
      () =>
        saveRoutineSettings(
          {
            count_per_day: 4,
            windows: [{ id: "morning", start: "08:00", end: "10:00" }],
          },
          fakePool
        ),
      /boom on third upsert/
    );

    assert.equal(queries[0].trim().toUpperCase(), "BEGIN");
    assert.ok(
      queries.some((q) => q.trim().toUpperCase() === "ROLLBACK"),
      "expected ROLLBACK query"
    );
    assert.ok(
      !queries.some((q) => q.trim().toUpperCase() === "COMMIT"),
      "expected no COMMIT query"
    );
    assert.equal(insertCount, 3);
    assert.equal(released, true);
  });
});
