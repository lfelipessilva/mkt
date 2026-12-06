import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import { runMigrations } from "../../src/shared/db/migrate.js";
import { closePool } from "../../src/shared/db/client.js";
import { upsertAccount } from "../../src/domain/accounts/store.js";
import { replaceArchetypesForScope } from "../../src/domain/archetypes/store.js";
import { replaceBaitsForScope } from "../../src/domain/baits/store.js";
import { upsertMediaAsset } from "../../src/domain/media/store.js";
import { createCarouselRun } from "../../src/domain/runs/store.js";
import {
  intrigaSeedKey,
  loadBaitUsageForAccount,
  selectCarouselForAccount,
} from "../../src/pipeline/select.js";

const { Pool } = pg;
const here = path.dirname(fileURLToPath(import.meta.url));
const library = JSON.parse(
  fs.readFileSync(path.resolve(here, "../../../config/intriga.json"), "utf8")
) as Record<string, string[]>;
const intrigueBaits = Object.entries(library).flatMap(([family, seeds]) =>
  seeds.map((body) => ({ body, family }))
);

describe("pipeline: bait history comes from previous runs", { timeout: 60000 }, () => {
  let container: StartedPostgreSqlContainer | null = null;
  let pool: pg.Pool;
  const accountId = "acc_bait_history";

  before(async () => {
    let connectionString = process.env.TEST_DATABASE_URL;

    if (!connectionString) {
      container = await new PostgreSqlContainer("postgres:16-alpine").start();
      connectionString = container.getConnectionUri();
      process.env.DATABASE_URL = connectionString;
    }

    pool = new Pool({ connectionString });
    await runMigrations(pool);

    await upsertAccount(
      {
        id: accountId,
        persona: "Mulher que mora sozinha",
        role: "single_woman",
        enabled: true,
      },
      pool
    );

    await replaceArchetypesForScope(
      "shared",
      [{ title: "Título base", sort_order: 1, active: true }],
      pool
    );
    await replaceBaitsForScope("shared", intrigueBaits, pool);

    await upsertMediaAsset(
      {
        scope: "single_woman",
        category: "cover",
        storage_path: "media/single_woman/cover/bait_hist_cover.jpg",
        filename: "bait_hist_cover.jpg",
      },
      pool
    );
    for (const name of ["cozinha_1.jpg", "mercado_1.jpg", "despensa_1.jpg"]) {
      await upsertMediaAsset(
        {
          scope: "single_woman",
          category: "random",
          storage_path: `media/single_woman/random/${name}`,
          filename: name,
        },
        pool
      );
    }
    await upsertMediaAsset(
      {
        scope: "listo",
        category: "listo",
        storage_path: "media/listo/bait_hist_listo.jpg",
        filename: "bait_hist_listo.jpg",
      },
      pool
    );
  });

  after(async () => {
    await closePool();
    if (pool) await pool.end();
    if (container) await container.stop();
  });

  async function insertRun(input: {
    baitBody?: string | null;
    baitFamily?: string | null;
    baitSeed?: string | null;
    minutesAgo: number;
  }): Promise<void> {
    await pool.query(
      `INSERT INTO carousel_runs
         (account_id, account_role, archetype_title, bait_body, bait_family, bait_seed, legenda, status, created_at)
       VALUES ($1, 'single_woman', 'Título base', $2, $3, $4, 'legenda', 'generated', NOW() - ($5 * INTERVAL '1 minute'))`,
      [
        accountId,
        input.baitBody ?? null,
        input.baitFamily ?? null,
        input.baitSeed ?? null,
        input.minutesAgo,
      ]
    );
  }

  it("carrega o histórico de baits do post anterior a partir de carousel_runs", async () => {
    const seed = "essa cozinha ficou pronta em 1 fim de semana";
    await insertRun({ baitFamily: "tempo", baitSeed: seed, minutesAgo: 10 });
    await insertRun({ baitBody: "a regra do primeiro gole", minutesAgo: 5 });

    const usage = await loadBaitUsageForAccount(accountId, 7, pool);
    assert.deepEqual(
      (usage.baits || []).map((entry) => entry.bait),
      [
        "intriga:tempo",
        `intriga:${intrigaSeedKey("tempo", seed)}`,
        "a regra do primeiro gole",
      ]
    );
  });

  it("post N+1 não repete a família de intriga usada no post N", async () => {
    const selection = await selectCarouselForAccount(accountId, {
      pool,
      randomCount: 3,
    });

    assert.equal(selection.baitTrigger, null);
    assert.equal(selection.lastBaitFamily, "tempo");
    assert.ok(selection.baitFamily);
    assert.notEqual(selection.baitFamily, "tempo");
    assert.ok(selection.baitSeed);
    assert.ok(library[selection.baitFamily!]!.includes(selection.baitSeed!));
  });

  it("post N+1 não repete o gatilho de mistério usado no post N", async () => {
    await replaceBaitsForScope(
      "shared",
      [{ body: "a regra do primeiro gole" }, { body: "a regra do segundo café" }],
      pool
    );
    await insertRun({
      baitBody: "a regra do primeiro gole",
      minutesAgo: 1,
    });

    const originalRandom = Math.random;
    Math.random = () => 0.1; // força o ramo de mistério (0.1 < 0.5)
    try {
      const selection = await selectCarouselForAccount(accountId, {
        pool,
        randomCount: 3,
      });

      assert.equal(selection.baitFamily, null);
      assert.equal(selection.baitTrigger, "a regra do segundo café");
    } finally {
      Math.random = originalRandom;
    }
  });

  it("persiste a família de intriga no run para o post seguinte", async () => {
    const run = await createCarouselRun(
      {
        account_id: accountId,
        account_role: "single_woman",
        archetype_title: "Título base",
        bait_family: "contradicao",
        bait_seed: "isso aqui era um depósito até março",
        legenda: "legenda",
        status: "generated",
      },
      pool
    );

    assert.equal(run.bait_family, "contradicao");
    assert.equal(run.bait_seed, "isso aqui era um depósito até março");
    const usage = await loadBaitUsageForAccount(accountId, 7, pool);
    assert.ok(
      (usage.baits || []).some((entry) => entry.bait === "intriga:contradicao")
    );
    assert.ok(
      (usage.baits || []).some(
        (entry) =>
          entry.bait ===
          `intriga:${intrigaSeedKey("contradicao", "isso aqui era um depósito até março")}`
      )
    );
  });
});
