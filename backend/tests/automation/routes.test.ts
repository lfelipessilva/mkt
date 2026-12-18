import { describe, it, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import pg from "pg";
import type { FastifyInstance } from "fastify";
import { runMigrations } from "../../src/shared/db/migrate.js";
import { closePool } from "../../src/shared/db/client.js";
import { buildApp } from "../../src/app.js";
import { upsertAccount } from "../../src/domain/accounts/store.js";
import { createCarouselRun } from "../../src/domain/runs/store.js";
import { getAutomationSchedule } from "../../src/domain/automation/slots.js";
import { zonedTimeToUtc } from "../../src/domain/automation/time.js";
import { setSetting } from "../../src/domain/settings/store.js";

const { Pool } = pg;
const TZ = "America/Sao_Paulo";

describe("Task 6: Schedule read API + settings validation", { timeout: 60000 }, () => {
  let pool: pg.Pool;
  let app: FastifyInstance;

  const testToken = "test-schedule-token";
  const authHeaders = { authorization: `Bearer ${testToken}` };

  before(async () => {
    process.env.API_TOKEN = testToken;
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
  });

  beforeEach(async () => {
    await pool.query("DELETE FROM tiktok_posts");
    await pool.query("DELETE FROM routine_slots");
    await pool.query("DELETE FROM carousel_slides");
    await pool.query("DELETE FROM carousel_runs");
    await pool.query("DELETE FROM accounts");
    await pool.query("DELETE FROM app_settings");
  });

  async function insertRoutineSlot(input: {
    slot_date: string;
    window_id: string;
    account_id: string;
    scheduled_at: Date;
    window_end: Date;
    status?: string;
    attempts?: number;
    run_id?: string | null;
    last_error?: string | null;
  }): Promise<string> {
    const res = await pool.query(
      `INSERT INTO routine_slots (
         slot_date, window_id, account_id, status, attempts, scheduled_at,
         window_end, run_id, last_error
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       RETURNING id`,
      [
        input.slot_date,
        input.window_id,
        input.account_id,
        input.status || "pending",
        input.attempts ?? 0,
        input.scheduled_at,
        input.window_end,
        input.run_id ?? null,
        input.last_error ?? null,
      ]
    );
    return res.rows[0].id;
  }

  describe("GET /api/v1/automation/schedule", () => {
    it("returns 400 validation_error for invalid date format or invalid calendar date", async () => {
      const invalidDates = [
        "not-a-date",
        "2026-13-01",
        "2026-02-30",
        "2026-00-10",
        "16-11-2026",
        "2026/11/16",
      ];

      for (const d of invalidDates) {
        const res = await app.inject({
          method: "GET",
          url: `/api/v1/automation/schedule?date=${encodeURIComponent(d)}`,
          headers: authHeaders,
        });

        assert.equal(res.statusCode, 400, `Expected 400 for date: ${d}`);
        const body = JSON.parse(res.body);
        assert.equal(body.error, "validation_error");
      }
    });

    it("is read-only, returns derived plan for a future day and does not create rows", async () => {
      await setSetting("auto_dispatch_enabled", true, pool);
      await setSetting("auto_post_timezone", TZ, pool);
      await setSetting(
        "auto_post_windows",
        [{ id: "morning", start: "07:00", end: "09:00" }],
        pool
      );
      await upsertAccount(
        {
          id: "acc_active",
          display_name: "Ativa",
          role: "single_woman",
          enabled: true,
          auto_post_enabled: true,
          persona: "Criadora de moda",
        },
        pool
      );

      const res = await app.inject({
        method: "GET",
        url: "/api/v1/automation/schedule?date=2099-11-20",
        headers: authHeaders,
      });

      assert.equal(res.statusCode, 200);
      const data = JSON.parse(res.body);
      assert.equal(data.date, "2099-11-20");
      assert.equal(data.enabled, true);
      assert.equal(data.slots.length, 1);
      const slot = data.slots[0];
      assert.equal(slot.id, "planned:2099-11-20:morning:acc_active");
      assert.equal(slot.account_id, "acc_active");
      assert.equal(slot.account_display_name, "Ativa");
      assert.equal(slot.account_enabled, true);
      assert.equal(slot.channel, "telegram");
      assert.equal(slot.status, "pending");
      assert.equal(slot.attempts, 0);
      assert.equal(slot.run_id, null);
      assert.equal(slot.last_error, null);

      const countRes = await pool.query(
        "SELECT COUNT(*)::int AS cnt FROM routine_slots"
      );
      assert.equal(countRes.rows[0].cnt, 0);
    });

    it("defaults date to today in automation timezone when date param is omitted", async () => {
      await setSetting("auto_post_timezone", TZ, pool);
      await setSetting("auto_dispatch_enabled", true, pool);

      const res = await app.inject({
        method: "GET",
        url: "/api/v1/automation/schedule",
        headers: authHeaders,
      });

      assert.equal(res.statusCode, 200);
      const data = JSON.parse(res.body);
      assert.equal(typeof data.date, "string");
      assert.match(data.date, /^\d{4}-\d{2}-\d{2}$/);
      assert.equal(data.timezone, TZ);
      assert.equal(data.enabled, true);
      assert.ok(Array.isArray(data.slots));
    });

    it("returns derived plan for today/future with pending and skipped statuses", async () => {
      const date = "2099-11-16";
      await setSetting("auto_dispatch_enabled", true, pool);
      await setSetting("auto_post_timezone", TZ, pool);
      await upsertAccount(
        {
          id: "acc_plan",
          display_name: "Plano",
          role: "single_woman",
          enabled: true,
          auto_post_enabled: true,
          persona: "P",
        },
        pool
      );

      // 12:26 local: morning closed, midday has 4 min left, evening future
      const now = zonedTimeToUtc(date, "12:26", TZ);
      const schedule = await getAutomationSchedule({ pool, date, now });

      assert.equal(schedule.date, date);
      assert.equal(schedule.enabled, true);
      assert.equal(schedule.slots.length, 3);
      const byWindow = new Map(schedule.slots.map((s) => [s.window_id, s]));

      const morning = byWindow.get("morning")!;
      assert.equal(morning.status, "skipped");
      assert.equal(morning.last_error, "janela encerrada");
      assert.equal(morning.id, `planned:${date}:morning:acc_plan`);
      assert.equal(morning.attempts, 0);

      const midday = byWindow.get("midday")!;
      assert.equal(midday.status, "skipped");
      assert.equal(midday.last_error, "janela sem tempo hábil");
      assert.equal(midday.id, `planned:${date}:midday:acc_plan`);

      const evening = byWindow.get("evening")!;
      assert.equal(evening.status, "pending");
      assert.equal(evening.last_error, null);
      assert.equal(evening.channel, "telegram");
      assert.equal(evening.account_display_name, "Plano");
      assert.equal(evening.account_enabled, true);
      assert.equal(evening.run_id, null);
      assert.equal(evening.run_status, null);
      assert.equal(evening.post_status, null);

      // 12:00 local: midday still open -> pending
      const middayNow = zonedTimeToUtc(date, "12:00", TZ);
      const schedule2 = await getAutomationSchedule({ pool, date, now: middayNow });
      const midday2 = schedule2.slots.find((s) => s.window_id === "midday")!;
      assert.equal(midday2.status, "pending");
      assert.equal(midday2.last_error, null);

      const countRes = await pool.query(
        "SELECT COUNT(*)::int AS cnt FROM routine_slots"
      );
      assert.equal(countRes.rows[0].cnt, 0);
    });

    it("overlays persisted slots without moving them when settings or accounts change", async () => {
      const date = "2099-11-16";
      await setSetting("auto_dispatch_enabled", true, pool);
      await setSetting("auto_post_timezone", TZ, pool);
      await setSetting("auto_post_count_per_day", 1, pool);
      await setSetting(
        "auto_post_windows",
        [{ id: "morning", start: "07:00", end: "09:00" }],
        pool
      );
      await upsertAccount(
        {
          id: "acc_live",
          display_name: "Live",
          role: "single_woman",
          enabled: true,
          auto_post_enabled: true,
          external_account_id: "ext-live",
          social_provider: "zernio",
        },
        pool
      );

      const persistedScheduled = zonedTimeToUtc(date, "07:17", TZ);
      const persistedWindowEnd = zonedTimeToUtc(date, "09:00", TZ);
      const persistedId = await insertRoutineSlot({
        slot_date: date,
        window_id: "morning",
        account_id: "acc_live",
        scheduled_at: persistedScheduled,
        window_end: persistedWindowEnd,
        status: "pending",
        attempts: 1,
        last_error: "timeout anterior",
      });
      const legacyId = await insertRoutineSlot({
        slot_date: date,
        window_id: "legacy_window",
        account_id: "acc_live",
        scheduled_at: zonedTimeToUtc(date, "08:00", TZ),
        window_end: zonedTimeToUtc(date, "10:00", TZ),
        status: "done",
        attempts: 1,
      });

      const now = zonedTimeToUtc(date, "07:20", TZ);
      let schedule = await getAutomationSchedule({ pool, date, now });
      let persisted = schedule.slots.find((s) => s.id === persistedId)!;
      assert.ok(persisted);
      assert.equal(persisted.scheduled_at, persistedScheduled.toISOString());
      assert.equal(persisted.window_end, persistedWindowEnd.toISOString());
      assert.equal(persisted.status, "pending");
      assert.equal(persisted.attempts, 1);
      assert.equal(persisted.last_error, "timeout anterior");
      assert.equal(persisted.channel, "zernio");
      // Persisted row outside the current plan is still returned
      assert.ok(schedule.slots.some((s) => s.id === legacyId));

      // Change windows config mid-day: persisted rows keep their times
      await setSetting(
        "auto_post_windows",
        [{ id: "morning", start: "08:00", end: "10:00" }],
        pool
      );
      schedule = await getAutomationSchedule({ pool, date, now });
      persisted = schedule.slots.find((s) => s.id === persistedId)!;
      assert.equal(persisted.scheduled_at, persistedScheduled.toISOString());
      assert.equal(persisted.window_end, persistedWindowEnd.toISOString());
      assert.ok(schedule.slots.some((s) => s.id === legacyId));

      // Disabling account mid-day also keeps persisted rows visible/timed
      await upsertAccount(
        {
          id: "acc_live",
          role: "single_woman",
          enabled: false,
          auto_post_enabled: true,
        },
        pool
      );
      schedule = await getAutomationSchedule({ pool, date, now });
      persisted = schedule.slots.find((s) => s.id === persistedId)!;
      assert.equal(persisted.scheduled_at, persistedScheduled.toISOString());
      assert.equal(persisted.account_enabled, false);
      assert.ok(schedule.slots.some((s) => s.id === legacyId));
    });

    it("returns only persisted slots for past dates and joined shape", async () => {
      await setSetting("auto_dispatch_enabled", true, pool);
      await setSetting("auto_post_timezone", TZ, pool);

      await upsertAccount(
        {
          id: "acc_gabriel",
          display_name: "Gabriel",
          role: "single_man",
          enabled: true,
          auto_post_enabled: true,
          persona: "Estilo masculino",
          external_account_id: "ext-gabriel",
          social_provider: "zernio",
        },
        pool
      );
      await upsertAccount(
        {
          id: "acc_disabled",
          role: "single_woman",
          enabled: false,
          auto_post_enabled: true,
          persona: "Estilo feminino",
        },
        pool
      );

      const run = await createCarouselRun(
        {
          account_id: "acc_gabriel",
          account_role: "single_man",
          archetype_title: "Homem Elegante",
          tema: "Tendências",
          bait_body: "Como se vestir bem",
          legenda: "Legenda do carrossel #estilo",
          status: "published",
        },
        pool
      );

      await pool.query(
        `INSERT INTO tiktok_posts (run_id, tracking_mode, publish_status)
         VALUES ($1, 'manual', 'published')`,
        [run.id]
      );

      const slotDate = "2026-11-16";
      const slot1Id = await insertRoutineSlot({
        slot_date: slotDate,
        window_id: "morning",
        account_id: "acc_gabriel",
        scheduled_at: new Date("2026-11-16T10:17:00.000Z"),
        window_end: new Date("2026-11-16T12:00:00.000Z"),
        status: "done",
        attempts: 1,
        run_id: run.id,
      });
      const slot2Id = await insertRoutineSlot({
        slot_date: slotDate,
        window_id: "midday",
        account_id: "acc_disabled",
        scheduled_at: new Date("2026-11-16T14:30:00.000Z"),
        window_end: new Date("2026-11-16T15:30:00.000Z"),
        status: "pending",
        attempts: 0,
      });

      const res = await app.inject({
        method: "GET",
        url: `/api/v1/automation/schedule?date=${slotDate}`,
        headers: authHeaders,
      });

      assert.equal(res.statusCode, 200);
      const data = JSON.parse(res.body);
      assert.equal(data.date, slotDate);
      assert.equal(data.enabled, true);
      // Past date: only persisted rows, never recalculated plan
      assert.equal(data.slots.length, 2);
      assert.ok(data.slots.every((s: any) => !s.id.startsWith("planned:")));
      assert.deepEqual(
        data.slots.map((s: any) => s.id).sort(),
        [slot1Id, slot2Id].sort()
      );

      const s1 = data.slots[0];
      assert.equal(s1.id, slot1Id);
      assert.equal(s1.window_id, "morning");
      assert.equal(s1.account_id, "acc_gabriel");
      assert.equal(s1.account_display_name, "Gabriel");
      assert.equal(s1.account_enabled, true);
      assert.equal(s1.channel, "zernio");
      assert.equal(s1.status, "done");
      assert.equal(s1.attempts, 1);
      assert.equal(s1.run_id, run.id);
      assert.equal(s1.run_status, "published");
      assert.equal(s1.post_status, "published");
      assert.equal(s1.last_error, null);

      const s2 = data.slots[1];
      assert.equal(s2.id, slot2Id);
      assert.equal(s2.window_id, "midday");
      assert.equal(s2.account_id, "acc_disabled");
      assert.equal(s2.account_display_name, "acc_disabled");
      assert.equal(s2.account_enabled, false);
      assert.equal(s2.channel, "telegram");
      assert.equal(s2.status, "pending");
      assert.equal(s2.attempts, 0);
      assert.equal(s2.run_id, null);
      assert.equal(s2.run_status, null);
      assert.equal(s2.post_status, null);
    });

    it("returns no derived slots for a past date even with eligible accounts and settings", async () => {
      const pastDate = "2026-11-16";
      await setSetting("auto_dispatch_enabled", true, pool);
      await setSetting("auto_post_timezone", TZ, pool);
      await upsertAccount(
        {
          id: "acc_past_eligible",
          display_name: "Elegível",
          role: "single_woman",
          enabled: true,
          auto_post_enabled: true,
        },
        pool
      );

      const res = await app.inject({
        method: "GET",
        url: `/api/v1/automation/schedule?date=${pastDate}`,
        headers: authHeaders,
      });

      assert.equal(res.statusCode, 200);
      const data = JSON.parse(res.body);
      assert.equal(data.date, pastDate);
      assert.equal(data.enabled, true);
      assert.deepEqual(data.slots, []);

      const countRes = await pool.query(
        "SELECT COUNT(*)::int AS cnt FROM routine_slots WHERE slot_date = $1::date",
        [pastDate]
      );
      assert.equal(countRes.rows[0].cnt, 0);
    });

    it("renders persisted pending retry rows as skipped after window close or with <5 min left", async () => {
      const date = "2099-11-16";
      await setSetting("auto_dispatch_enabled", true, pool);
      await setSetting("auto_post_timezone", TZ, pool);
      await setSetting("auto_post_count_per_day", 1, pool);
      await setSetting(
        "auto_post_windows",
        [{ id: "morning", start: "07:00", end: "09:00" }],
        pool
      );
      await upsertAccount(
        {
          id: "acc_retry_overlay",
          display_name: "Retry",
          role: "single_woman",
          enabled: true,
          auto_post_enabled: true,
        },
        pool
      );

      const slotId = await insertRoutineSlot({
        slot_date: date,
        window_id: "morning",
        account_id: "acc_retry_overlay",
        scheduled_at: zonedTimeToUtc(date, "07:17", TZ),
        window_end: zonedTimeToUtc(date, "09:00", TZ),
        status: "pending",
        attempts: 1,
        last_error: "falha anterior",
      });

      // 09:05 local: window closed
      const closedNow = zonedTimeToUtc(date, "09:05", TZ);
      let schedule = await getAutomationSchedule({ pool, date, now: closedNow });
      let slot = schedule.slots.find((s) => s.id === slotId)!;
      assert.ok(slot);
      assert.equal(slot.status, "skipped");
      assert.equal(slot.last_error, "janela encerrada");
      assert.equal(slot.attempts, 1);

      // 08:56 local: <5 min remaining
      const almostClosedNow = zonedTimeToUtc(date, "08:56", TZ);
      schedule = await getAutomationSchedule({ pool, date, now: almostClosedNow });
      slot = schedule.slots.find((s) => s.id === slotId)!;
      assert.equal(slot.status, "skipped");
      assert.equal(slot.last_error, "janela sem tempo hábil");
      assert.equal(slot.attempts, 1);

      // Schedule read stays read-only (row remains pending in DB)
      const raw = await pool.query(
        "SELECT status FROM routine_slots WHERE id = $1",
        [slotId]
      );
      assert.equal(raw.rows[0].status, "pending");
    });
  });

  describe("PUT /api/v1/settings validation", () => {
    describe("auto_post_windows validation", () => {
      it("accepts valid windows array", async () => {
        const validWindows = [
          { id: "morning", start: "07:00", end: "09:00" },
          { id: "evening", start: "18:00", end: "20:00" },
        ];

        const res = await app.inject({
          method: "PUT",
          url: "/api/v1/settings/auto_post_windows",
          headers: authHeaders,
          payload: { value: validWindows },
        });

        assert.equal(res.statusCode, 200);
        const body = JSON.parse(res.body);
        assert.deepEqual(body.value, validWindows);
      });

      it("rejects invalid windows when start >= end with 400 validation_error", async () => {
        const invalidWindows = [
          { id: "morning", start: "09:00", end: "07:00" },
        ];

        const res = await app.inject({
          method: "PUT",
          url: "/api/v1/settings/auto_post_windows",
          headers: authHeaders,
          payload: { value: invalidWindows },
        });

        assert.equal(res.statusCode, 400);
        const body = JSON.parse(res.body);
        assert.equal(body.error, "validation_error");
      });

      it("rejects malformed windows (not array, empty array, bad times) with 400 validation_error", async () => {
        const malformedCases = [
          [],
          "not-array",
          [{ id: "m", start: "bad-time", end: "09:00" }],
          [{ id: "", start: "07:00", end: "09:00" }],
          [{ start: "07:00", end: "09:00" }],
        ];

        for (const val of malformedCases) {
          const res = await app.inject({
            method: "PUT",
            url: "/api/v1/settings/auto_post_windows",
            headers: authHeaders,
            payload: { value: val },
          });

          assert.equal(res.statusCode, 400);
          const body = JSON.parse(res.body);
          assert.equal(body.error, "validation_error");
        }
      });
    });

    describe("auto_post_count_per_day validation", () => {
      it("accepts valid count between 1 and 6", async () => {
        for (const count of [1, 3, 6]) {
          const res = await app.inject({
            method: "PUT",
            url: "/api/v1/settings/auto_post_count_per_day",
            headers: authHeaders,
            payload: { value: count },
          });

          assert.equal(res.statusCode, 200);
          const body = JSON.parse(res.body);
          assert.equal(body.value, count);
        }
      });

      it("rejects counts outside 1..6 or non-integers with 400 validation_error", async () => {
        const invalidCounts = [0, 7, -1, 2.5, "three", null];

        for (const val of invalidCounts) {
          const res = await app.inject({
            method: "PUT",
            url: "/api/v1/settings/auto_post_count_per_day",
            headers: authHeaders,
            payload: { value: val },
          });

          assert.equal(res.statusCode, 400, `Expected 400 for count: ${val}`);
          const body = JSON.parse(res.body);
          assert.equal(body.error, "validation_error");
        }
      });
    });

    describe("auto_post_timezone validation", () => {
      it("accepts valid non-empty string timezone", async () => {
        const res = await app.inject({
          method: "PUT",
          url: "/api/v1/settings/auto_post_timezone",
          headers: authHeaders,
          payload: { value: "America/Sao_Paulo" },
        });

        assert.equal(res.statusCode, 200);
        const body = JSON.parse(res.body);
        assert.equal(body.value, "America/Sao_Paulo");
      });

      it("rejects empty string, whitespace-only or non-string with 400 validation_error", async () => {
        const invalidTz = ["", "   ", null, 123];

        for (const val of invalidTz) {
          const res = await app.inject({
            method: "PUT",
            url: "/api/v1/settings/auto_post_timezone",
            headers: authHeaders,
            payload: { value: val },
          });

          assert.equal(res.statusCode, 400, `Expected 400 for tz: ${val}`);
          const body = JSON.parse(res.body);
          assert.equal(body.error, "validation_error");
        }
      });
    });
  });
});
