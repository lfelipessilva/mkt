import { describe, it, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import pg from "pg";
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import { runMigrations } from "../../src/shared/db/migrate.js";
import { closePool } from "../../src/shared/db/client.js";
import { upsertAccount } from "../../src/domain/accounts/store.js";
import { setSetting } from "../../src/domain/settings/store.js";
import {
  buildDailyPlan,
  deterministicSlotTime,
  loadDailyPlan,
  resolvePlannedChannel,
} from "../../src/domain/automation/planner.js";
import { zonedTimeToUtc } from "../../src/domain/automation/time.js";

const { Pool } = pg;

const TZ = "America/Sao_Paulo";
const MORNING = [{ id: "morning", start: "07:00", end: "09:00" }];
const DEFAULT_WINDOWS = [
  { id: "morning", start: "07:00", end: "09:00" },
  { id: "midday", start: "11:30", end: "12:30" },
  { id: "evening", start: "18:00", end: "20:00" },
];

describe("Task 6: Derived daily plan (planner)", { timeout: 90000 }, () => {
  let container: StartedPostgreSqlContainer | null = null;
  let pool: pg.Pool;

  before(async () => {
    let connectionString = process.env.DATABASE_URL;
    if (!connectionString) {
      container = await new PostgreSqlContainer("postgres:16-alpine").start();
      connectionString = container.getConnectionUri();
    }
    process.env.DATABASE_URL = connectionString;
    pool = new Pool({ connectionString });
    await runMigrations(pool);
  });

  after(async () => {
    await closePool();
    if (pool) await pool.end();
    if (container) await container.stop();
  });

  beforeEach(async () => {
    await pool.query("DELETE FROM routine_slots");
    await pool.query("DELETE FROM accounts");
    await pool.query("DELETE FROM app_settings");
  });

  describe("resolvePlannedChannel", () => {
    it("resolves zernio, social and telegram channels from account binding", () => {
      assert.equal(
        resolvePlannedChannel({ external_account_id: "ext-1", social_provider: "zernio" }),
        "zernio"
      );
      assert.equal(
        resolvePlannedChannel({ external_account_id: "ext-2", social_provider: "postforme" }),
        "social"
      );
      assert.equal(
        resolvePlannedChannel({ external_account_id: null, social_provider: "zernio" }),
        "telegram"
      );
      assert.equal(
        resolvePlannedChannel({ external_account_id: "ext-3", social_provider: "other" }),
        "telegram"
      );
    });
  });

  describe("deterministicSlotTime", () => {
    const windowStart = zonedTimeToUtc("2026-11-16", "07:00", TZ);
    const windowEnd = zonedTimeToUtc("2026-11-16", "09:00", TZ);

    it("returns the same minute for the same inputs and varies by account/date/window", () => {
      const a1 = deterministicSlotTime({
        date: "2026-11-16",
        windowId: "morning",
        accountId: "acc-1",
        windowStart,
        windowEnd,
      });
      const a1Again = deterministicSlotTime({
        date: "2026-11-16",
        windowId: "morning",
        accountId: "acc-1",
        windowStart,
        windowEnd,
      });
      const a2 = deterministicSlotTime({
        date: "2026-11-16",
        windowId: "morning",
        accountId: "acc-2",
        windowStart,
        windowEnd,
      });
      const differentDate = deterministicSlotTime({
        date: "2026-11-17",
        windowId: "morning",
        accountId: "acc-1",
        windowStart,
        windowEnd,
      });

      assert.equal(a1.getTime(), a1Again.getTime());
      assert.equal(a1.getSeconds(), 0);
      assert.equal(a1.getMilliseconds(), 0);
      assert.ok(a1.getTime() >= windowStart.getTime());
      assert.ok(a1.getTime() <= windowEnd.getTime() - 60_000);
      assert.notEqual(
        `${a1.getTime()}|${a2.getTime()}|${differentDate.getTime()}`,
        `${a1.getTime()}|${a1.getTime()}|${a1.getTime()}`
      );
    });
  });

  describe("buildDailyPlan", () => {
    const accounts = [
      { id: "acc-1", display_name: "Acc 1", enabled: true, auto_post_enabled: true },
      { id: "acc-2", display_name: null, enabled: true, auto_post_enabled: true },
      { id: "acc-3", enabled: true, auto_post_enabled: true },
    ];

    it("generates one slot per account inside the window with deterministic times", () => {
      const plan = buildDailyPlan({
        date: "2026-11-16",
        timezone: TZ,
        enabled: true,
        windows: MORNING,
        countPerDay: 3,
        accounts,
      });

      const windowStart = zonedTimeToUtc("2026-11-16", "07:00", TZ).getTime();
      const windowEnd = zonedTimeToUtc("2026-11-16", "09:00", TZ).getTime();

      assert.equal(plan.length, 3);
      assert.deepEqual(
        plan.map((s) => s.account_id).sort(),
        ["acc-1", "acc-2", "acc-3"]
      );
      for (const slot of plan) {
        assert.equal(slot.slot_date, "2026-11-16");
        assert.equal(slot.window_id, "morning");
        assert.ok(slot.scheduled_at.getTime() >= windowStart);
        assert.ok(slot.scheduled_at.getTime() <= windowEnd - 60_000);
        assert.equal(slot.scheduled_at.getSeconds(), 0);
        assert.ok(slot.window_end.getTime() === windowEnd);
        assert.equal(slot.channel, "telegram");
      }

      const sorted = [...plan].sort((a, b) => {
        const t = a.scheduled_at.getTime() - b.scheduled_at.getTime();
        return t !== 0 ? t : a.account_id.localeCompare(b.account_id);
      });
      assert.deepEqual(
        plan.map((s) => s.scheduled_at.getTime()),
        sorted.map((s) => s.scheduled_at.getTime())
      );
      assert.equal(
        plan.find((s) => s.account_id === "acc-1")?.account_display_name,
        "Acc 1"
      );
      assert.equal(
        plan.find((s) => s.account_id === "acc-2")?.account_display_name,
        "acc-2"
      );
    });

    it("keeps each account's time stable when another account is added or removed", () => {
      const withAll = buildDailyPlan({
        date: "2026-11-16",
        timezone: TZ,
        enabled: true,
        windows: MORNING,
        countPerDay: 3,
        accounts,
      });
      const withoutSecond = buildDailyPlan({
        date: "2026-11-16",
        timezone: TZ,
        enabled: true,
        windows: MORNING,
        countPerDay: 3,
        accounts: accounts.filter((a) => a.id !== "acc-2"),
      });
      const withExtra = buildDailyPlan({
        date: "2026-11-16",
        timezone: TZ,
        enabled: true,
        windows: MORNING,
        countPerDay: 3,
        accounts: [
          ...accounts,
          { id: "acc-extra", enabled: true, auto_post_enabled: true },
        ],
      });

      const timeOf = (plan: typeof withAll, id: string) =>
        plan.find((s) => s.account_id === id)?.scheduled_at.getTime();

      assert.equal(timeOf(withAll, "acc-1"), timeOf(withoutSecond, "acc-1"));
      assert.equal(timeOf(withAll, "acc-3"), timeOf(withoutSecond, "acc-3"));
      assert.equal(timeOf(withAll, "acc-1"), timeOf(withExtra, "acc-1"));
      assert.equal(timeOf(withAll, "acc-3"), timeOf(withExtra, "acc-3"));
    });

    it("returns [] when enabled=false", () => {
      const plan = buildDailyPlan({
        date: "2026-11-16",
        timezone: TZ,
        enabled: false,
        windows: MORNING,
        countPerDay: 3,
        accounts,
      });
      assert.deepEqual(plan, []);
    });

    it("limits windows by countPerDay", () => {
      const plan = buildDailyPlan({
        date: "2026-11-16",
        timezone: TZ,
        enabled: true,
        windows: DEFAULT_WINDOWS,
        countPerDay: 2,
        accounts: [accounts[0]],
      });

      assert.equal(plan.length, 2);
      assert.deepEqual(
        [...new Set(plan.map((s) => s.window_id))],
        ["morning", "midday"]
      );
    });
  });

  describe("loadDailyPlan", () => {
    it("filters accounts by enabled=true AND auto_post_enabled=true", async () => {
      await upsertAccount(
        { id: "acc-ok", persona: "P", role: "single_woman", enabled: true, auto_post_enabled: true },
        pool
      );
      await upsertAccount(
        { id: "acc-disabled", persona: "P", role: "single_woman", enabled: false, auto_post_enabled: true },
        pool
      );
      await upsertAccount(
        { id: "acc-optout", persona: "P", role: "single_woman", enabled: true, auto_post_enabled: false },
        pool
      );
      await setSetting("auto_dispatch_enabled", true, pool);
      await setSetting("auto_post_timezone", TZ, pool);
      await setSetting("auto_post_windows", MORNING, pool);

      const plan = await loadDailyPlan({ pool, date: "2026-11-16" });
      assert.equal(plan.enabled, true);
      assert.equal(plan.timezone, TZ);
      assert.equal(plan.date, "2026-11-16");
      assert.deepEqual(plan.slots.map((s) => s.account_id), ["acc-ok"]);
    });

    it("returns no slots when auto_dispatch_enabled is off", async () => {
      await upsertAccount(
        { id: "acc-ok", persona: "P", role: "single_woman", enabled: true, auto_post_enabled: true },
        pool
      );
      await setSetting("auto_dispatch_enabled", false, pool);
      await setSetting("auto_post_timezone", TZ, pool);

      const plan = await loadDailyPlan({ pool, date: "2026-11-16" });
      assert.equal(plan.enabled, false);
      assert.deepEqual(plan.slots, []);
    });
  });
});
