import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";
import type { Pool } from "pg";
import { getPool, closePool } from "../src/shared/db/client.js";
import { upsertIntrigaBait } from "../src/domain/baits/store.js";
import {
  INTRIGA_FAMILIES,
  type IntrigaFamily,
} from "../src/domain/baits/families.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, "../../.env") });
dotenv.config({ path: path.resolve(__dirname, "../.env") });
dotenv.config();

export interface SeedIntrigaOptions {
  configDir?: string;
  pool?: Pool;
}

export interface SeedIntrigaResult {
  inserted: number;
  updated: number;
  existing: number;
  perFamily: Partial<Record<IntrigaFamily, number>>;
}

interface IntrigaSeed {
  body: string;
  family: IntrigaFamily;
}

async function fileExists(filePath: string): Promise<boolean> {
  try {
    const stat = await fs.stat(filePath);
    return stat.isFile();
  } catch {
    return false;
  }
}

export async function seedIntriga(
  options: SeedIntrigaOptions = {}
): Promise<SeedIntrigaResult> {
  const configDir =
    options.configDir ||
    process.env.CONFIG_DIR ||
    path.resolve(__dirname, "../../config");

  const result: SeedIntrigaResult = {
    inserted: 0,
    updated: 0,
    existing: 0,
    perFamily: {},
  };

  const intrigaFile = path.join(configDir, "intriga.json");
  if (!(await fileExists(intrigaFile))) {
    console.log(
      `[db:seed:intriga] ${intrigaFile} not found. Nothing to seed.`
    );
    return result;
  }

  if (!options.pool && !process.env.DATABASE_URL) {
    throw new Error(
      "[db:seed:intriga] DATABASE_URL is not set. Configure it in .env or the environment."
    );
  }

  const p = options.pool || getPool();

  const rawContent = await fs.readFile(intrigaFile, "utf-8");
  const rawData = JSON.parse(rawContent) as unknown;

  // Mesma validação do seed completo: apenas strings não vazias, uma vez só
  // por body (case-insensitive), respeitando a ordem das famílias.
  const seen = new Set<string>();
  const seeds: IntrigaSeed[] = [];

  if (rawData && typeof rawData === "object" && !Array.isArray(rawData)) {
    for (const family of INTRIGA_FAMILIES) {
      const list = (rawData as Record<string, unknown>)[family];
      if (!Array.isArray(list)) continue;

      for (const item of list) {
        const body = typeof item === "string" ? item.trim() : "";
        if (!body) continue;

        const key = body.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        seeds.push({ body, family });
      }
    }
  }

  for (const seed of seeds) {
    const outcome = await upsertIntrigaBait(seed.body, seed.family, p);
    result[outcome.status] += 1;
    result.perFamily[seed.family] = (result.perFamily[seed.family] ?? 0) + 1;
  }

  return result;
}

// CLI entrypoint
const isMain =
  process.argv[1] &&
  fileURLToPath(import.meta.url) === path.resolve(process.argv[1]);

if (isMain) {
  (async () => {
    try {
      console.log("[db:seed:intriga] Seeding intrigue baits...");
      const result = await seedIntriga();
      const total = result.inserted + result.updated + result.existing;

      console.log(
        `[db:seed:intriga] Completed: ${result.inserted} inserted, ${result.updated} updated, ${result.existing} already existed (${total} seeds).`
      );
      console.log(
        `[db:seed:intriga] By family: ${INTRIGA_FAMILIES.map(
          (family) => `${family}=${result.perFamily[family] ?? 0}`
        ).join(", ")}`
      );

      await closePool();
      process.exit(0);
    } catch (err) {
      console.error("[db:seed:intriga] Seed failed:", err);
      await closePool().catch(() => {});
      process.exit(1);
    }
  })();
}
