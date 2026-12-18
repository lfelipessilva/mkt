import type { FastifyPluginAsync } from "fastify";
import { AppError } from "../../shared/errors.js";
import { getPool } from "../../shared/db/client.js";
import {
  getAllSettings,
  getSetting,
  saveRoutineSettings,
  setSetting,
} from "./store.js";
import {
  resolveAutomationTimezone,
  resolvePostCountPerDay,
  resolvePostWindows,
  validatePostWindows,
  type PostWindow,
} from "../automation/windows.js";

export const settingsRoutes: FastifyPluginAsync = async (app) => {
  // GET /api/v1/settings
  app.get("/", async (_request, reply) => {
    const settings = await getAllSettings();
    return reply.send(settings);
  });

  // GET /api/v1/settings/routine
  app.get("/routine", async (_request, reply) => {
    const settings = await getAllSettings();
    return reply.send({
      count_per_day: resolvePostCountPerDay(settings),
      windows: resolvePostWindows(settings),
      timezone: resolveAutomationTimezone(settings),
    });
  });

  // PUT /api/v1/settings/routine
  app.put("/routine", async (request, reply) => {
    const body = (request.body || {}) as {
      count_per_day?: unknown;
      windows?: unknown;
    };

    const count = body.count_per_day;
    if (
      typeof count !== "number" ||
      !Number.isInteger(count) ||
      count < 1 ||
      count > 6
    ) {
      throw new AppError(
        "count_per_day must be an integer between 1 and 6",
        400,
        "validation_error"
      );
    }

    let windows: PostWindow[];
    try {
      validatePostWindows(body.windows);
      const candidate = body.windows as PostWindow[];
      if (candidate.length > 6) {
        throw new Error("windows must contain at most 6 items");
      }
      windows = candidate;
    } catch (err: any) {
      throw new AppError(
        err?.message || "invalid post windows",
        400,
        "validation_error"
      );
    }

    await saveRoutineSettings(
      { count_per_day: count, windows },
      getPool()
    );

    const settings = await getAllSettings();
    return reply.send({
      count_per_day: count,
      windows,
      timezone: resolveAutomationTimezone(settings),
    });
  });

  // GET /api/v1/settings/:key
  app.get("/:key", async (request, reply) => {
    const { key } = request.params as { key: string };
    const value = await getSetting(key);
    if (value === null) {
      throw new AppError(`Setting '${key}' not found`, 404, "not_found");
    }
    return reply.send({ key, value });
  });

  // PUT /api/v1/settings/:key
  app.put("/:key", async (request, reply) => {
    const { key } = request.params as { key: string };
    const body = (request.body || {}) as { value?: any };
    if (!("value" in body)) {
      throw new AppError("Body must contain 'value'", 400, "validation_error");
    }

    if (key === "auto_post_windows") {
      let windows = body.value;
      if (typeof windows === "string") {
        try {
          windows = JSON.parse(windows);
        } catch {
          throw new AppError("invalid window format: must be valid JSON", 400, "validation_error");
        }
      }
      try {
        validatePostWindows(windows);
      } catch (err: any) {
        throw new AppError(err?.message || "invalid auto_post_windows", 400, "validation_error");
      }
    } else if (key === "auto_post_count_per_day") {
      const count = body.value;
      if (typeof count !== "number" || !Number.isInteger(count) || count < 1 || count > 6) {
        throw new AppError("auto_post_count_per_day must be an integer between 1 and 6", 400, "validation_error");
      }
    } else if (key === "auto_post_timezone") {
      const tz = body.value;
      if (typeof tz !== "string" || tz.trim() === "") {
        throw new AppError("auto_post_timezone must be a non-empty string", 400, "validation_error");
      }
    }

    const updated = await setSetting(key, body.value);
    return reply.send(updated);
  });

  // POST /api/v1/settings/test-dispatch
  app.post("/test-dispatch", async (_request, reply) => {
    return reply.send({
      ok: true,
      message: "Disparo de teste simulado com sucesso",
      timestamp: new Date().toISOString(),
    });
  });
};
