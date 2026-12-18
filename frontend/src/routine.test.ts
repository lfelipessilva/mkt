import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import {
  setToken,
  clearToken,
  getRoutineSettings,
  saveRoutineSettings,
} from "./api";
import { validateWindows } from "./tabs/RoutinePage";
import type { PostWindow } from "./types";

describe("Routine API (frontend)", () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    setToken("dev-token");
  });

  afterEach(() => {
    clearToken();
    globalThis.fetch = originalFetch;
  });

  it("getRoutineSettings sends GET /api/v1/settings/routine with token", async () => {
    let requestedUrl = "";
    let requestedMethod = "";
    let authHeader = "";

    globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
      requestedUrl = String(url);
      requestedMethod = init?.method || "GET";
      const headers = new Headers(init?.headers);
      authHeader = headers.get("Authorization") || "";
      return new Response(
        JSON.stringify({
          count_per_day: 2,
          windows: [{ id: "morning", start: "07:00", end: "09:00" }],
          timezone: "America/Sao_Paulo",
        }),
        {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }
      );
    }) as typeof fetch;

    const routine = await getRoutineSettings();
    assert.equal(requestedUrl, "/api/v1/settings/routine");
    assert.equal(requestedMethod, "GET");
    assert.equal(authHeader, "Bearer dev-token");
    assert.deepEqual(routine, {
      count_per_day: 2,
      windows: [{ id: "morning", start: "07:00", end: "09:00" }],
      timezone: "America/Sao_Paulo",
    });
  });

  it("saveRoutineSettings sends PUT /api/v1/settings/routine with JSON body", async () => {
    let requestedUrl = "";
    let requestedMethod = "";
    let bodySent = "";

    const payload = {
      count_per_day: 3,
      windows: [
        { id: "morning", start: "07:00", end: "09:00" },
        { id: "window_abc_2", start: "14:00", end: "16:00" },
      ],
    };

    globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
      requestedUrl = String(url);
      requestedMethod = init?.method || "GET";
      bodySent = String(init?.body || "");
      return new Response(
        JSON.stringify({
          ...payload,
          timezone: "America/Sao_Paulo",
        }),
        {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }
      );
    }) as typeof fetch;

    const routine = await saveRoutineSettings(payload);
    assert.equal(requestedUrl, "/api/v1/settings/routine");
    assert.equal(requestedMethod, "PUT");
    assert.deepEqual(JSON.parse(bodySent), payload);
    assert.equal(routine.timezone, "America/Sao_Paulo");
    assert.deepEqual(routine.windows, payload.windows);
  });
});

describe("validateWindows", () => {
  const window = (id: string, start: string, end: string): PostWindow => ({
    id,
    start,
    end,
  });

  it("returns no errors for valid, non-overlapping windows", () => {
    assert.deepEqual(
      validateWindows([
        window("morning", "07:00", "09:00"),
        window("midday", "11:30", "12:30"),
        window("evening", "18:00", "20:00"),
      ]),
      {}
    );
  });

  it("allows touching windows (previous end equals next start)", () => {
    assert.deepEqual(
      validateWindows([
        window("a", "07:00", "09:00"),
        window("b", "09:00", "10:00"),
      ]),
      {}
    );
  });

  it("reports an error when there are no windows", () => {
    const errors = validateWindows([]);
    assert.ok(Object.keys(errors).length > 0);
  });

  it("reports invalid HH:mm formats", () => {
    const errors = validateWindows([
      window("a", "7:00", "09:00"),
      window("b", "10:00", "25:00"),
    ]);
    assert.ok(errors[0]);
    assert.ok(errors[1]);
  });

  it("reports start not before end", () => {
    const errors = validateWindows([
      window("a", "10:00", "08:00"),
      window("b", "12:00", "12:00"),
    ]);
    assert.ok(errors[0]);
    assert.ok(errors[1]);
  });

  it("reports an error when there are more than 6 windows", () => {
    const windows = Array.from({ length: 7 }, (_, i) =>
      window(`w${i}`, `${String(i * 2).padStart(2, "0")}:00`, `${String(i * 2 + 1).padStart(2, "0")}:00`)
    );
    const errors = validateWindows(windows);
    assert.ok(errors[6]);
    assert.equal(errors[0], undefined);
  });

  it("reports overlapping windows on both involved rows", () => {
    const errors = validateWindows([
      window("a", "07:00", "10:00"),
      window("b", "09:00", "11:00"),
      window("c", "18:00", "20:00"),
    ]);
    assert.ok(errors[0]);
    assert.ok(errors[1]);
    assert.equal(errors[2], undefined);
  });
});
