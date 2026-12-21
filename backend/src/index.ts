import dotenv from "dotenv";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildApp } from "./app.js";
import { scanSiloMediaToDb } from "./domain/media/store.js";
import { isSiloEnabled } from "./shared/storage/silo.js";
import { createBot } from "./bot.js";
import { startCron } from "./cron.js";
import { logError, logInfo, logWarn } from "./shared/logger.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// Load .env from backend directory or workspace root
dotenv.config({ path: path.resolve(__dirname, "../../.env") });
dotenv.config();

const port = Number(process.env.PORT) || 3000;
const host = process.env.HOST || "0.0.0.0";

// Keep the process alive on stray async rejections so a single unexpected
// failure cannot take the whole service down; log enough detail to debug it.
process.on("unhandledRejection", (reason) => {
  logError("process", "unhandledRejection", { err: reason });
});

process.on("uncaughtException", (err) => {
  logError("process", "uncaughtException", { err });
});

export const app = buildApp();

export async function start() {
  try {
    // Scan media into database on dev startup if Silo enabled
    if (process.env.NODE_ENV !== "test" && process.env.NODE_ENV !== "production") {
      try {
        if (isSiloEnabled()) {
          const scanned = await scanSiloMediaToDb();
          logInfo("media.scan", "initial dev scan completed", { scanned });
        }
      } catch (scanErr) {
        logWarn("media.scan", "initial dev scan skipped or failed", { err: scanErr });
      }
    }

    await app.listen({ port, host });
    logInfo("server", "listening", { host, port });

    // Start Telegram bot and Cron schedule if configured and not in test
    if (process.env.NODE_ENV !== "test") {
      try {
        const bot = createBot();
        if (bot) {
          bot.start().catch((botErr) => {
            logError("telegram.bot", "polling stopped with error", { err: botErr });
          });
          logInfo("telegram.bot", "bot started");
        } else {
          logInfo("telegram.bot", "TELEGRAM_BOT_TOKEN not provided, bot skipped");
        }
      } catch (botInitErr) {
        logError("telegram.bot", "failed to initialize bot", { err: botInitErr });
      }

      try {
        startCron();
        logInfo("cron", "scheduled jobs started");
      } catch (cronErr) {
        logError("cron", "failed to start cron", { err: cronErr });
      }
    }
  } catch (err) {
    logError("server", "failed to start", { err });
    process.exit(1);
  }
}

if (process.env.NODE_ENV !== "test") {
  start();
}
