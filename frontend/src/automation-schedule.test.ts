import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import {
  setToken,
  clearToken,
  updateAccount,
} from "./api";
import type { PostWindow } from "./types";

describe("Task 12: Agenda panel, settings & account toggle (TDD)", () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    setToken("test-token-task-12");
  });

  afterEach(() => {
    clearToken();
    globalThis.fetch = originalFetch;
  });

  describe("Account toggle: auto_post_enabled (spec §5.9.4 / Task 12)", () => {
    it("allows updating auto_post_enabled via updateAccount", async () => {
      let requestedUrl = "";
      let requestedMethod = "";
      let requestedBody = "";

      globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
        requestedUrl = String(url);
        requestedMethod = init?.method || "GET";
        requestedBody = String(init?.body || "");
        return new Response(
          JSON.stringify({
            id: "acc_toggle",
            auto_post_enabled: false,
          }),
          {
            status: 200,
            headers: { "Content-Type": "application/json" },
          }
        );
      }) as typeof fetch;

      const res = await updateAccount("acc_toggle", { auto_post_enabled: false });
      assert.equal(requestedUrl, "/api/v1/accounts/acc_toggle");
      assert.equal(requestedMethod, "PATCH");
      assert.deepEqual(JSON.parse(requestedBody), { auto_post_enabled: false });
      assert.equal(res.auto_post_enabled, false);
    });
  });

  describe("Schedule settings configuration (Task 12)", () => {
    it("allows saving auto_post_timezone via updateSetting", async () => {
      let requestedUrl = "";
      let requestedMethod = "";
      let requestedBody = "";

      globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
        requestedUrl = String(url);
        requestedMethod = init?.method || "GET";
        requestedBody = String(init?.body || "");
        return new Response(
          JSON.stringify({
            key: "auto_post_timezone",
            value: "America/Manaus",
            updated_at: new Date().toISOString(),
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }) as typeof fetch;

      const { updateSetting } = await import("./api");
      const res = await updateSetting("auto_post_timezone", "America/Manaus");
      assert.equal(requestedUrl, "/api/v1/settings/auto_post_timezone");
      assert.equal(requestedMethod, "PUT");
      assert.deepEqual(JSON.parse(requestedBody), { value: "America/Manaus" });
      assert.equal(res.value, "America/Manaus");
    });

    it("allows saving auto_post_count_per_day via updateSetting", async () => {
      let requestedUrl = "";
      let requestedMethod = "";
      let requestedBody = "";

      globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
        requestedUrl = String(url);
        requestedMethod = init?.method || "GET";
        requestedBody = String(init?.body || "");
        return new Response(
          JSON.stringify({
            key: "auto_post_count_per_day",
            value: 2,
            updated_at: new Date().toISOString(),
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }) as typeof fetch;

      const { updateSetting } = await import("./api");
      const res = await updateSetting("auto_post_count_per_day", 2);
      assert.equal(requestedUrl, "/api/v1/settings/auto_post_count_per_day");
      assert.equal(requestedMethod, "PUT");
      assert.deepEqual(JSON.parse(requestedBody), { value: 2 });
      assert.equal(res.value, 2);
    });

    it("allows saving auto_post_windows via updateSetting", async () => {
      let requestedUrl = "";
      let requestedMethod = "";
      let requestedBody = "";

      globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
        requestedUrl = String(url);
        requestedMethod = init?.method || "GET";
        requestedBody = String(init?.body || "");
        return new Response(
          JSON.stringify({
            key: "auto_post_windows",
            value: [
              { id: "morning", start: "08:00", end: "10:00" },
              { id: "evening", start: "19:00", end: "21:00" },
            ],
            updated_at: new Date().toISOString(),
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }) as typeof fetch;

      const { updateSetting } = await import("./api");
      const customWindows: PostWindow[] = [
        { id: "morning", start: "08:00", end: "10:00" },
        { id: "evening", start: "19:00", end: "21:00" },
      ];
      const res = await updateSetting("auto_post_windows", customWindows);
      assert.equal(requestedUrl, "/api/v1/settings/auto_post_windows");
      assert.equal(requestedMethod, "PUT");
      assert.deepEqual(JSON.parse(requestedBody), { value: customWindows });
      assert.deepEqual(res.value, customWindows);
    });
  });
});
