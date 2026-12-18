import { describe, it, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import pg from "pg";
import type { FastifyInstance } from "fastify";
import { runMigrations } from "../../src/shared/db/migrate.js";
import { closePool } from "../../src/shared/db/client.js";
import { buildApp } from "../../src/app.js";
import { upsertAccount } from "../../src/domain/accounts/store.js";
import {
  createCarouselRun,
  createCarouselSlides,
  getCarouselRun,
} from "../../src/domain/runs/store.js";
import {
  getSlotById,
  updateSlot,
} from "../../src/domain/automation/slots.js";
import { setSocialPublisherProvider } from "../../src/domain/dispatch/service.js";
import type { SocialPublisherProvider } from "../../src/domain/social/types.js";
import { approveBufferRun } from "../../src/domain/automation/approve.js";
import { createBot } from "../../src/bot.js";
import type {
  AutomationNotifyEvent,
  NotifyPayload,
} from "../../src/domain/automation/notifications.js";
import type { DispatchCarouselFn } from "../../src/domain/automation/ticker.js";

const { Pool } = pg;

describe("Task 7: Approval API + Telegram callback (spec §5.11 items 22–24)", { timeout: 90000 }, () => {
  let pool: pg.Pool;
  let app: FastifyInstance;
  let tmpOutputDir: string;

  const testToken = "test-approval-token";
  const authHeaders = { authorization: `Bearer ${testToken}` };

  before(async () => {
    process.env.API_TOKEN = testToken;
    const connectionString =
      process.env.DATABASE_URL ||
      "postgresql://luisfelipe@localhost:5432/redhorse_test";
    process.env.DATABASE_URL = connectionString;
    pool = new Pool({ connectionString });
    await runMigrations(pool);

    tmpOutputDir = fs.mkdtempSync(path.join(os.tmpdir(), "task7-output-"));
    process.env.OUTPUT_DIR = tmpOutputDir;
    process.env.SILO_SERVER_URL = "https://silo.example.com";
    process.env.SILO_ACCESS_KEY = "test";
    process.env.SILO_SECRET_KEY = "test";
    process.env.SILO_CAROUSELS_BUCKET = "carousels";

    app = buildApp();
    await app.ready();
  });

  after(async () => {
    setSocialPublisherProvider(null);
    try {
      await pool.query(
        "TRUNCATE routine_slots, dispatch_events, carousel_runs, accounts, app_settings CASCADE;"
      );
    } catch {}
    if (app) await app.close();
    await closePool();
    if (pool) await pool.end();
    if (tmpOutputDir && fs.existsSync(tmpOutputDir)) {
      fs.rmSync(tmpOutputDir, { recursive: true, force: true });
    }
  });

  beforeEach(async () => {
    setSocialPublisherProvider({
      async listConnectedAccounts() {
        return [];
      },
      async publishPost(_req) {
        return {
          externalPostId: "ext-buf-test-123",
          status: "queued",
          postUrl: "https://buffer.com/post/123",
        };
      },
    });

    await pool.query(
      "TRUNCATE routine_slots, dispatch_events, carousel_runs, accounts, app_settings CASCADE;"
    );
  });

  async function createTestRunAndSlot(options: {
    accountId: string;
    windowEnd?: Date;
    slotStatus?: "pending" | "running" | "awaiting_approval" | "done" | "failed" | "skipped";
    lastError?: string;
  }) {
    const accountId = options.accountId;
    await upsertAccount(
      {
        id: accountId,
        persona: "P1",
        role: "single_woman",
        enabled: true,
        auto_post_enabled: true,
        external_account_id: `ext-${accountId}`,
        social_provider: "zernio",
      },
      pool
    );

    const runDir = path.join(tmpOutputDir, accountId, "run_1");
    fs.mkdirSync(runDir, { recursive: true });
    const slide1 = path.join(runDir, "slide_1.jpg");
    fs.writeFileSync(slide1, "fake-image-bytes");

    const run = await createCarouselRun(
      {
        account_id: accountId,
        account_role: "single_woman",
        archetype_title: "Tendências 2026",
        legenda: "Confira as tendências da temporada",
        status: "generated",
        output_dir: runDir,
      },
      pool
    );

    await createCarouselSlides(
      [
        {
          run_id: run.id,
          position: 1,
          storage_path: slide1,
        },
      ],
      pool
    );

    const now = new Date();
    const windowEnd = options.windowEnd || new Date(Date.now() + 2 * 60 * 60 * 1000);

    const inserted = await pool.query(
      `INSERT INTO routine_slots (
         slot_date, window_id, account_id, status, attempts, scheduled_at,
         window_end, run_id, last_error
       ) VALUES ($1, 'morning', $2, $3, 0, $4, $5, $6, $7)
       RETURNING id`,
      [
        now.toISOString().substring(0, 10),
        accountId,
        options.slotStatus || "awaiting_approval",
        now,
        windowEnd,
        run.id,
        options.lastError || null,
      ]
    );
    const slot = (await getSlotById(inserted.rows[0].id, pool))!;

    return { run, slot };
  }

  // =========================================================================
  // Spec §5.11 Item 22: POST /api/v1/automation/runs/:runId/approve
  // =========================================================================
  it("Item 22: POST /api/v1/automation/runs/:runId/approve dispatches to Buffer and marks done; second call returns already: true", async () => {
    const { run, slot } = await createTestRunAndSlot({
      accountId: "acc-approve-22",
    });

    // 1. Call POST /api/v1/automation/runs/:runId/approve
    const res1 = await app.inject({
      method: "POST",
      url: `/api/v1/automation/runs/${run.id}/approve`,
      headers: authHeaders,
    });

    assert.equal(res1.statusCode, 200);
    const body1 = res1.json();
    assert.equal(body1.ok, true);
    assert.ok(body1.run);
    assert.equal(body1.run.id, run.id);
    assert.equal(body1.already, undefined);

    // Slot in DB should be 'done' with approved_at and finished_at set
    const updatedSlot1 = await getSlotById(slot.id, pool);
    assert.equal(updatedSlot1?.status, "done");
    assert.ok(updatedSlot1?.approved_at);
    assert.ok(updatedSlot1?.finished_at);

    // 2. Second call returns already: true (idempotent)
    const res2 = await app.inject({
      method: "POST",
      url: `/api/v1/automation/runs/${run.id}/approve`,
      headers: authHeaders,
    });

    assert.equal(res2.statusCode, 200);
    const body2 = res2.json();
    assert.equal(body2.ok, true);
    assert.equal(body2.already, true);
    assert.ok(body2.run);
  });

  it("Item 22: approveBufferRun sends buffer_accepted notification and custom dispatchFn is triggered", async () => {
    const { run, slot } = await createTestRunAndSlot({
      accountId: "acc-custom-fn",
    });

    let dispatchCalled = 0;
    const dispatchFn: DispatchCarouselFn = async (opts) => {
      dispatchCalled++;
      assert.equal(opts.runId, run.id);
      assert.equal(opts.channel, "zernio");
      assert.equal(opts.triggeredBy, "approval");
      return {
        event: {
          id: "evt-approve-buf",
          run_id: opts.runId,
          channel: "zernio",
          status: "sent",
          triggered_by: "approval",
          request_payload: {},
          response_payload: {},
          sent_at: new Date().toISOString(),
          created_at: new Date().toISOString(),
        },
        run: run as any,
      };
    };

    const notifications: Array<{ event: AutomationNotifyEvent; payload: NotifyPayload }> = [];
    const notifyFn = async (event: AutomationNotifyEvent, payload: NotifyPayload) => {
      notifications.push({ event, payload });
    };

    const result = await approveBufferRun(run.id, {
      pool,
      dispatchFn,
      notifyFn,
    });

    assert.equal(result.ok, true);
    assert.equal(dispatchCalled, 1);

    const slotAfter = await getSlotById(slot.id, pool);
    assert.equal(slotAfter?.status, "done");

    // Notification buffer_accepted was sent
    const bufAccepted = notifications.find((n) => n.event === "buffer_accepted");
    assert.ok(bufAccepted, "buffer_accepted notification must be sent");
    assert.equal(bufAccepted.payload.account, "acc-custom-fn");
    assert.equal(bufAccepted.payload.runId, run.id);

    // Calling again returns already: true without re-calling dispatchFn
    const secondResult = await approveBufferRun(run.id, {
      pool,
      dispatchFn,
      notifyFn,
    });
    assert.equal(secondResult.ok, true);
    assert.equal(secondResult.already, true);
    assert.equal(dispatchCalled, 1, "dispatchFn must NOT be called again when already done");
  });

  it("Item 22: resolves approval dispatch channel from account instead of hardcoding zernio", async () => {
    const { run, slot } = await createTestRunAndSlot({
      accountId: "acc-channel-resolve",
    });
    await upsertAccount(
      {
        id: "acc-channel-resolve",
        role: "single_woman",
        persona: "P1",
        enabled: true,
        auto_post_enabled: true,
        external_account_id: null,
        social_provider: null,
      },
      pool
    );

    let dispatchedChannel: string | null = null;
    const dispatchFn: DispatchCarouselFn = async (opts) => {
      dispatchedChannel = opts.channel;
      return {
        event: {
          id: "evt-channel-resolve",
          run_id: opts.runId,
          channel: opts.channel,
          status: "sent",
          triggered_by: "approval",
          request_payload: {},
          response_payload: {},
          sent_at: new Date().toISOString(),
          created_at: new Date().toISOString(),
        },
        run: run as any,
      };
    };

    await approveBufferRun(run.id, { pool, dispatchFn });
    assert.equal(dispatchedChannel, "telegram");
    const after = await getSlotById(slot.id, pool);
    assert.equal(after?.status, "done");
  });

  it("Item 22: returns 409 slot_not_awaiting_approval when slot is failed or skipped", async () => {
    const { run } = await createTestRunAndSlot({
      accountId: "acc-failed-slot",
      slotStatus: "failed",
      lastError: "algum erro prévio",
    });

    const res = await app.inject({
      method: "POST",
      url: `/api/v1/automation/runs/${run.id}/approve`,
      headers: authHeaders,
    });

    assert.equal(res.statusCode, 409);
    const body = res.json();
    assert.equal(body.error, "slot_not_awaiting_approval");
  });

  it("Item 22: returns 404 when run or slot does not exist", async () => {
    const unknownId = "00000000-0000-0000-0000-000000000000";
    const res = await app.inject({
      method: "POST",
      url: `/api/v1/automation/runs/${unknownId}/approve`,
      headers: authHeaders,
    });

    assert.equal(res.statusCode, 404);
  });

  it("Item 22: when dispatch fails during approval, notifies publish_failed and triggers retry", async () => {
    const { run, slot } = await createTestRunAndSlot({
      accountId: "acc-disp-fail",
    });

    const dispatchFn: DispatchCarouselFn = async () => {
      throw new Error("Buffer API timeout");
    };

    const notifications: Array<{ event: AutomationNotifyEvent; payload: NotifyPayload }> = [];
    const notifyFn = async (event: AutomationNotifyEvent, payload: NotifyPayload) => {
      notifications.push({ event, payload });
    };

    const now = new Date();
    await assert.rejects(
      async () => {
        await approveBufferRun(run.id, {
          pool,
          now,
          dispatchFn,
          notifyFn,
        });
      },
      /Buffer API timeout/
    );

    const slotAfter = await getSlotById(slot.id, pool);
    // Since attempts is 0 and now+5min < window_end, slot goes to pending with retry
    assert.equal(slotAfter?.status, "pending");
    assert.equal(slotAfter?.last_error, "Buffer API timeout");
    assert.equal(
      slotAfter?.scheduled_at.toISOString(),
      new Date(now.getTime() + 5 * 60 * 1000).toISOString()
    );

    const failNotif = notifications.find((n) => n.event === "publish_failed");
    assert.ok(failNotif, "publish_failed notification must be sent");
    assert.equal(failNotif.payload.reason, "Buffer API timeout");
  });

  // =========================================================================
  // Spec §5.11 Item 23: approval after window_end -> 410 and slot skipped
  // =========================================================================
  it("Item 23: approval after window_end -> 410 and slot skipped ('aprovação expirada')", async () => {
    const windowEnd = new Date("2026-11-16T10:00:00.000Z");
    const { run, slot } = await createTestRunAndSlot({
      accountId: "acc-expired-23",
      windowEnd,
    });

    // We make now later than windowEnd
    const nowAfter = new Date("2026-11-16T10:01:00.000Z");

    await assert.rejects(
      async () => {
        await approveBufferRun(run.id, {
          pool,
          now: nowAfter,
        });
      },
      (err: any) => {
        assert.equal(err.statusCode, 410);
        assert.equal(err.code, "approval_expired");
        return true;
      }
    );

    const slotAfter = await getSlotById(slot.id, pool);
    assert.equal(slotAfter?.status, "skipped");
    assert.equal(slotAfter?.last_error, "aprovação expirada");
    assert.ok(slotAfter?.finished_at);

    // Also verify via HTTP route
    // Reset slot back to awaiting_approval with expired window_end to test HTTP route returns 410
    await updateSlot(
      slot.id,
      {
        status: "awaiting_approval",
        window_end: new Date("2020-01-01T00:00:00.000Z"), // definitely in the past
      },
      pool
    );

    const res = await app.inject({
      method: "POST",
      url: `/api/v1/automation/runs/${run.id}/approve`,
      headers: authHeaders,
    });

    assert.equal(res.statusCode, 410);
    const body = res.json();
    assert.equal(body.error, "approval_expired");
  });

  // =========================================================================
  // Spec §5.11 Item 24: callback approve_buffer:<runId> on bot
  // =========================================================================
  it("Item 24: bot callback approve_buffer:<runId> calls approveBufferRun, answers callback and edits message", async () => {
    const { run, slot } = await createTestRunAndSlot({
      accountId: "acc-bot-24",
    });

    const bot = createBot({
      token: "123456:ABC-DEF1234ghIkl-zyx57W2v1u123ew11",
      allowedUserIds: [],
      pool,
      botInfo: {
        id: 123456,
        is_bot: true,
        first_name: "RedHorseBot",
        username: "redhorse_bot",
        can_join_groups: true,
        can_read_all_group_messages: false,
        supports_inline_queries: false,
        can_connect_to_business: false,
        has_main_web_app: false,
      },
    });

    assert.ok(bot, "bot must be created");

    const apiCalls: Array<{ method: string; payload: any }> = [];
    bot.api.config.use(async (_prev, method, payload) => {
      apiCalls.push({ method, payload });
      return { ok: true, result: true } as any;
    });

    // 1. Send callback query approve_buffer:<runId>
    await bot.handleUpdate({
      update_id: 101,
      callback_query: {
        id: "cb-query-1",
        from: { id: 999, is_bot: false, first_name: "Tester" },
        message: {
          message_id: 555,
          chat: { id: 999, type: "private" },
          date: Math.floor(Date.now() / 1000),
          text: "🕐 Aguardando aprovação — @acc-bot-24 — arquétipo: Tendências 2026",
        },
        chat_instance: "ci-101",
        data: `approve_buffer:${run.id}`,
      },
    });

    // Verify slot marked done
    const slotDone = await getSlotById(slot.id, pool);
    assert.equal(slotDone?.status, "done");

    // Verify answerCallbackQuery was called
    const answerCall = apiCalls.find((c) => c.method === "answerCallbackQuery");
    assert.ok(answerCall, "answerCallbackQuery must be called");
    assert.equal(answerCall.payload.callback_query_id, "cb-query-1");

    // Verify editMessageText was called
    const editCall = apiCalls.find((c) => c.method === "editMessageText");
    assert.ok(editCall, "editMessageText must be called");
    assert.equal(editCall.payload.chat_id, 999);
    assert.equal(editCall.payload.message_id, 555);
    assert.match(editCall.payload.text, /Enviado ao TikTok/);

    // 2. Second callback query on same run (already approved)
    apiCalls.length = 0;
    await bot.handleUpdate({
      update_id: 102,
      callback_query: {
        id: "cb-query-2",
        from: { id: 999, is_bot: false, first_name: "Tester" },
        message: {
          message_id: 555,
          chat: { id: 999, type: "private" },
          date: Math.floor(Date.now() / 1000),
          text: editCall.payload.text,
        },
        chat_instance: "ci-101",
        data: `approve_buffer:${run.id}`,
      },
    });

    const secondAnswer = apiCalls.find((c) => c.method === "answerCallbackQuery");
    assert.ok(secondAnswer, "answerCallbackQuery must be called on duplicate");
    assert.match(secondAnswer.payload.text, /já/i);

    // 3. Callback query on expired run
    const { run: expiredRun, slot: expiredSlot } = await createTestRunAndSlot({
      accountId: "acc-bot-exp",
      windowEnd: new Date("2020-01-01T00:00:00.000Z"),
    });

    apiCalls.length = 0;
    await bot.handleUpdate({
      update_id: 103,
      callback_query: {
        id: "cb-query-3",
        from: { id: 999, is_bot: false, first_name: "Tester" },
        message: {
          message_id: 777,
          chat: { id: 999, type: "private" },
          date: Math.floor(Date.now() / 1000),
          text: "🕐 Aguardando aprovação — @acc-bot-exp",
        },
        chat_instance: "ci-103",
        data: `approve_buffer:${expiredRun.id}`,
      },
    });

    const expiredAnswer = apiCalls.find((c) => c.method === "answerCallbackQuery");
    assert.ok(expiredAnswer, "answerCallbackQuery must be called on expired");
    assert.match(expiredAnswer.payload.text, /expirad/i);

    const expiredSlotAfter = await getSlotById(expiredSlot.id, pool);
    assert.equal(expiredSlotAfter?.status, "skipped");
    assert.equal(expiredSlotAfter?.last_error, "aprovação expirada");
  });

  it("Item 22 (concurrency): concurrent calls to approveBufferRun dispatch only once", async () => {
    const { run } = await createTestRunAndSlot({
      accountId: "acc-concurrent",
    });

    let dispatchCount = 0;
    const dispatchFn: DispatchCarouselFn = async (opts) => {
      dispatchCount++;
      // Simulate small async delay during dispatch
      await new Promise((resolve) => setTimeout(resolve, 25));
      return {
        event: {
          id: "evt-concurrent",
          run_id: opts.runId,
          channel: "zernio",
          status: "sent",
          triggered_by: "approval",
          request_payload: {},
          response_payload: {},
          sent_at: new Date().toISOString(),
          created_at: new Date().toISOString(),
        },
        run: run as any,
      };
    };

    const [res1, res2] = await Promise.all([
      approveBufferRun(run.id, { pool, dispatchFn }),
      approveBufferRun(run.id, { pool, dispatchFn }),
    ]);

    assert.equal(dispatchCount, 1, "dispatchFn must be called exactly once across concurrent calls");
    assert.equal(res1.ok, true);
    assert.equal(res2.ok, true);
    // At least one of the responses should indicate already: true or both return ok: true
    const alreadyCount = (res1.already ? 1 : 0) + (res2.already ? 1 : 0);
    assert.equal(alreadyCount, 1, "exactly one caller should receive already: true");
  });

  it("Item 24: bot callback query on dispatch error answers with error and edits message", async () => {
    const { run } = await createTestRunAndSlot({
      accountId: "acc-bot-err",
    });

    const bot = createBot({
      token: "123456:ABC-DEF1234ghIkl-zyx57W2v1u123ew11",
      allowedUserIds: [],
      pool,
      botInfo: {
        id: 123456,
        is_bot: true,
        first_name: "RedHorseBot",
        username: "redhorse_bot",
        can_join_groups: true,
        can_read_all_group_messages: false,
        supports_inline_queries: false,
        can_connect_to_business: false,
        has_main_web_app: false,
      },
      approveBufferRunFn: async () => {
        throw new Error("Buffer network unreachable");
      },
    });

    const apiCalls: Array<{ method: string; payload: any }> = [];
    bot!.api.config.use(async (_prev, method, payload) => {
      apiCalls.push({ method, payload });
      return { ok: true, result: true } as any;
    });

    await bot!.handleUpdate({
      update_id: 104,
      callback_query: {
        id: "cb-query-err",
        from: { id: 999, is_bot: false, first_name: "Tester" },
        message: {
          message_id: 888,
          chat: { id: 999, type: "private" },
          date: Math.floor(Date.now() / 1000),
          text: "🕐 Aguardando aprovação — @acc-bot-err",
        },
        chat_instance: "ci-104",
        data: `approve_buffer:${run.id}`,
      },
    });

    const answerCall = apiCalls.find((c) => c.method === "answerCallbackQuery");
    assert.ok(answerCall);
    assert.match(answerCall.payload.text, /Buffer network unreachable/);

    const editCall = apiCalls.find((c) => c.method === "editMessageText");
    assert.ok(editCall);
    assert.match(editCall.payload.text, /❌ Falha ao enviar ao TikTok/);
  });

  it("Item 24: bot callback query with unrelated data answers callback query to clear spinner", async () => {
    const bot = createBot({
      token: "123456:ABC-DEF1234ghIkl-zyx57W2v1u123ew11",
      allowedUserIds: [],
      pool,
      botInfo: {
        id: 123456,
        is_bot: true,
        first_name: "RedHorseBot",
        username: "redhorse_bot",
        can_join_groups: true,
        can_read_all_group_messages: false,
        supports_inline_queries: false,
        can_connect_to_business: false,
        has_main_web_app: false,
      },
    });

    const apiCalls: Array<{ method: string; payload: any }> = [];
    bot!.api.config.use(async (_prev, method, payload) => {
      apiCalls.push({ method, payload });
      return { ok: true, result: true } as any;
    });

    await bot!.handleUpdate({
      update_id: 105,
      callback_query: {
        id: "cb-query-other",
        from: { id: 999, is_bot: false, first_name: "Tester" },
        message: {
          message_id: 999,
          chat: { id: 999, type: "private" },
          date: Math.floor(Date.now() / 1000),
          text: "Other message",
        },
        chat_instance: "ci-105",
        data: "some_other_action:123",
      },
    });

    const answerCall = apiCalls.find((c) => c.method === "answerCallbackQuery");
    assert.ok(answerCall, "answerCallbackQuery must be called to dismiss the spinner for unrelated callbacks");
  });

  it("P1: approveBufferRun sets started_at=now on approval claim so failStaleRunningSlots won't fail it mid-dispatch", async () => {
    const pastStartedAt = new Date(Date.now() - 30 * 60 * 1000); // 30 min ago
    const { run, slot } = await createTestRunAndSlot({
      accountId: "acc-started-at-test",
    });
    // Set started_at in the past
    await updateSlot(slot.id, { started_at: pastStartedAt }, pool);

    const now = new Date();
    await approveBufferRun(run.id, {
      pool,
      now,
    });

    const updated = await getSlotById(slot.id, pool);
    assert.equal(updated?.status, "done");
    assert.ok(updated?.started_at);
    assert.equal(
      updated?.started_at.getTime(),
      now.getTime(),
      "started_at must be reset to now on approval claim"
    );
  });

  it("P2: bot 409 path calls editMessageText and answerCallbackQuery", async () => {
    const { run } = await createTestRunAndSlot({
      accountId: "acc-bot-409",
      slotStatus: "failed",
      lastError: "geração anterior falhou",
    });

    const bot = createBot({
      token: "123456:ABC-DEF1234ghIkl-zyx57W2v1u123ew11",
      allowedUserIds: [],
      pool,
      botInfo: {
        id: 123456,
        is_bot: true,
        first_name: "RedHorseBot",
        username: "redhorse_bot",
        can_join_groups: true,
        can_read_all_group_messages: false,
        supports_inline_queries: false,
        can_connect_to_business: false,
        has_main_web_app: false,
      },
    });

    const apiCalls: Array<{ method: string; payload: any }> = [];
    bot!.api.config.use(async (_prev, method, payload) => {
      apiCalls.push({ method, payload });
      return { ok: true, result: true } as any;
    });

    await bot!.handleUpdate({
      update_id: 106,
      callback_query: {
        id: "cb-query-409",
        from: { id: 999, is_bot: false, first_name: "Tester" },
        message: {
          message_id: 889,
          chat: { id: 999, type: "private" },
          date: Math.floor(Date.now() / 1000),
          text: "🕐 Aguardando aprovação — @acc-bot-409",
        },
        chat_instance: "ci-106",
        data: `approve_buffer:${run.id}`,
      },
    });

    const answerCall = apiCalls.find((c) => c.method === "answerCallbackQuery");
    assert.ok(answerCall, "answerCallbackQuery must be called on 409");
    assert.match(answerCall.payload.text, /não está aguardando aprovação/i);

    const editCall = apiCalls.find((c) => c.method === "editMessageText");
    assert.ok(editCall, "editMessageText must be called on 409 per spec §5.4.1");
    assert.match(editCall.payload.text, /não está aguardando aprovação/i);
  });

  it("P3: HTTP POST /api/v1/automation/runs/:runId/approve handles dispatch failure and returns error while slot retries", async () => {
    const { run, slot } = await createTestRunAndSlot({
      accountId: "acc-http-fail",
    });

    setSocialPublisherProvider({
      async listConnectedAccounts() {
        return [];
      },
      async publishPost() {
        return {
          status: "failed",
          errorMessage: "Buffer rejected post: invalid media aspect ratio",
        };
      },
    });

    const res = await app.inject({
      method: "POST",
      url: `/api/v1/automation/runs/${run.id}/approve`,
      headers: authHeaders,
    });

    assert.notEqual(res.statusCode, 200, "Should return an error status code on dispatch failure");

    const slotAfter = await getSlotById(slot.id, pool);
    assert.equal(slotAfter?.status, "pending", "Slot must be placed in pending retry on dispatch failure");
    assert.match(slotAfter?.last_error || "", /Buffer rejected post/);
  });
});

