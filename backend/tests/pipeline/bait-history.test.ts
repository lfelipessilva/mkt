import { describe, it, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import pg from "pg";
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import { runMigrations } from "../../src/shared/db/migrate.js";
import { closePool } from "../../src/shared/db/client.js";
import { upsertAccount } from "../../src/domain/accounts/store.js";
import { replaceContentItemsForScope } from "../../src/domain/content/items/store.js";
import { upsertMediaAsset } from "../../src/domain/media/store.js";
import { createCarouselRun } from "../../src/domain/runs/store.js";
import {
  loadBaitUsageForAccount,
  selectCarouselForAccount,
} from "../../src/pipeline/select.js";

const { Pool } = pg;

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

  beforeEach(async () => {
    await pool.query(
      "TRUNCATE TABLE carousel_slides, carousel_runs, generation_jobs, content_items CASCADE;"
    );
    await replaceContentItemsForScope(
      "shared",
      "archetype",
      [{ text: "Título base", sort_order: 1, active: true }],
      pool
    );
    await replaceContentItemsForScope(
      "shared",
      "bait",
      [
        { text: "a regra do primeiro gole", sort_order: 0, active: true },
        { text: "a regra do segundo café", sort_order: 1, active: true },
        { text: "o truque da toalha", sort_order: 2, active: true },
      ],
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
    status?: string;
    minutesAgo: number;
  }): Promise<void> {
    await pool.query(
      `INSERT INTO carousel_runs
         (account_id, account_role, archetype_title, bait_body, legenda, status, created_at)
       VALUES ($1, 'single_woman', 'Título base', $2, 'legenda', $3, NOW() - ($4 * INTERVAL '1 minute'))`,
      [
        accountId,
        input.baitBody ?? null,
        input.status ?? "generated",
        input.minutesAgo,
      ]
    );
  }

  it("loads bait history from carousel_runs.bait_body", async () => {
    await insertRun({ baitBody: "a regra do primeiro gole", minutesAgo: 10 });
    await insertRun({ baitBody: "o truque da toalha", minutesAgo: 5 });
    await insertRun({ baitBody: "a regra do segundo café", status: "failed", minutesAgo: 4 });
    await insertRun({ baitBody: null, minutesAgo: 3 });

    const usage = await loadBaitUsageForAccount(accountId, 7, pool);
    assert.deepEqual(
      (usage.baits || []).map((entry) => entry.bait),
      ["a regra do primeiro gole", "o truque da toalha"]
    );
  });

  it("post N+1 does not repeat recent baits when using a bait trigger", async () => {
    await insertRun({ baitBody: "a regra do primeiro gole", minutesAgo: 1 });

    const originalRandom = Math.random;
    Math.random = () => 0.1; // força o ramo de escolha de bait (0.1 < 0.5)
    try {
      const selection = await selectCarouselForAccount(accountId, {
        pool,
        randomCount: 3,
      });

      assert.ok(selection.baitTrigger);
      assert.notEqual(selection.baitTrigger, "a regra do primeiro gole");
      assert.ok(
        ["a regra do segundo café", "o truque da toalha"].includes(selection.baitTrigger!)
      );
    } finally {
      Math.random = originalRandom;
    }
  });

  it("post without bait trigger keeps baitTrigger null", async () => {
    await insertRun({ baitBody: "a regra do primeiro gole", minutesAgo: 1 });

    const originalRandom = Math.random;
    Math.random = () => 0.9; // 0.9 >= 0.5 -> sem bait
    try {
      const selection = await selectCarouselForAccount(accountId, {
        pool,
        randomCount: 3,
      });

      assert.equal(selection.baitTrigger, null);
    } finally {
      Math.random = originalRandom;
    }
  });

  it("persists bait_body in the run and exposes it to history", async () => {
    const run = await createCarouselRun(
      {
        account_id: accountId,
        account_role: "single_woman",
        archetype_title: "Título base",
        bait_body: "o truque da toalha",
        legenda: "legenda",
        status: "generated",
      },
      pool
    );

    assert.equal(run.bait_body, "o truque da toalha");
    assert.ok(!("bait_family" in run));
    assert.ok(!("bait_seed" in run));

    const usage = await loadBaitUsageForAccount(accountId, 7, pool);
    assert.ok((usage.baits || []).some((entry) => entry.bait === "o truque da toalha"));
  });
});
