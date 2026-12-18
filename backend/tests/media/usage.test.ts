import { describe, it, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import pg from "pg";
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import { runMigrations } from "../../src/shared/db/migrate.js";
import { closePool } from "../../src/shared/db/client.js";
import { upsertAccount } from "../../src/domain/accounts/store.js";
import { replaceContentItemsForScope } from "../../src/domain/content/items/store.js";
import {
  recentlyUsedFilenames,
  upsertMediaAsset,
} from "../../src/domain/media/store.js";
import {
  available,
  getUsageDays,
  selectCarouselForAccount,
} from "../../src/pipeline/select.js";

const { Pool } = pg;

describe("Task 10: Usage in Postgres & rotation", { timeout: 60000 }, () => {
  let container: StartedPostgreSqlContainer | null = null;
  let pool: pg.Pool;
  let tmpMediaDir: string;

  before(async () => {
    let connectionString = process.env.TEST_DATABASE_URL;

    if (!connectionString) {
      container = await new PostgreSqlContainer("postgres:16-alpine").start();
      connectionString = container.getConnectionUri();
      process.env.DATABASE_URL = connectionString;
    }

    pool = new Pool({ connectionString });
    await runMigrations(pool);

    // Create temporary media root with files
    tmpMediaDir = fs.mkdtempSync(path.join(os.tmpdir(), "usage-test-media-"));

    const dirs = [
      path.join(tmpMediaDir, "single_woman", "capas"),
      path.join(tmpMediaDir, "single_woman", "aleatorias"),
      path.join(tmpMediaDir, "shared", "aleatorias"),
      path.join(tmpMediaDir, "shared", "listo"),
    ];
    for (const d of dirs) {
      fs.mkdirSync(d, { recursive: true });
    }

    fs.writeFileSync(path.join(tmpMediaDir, "single_woman", "capas", "woman_capa_1.jpg"), "dummy");
    fs.writeFileSync(path.join(tmpMediaDir, "single_woman", "capas", "woman_capa_2.jpg"), "dummy");
    fs.writeFileSync(path.join(tmpMediaDir, "single_woman", "aleatorias", "woman_aleat_1.jpg"), "dummy");
    fs.writeFileSync(path.join(tmpMediaDir, "single_woman", "aleatorias", "woman_aleat_2.jpg"), "dummy");
    fs.writeFileSync(path.join(tmpMediaDir, "shared", "aleatorias", "shared_aleat_1.jpg"), "dummy");
    fs.writeFileSync(path.join(tmpMediaDir, "shared", "aleatorias", "shared_aleat_2.jpg"), "dummy");
    fs.writeFileSync(path.join(tmpMediaDir, "shared", "listo", "listo_1.png"), "dummy");
    fs.writeFileSync(path.join(tmpMediaDir, "shared", "listo", "listo_2.png"), "dummy");
  });

  beforeEach(async () => {
    await pool.query("TRUNCATE TABLE carousel_slides, carousel_runs, media_assets, accounts CASCADE;");
  });

  async function insertRun(options: {
    accountId: string;
    role?: string;
    status?: string;
    generatedAt?: Date;
  }): Promise<string> {
    const res = await pool.query(
      `INSERT INTO carousel_runs (account_id, account_role, archetype_title, legenda, status, generated_at)
       VALUES ($1, $2, 'Arquetipo Teste', 'Legenda Teste', $3, $4)
       RETURNING id`,
      [
        options.accountId,
        options.role ?? "single_woman",
        options.status ?? "generated",
        options.generatedAt ?? new Date(),
      ]
    );
    return res.rows[0].id;
  }

  async function insertSlide(
    runId: string,
    position: number,
    mediaId: string | null
  ): Promise<void> {
    await pool.query(
      `INSERT INTO carousel_slides (run_id, position, storage_path, media_id)
       VALUES ($1, $2, $3, $4)`,
      [runId, position, `output/run/${runId}/slide_${position}.jpg`, mediaId]
    );
  }

  after(async () => {
    await closePool();
    if (pool) {
      await pool.end();
    }
    if (container) {
      await container.stop();
    }
    if (tmpMediaDir && fs.existsSync(tmpMediaDir)) {
      fs.rmSync(tmpMediaDir, { recursive: true, force: true });
    }
  });

  describe("Step 1: recentlyUsedFilenames derived from carousel_slides", () => {
    it("derives media usage from slides and excludes used filename from available() pool within window", async () => {
      // 1. Create account
      await upsertAccount(
        {
          id: "acc_woman_1",
          persona: "Mulher autônoma",
          role: "single_woman",
          enabled: true,
        },
        pool
      );

      // 2. Insert media assets in DB
      const asset1 = await upsertMediaAsset(
        {
          scope: "single_woman",
          category: "capas",
          storage_path: "media/single_woman/capas/woman_capa_1.jpg",
          filename: "woman_capa_1.jpg",
        },
        pool
      );

      const asset2 = await upsertMediaAsset(
        {
          scope: "single_woman",
          category: "capas",
          storage_path: "media/single_woman/capas/woman_capa_2.jpg",
          filename: "woman_capa_2.jpg",
        },
        pool
      );

      // 3. Create a carousel run with a slide using asset1
      const runId = await insertRun({ accountId: "acc_woman_1" });
      await insertSlide(runId, 1, asset1.id);

      // 4. Query recently used filenames for single_woman
      const usedFilenames = await recentlyUsedFilenames("single_woman", 7, pool);
      assert.ok(usedFilenames instanceof Set);
      assert.ok(usedFilenames.has("woman_capa_1.jpg"), "usedFilenames should have woman_capa_1.jpg");
      assert.ok(!usedFilenames.has("woman_capa_2.jpg"), "usedFilenames should not have woman_capa_2.jpg");

      // 5. Test available() pool exclusion
      const poolImages = [
        { filename: "woman_capa_1.jpg", path: "/path/to/woman_capa_1.jpg" },
        { filename: "woman_capa_2.jpg", path: "/path/to/woman_capa_2.jpg" },
      ];
      const availableImages = available(poolImages, usedFilenames, 1);
      assert.equal(availableImages.length, 1);
      assert.equal(availableImages[0].filename, "woman_capa_2.jpg");
    });

    it("respects window cutoff: excludes items outside usage window", async () => {
      await upsertAccount(
        {
          id: "acc_woman_2",
          persona: "Mulher autônoma",
          role: "single_woman",
          enabled: true,
        },
        pool
      );

      const assetRecent = await upsertMediaAsset(
        {
          scope: "single_woman",
          category: "capas",
          storage_path: "media/single_woman/capas/woman_capa_recent.jpg",
          filename: "woman_capa_recent.jpg",
        },
        pool
      );

      const assetOld = await upsertMediaAsset(
        {
          scope: "single_woman",
          category: "capas",
          storage_path: "media/single_woman/capas/woman_capa_old.jpg",
          filename: "woman_capa_old.jpg",
        },
        pool
      );

      const runRecent = await insertRun({
        accountId: "acc_woman_2",
        generatedAt: new Date(),
      });
      await insertSlide(runRecent, 1, assetRecent.id);

      const tenDaysAgo = new Date(Date.now() - 10 * 24 * 60 * 60 * 1000);
      const runOld = await insertRun({
        accountId: "acc_woman_2",
        generatedAt: tenDaysAgo,
      });
      await insertSlide(runOld, 1, assetOld.id);

      // Within 7 days window:
      const used7Days = await recentlyUsedFilenames("single_woman", 7, pool);
      assert.ok(used7Days.has("woman_capa_recent.jpg"));
      assert.ok(!used7Days.has("woman_capa_old.jpg"), "10 days old asset should not be in 7 days window");

      // Within 14 days window:
      const used14Days = await recentlyUsedFilenames("single_woman", 14, pool);
      assert.ok(used14Days.has("woman_capa_recent.jpg"));
      assert.ok(used14Days.has("woman_capa_old.jpg"), "10 days old asset should be in 14 days window");
    });

    it("isolates role scopes: usage in single_woman does not exclude role-specific media in single_man", async () => {
      await upsertAccount(
        {
          id: "acc_woman_3",
          persona: "Mulher autônoma",
          role: "single_woman",
          enabled: true,
        },
        pool
      );
      await upsertAccount(
        {
          id: "acc_man_3",
          persona: "Homem solteiro",
          role: "single_man",
          enabled: true,
        },
        pool
      );

      const assetWoman = await upsertMediaAsset(
        {
          scope: "single_woman",
          category: "capas",
          storage_path: "media/single_woman/capas/capa_w.jpg",
          filename: "capa_w.jpg",
        },
        pool
      );

      const runWoman = await insertRun({
        accountId: "acc_woman_3",
        role: "single_woman",
      });
      await insertSlide(runWoman, 1, assetWoman.id);

      const usedForMan = await recentlyUsedFilenames("single_man", 7, pool);
      assert.equal(usedForMan.has("capa_w.jpg"), false);
    });

    it("does not duplicate a media asset used in multiple slides of the same run", async () => {
      await pool.query(`INSERT INTO accounts (id, persona, role) VALUES ('acc_temp', 'Temp', 'single_woman');`);

      const asset = await upsertMediaAsset(
        {
          scope: "single_woman",
          category: "aleatorias",
          storage_path: "media/single_woman/aleatorias/temp.jpg",
          filename: "temp.jpg",
        },
        pool
      );

      const runId = await insertRun({ accountId: "acc_temp" });
      await insertSlide(runId, 1, asset.id);
      await insertSlide(runId, 2, asset.id);

      const used = await recentlyUsedFilenames("single_woman", 7, pool);
      assert.deepEqual([...used], ["temp.jpg"]);
    });

    it("ignores failed runs and slides without media_id", async () => {
      await pool.query(`INSERT INTO accounts (id, persona, role) VALUES ('acc_temp', 'Temp', 'single_woman');`);

      const assetFailed = await upsertMediaAsset(
        {
          scope: "single_woman",
          category: "aleatorias",
          storage_path: "media/single_woman/aleatorias/failed.jpg",
          filename: "failed.jpg",
        },
        pool
      );

      const failedRunId = await insertRun({
        accountId: "acc_temp",
        status: "failed",
      });
      await insertSlide(failedRunId, 1, assetFailed.id);

      const okRunId = await insertRun({ accountId: "acc_temp" });
      await insertSlide(okRunId, 1, null);

      const used = await recentlyUsedFilenames("single_woman", 7, pool);
      assert.equal(used.has("failed.jpg"), false);
      assert.equal(used.size, 0);
    });
  });

  describe("Step 2: Wire usageDays = 7 from env default", () => {
    const originalEnv = process.env.USAGE_DAYS;

    after(() => {
      if (originalEnv !== undefined) {
        process.env.USAGE_DAYS = originalEnv;
      } else {
        delete process.env.USAGE_DAYS;
      }
    });

    it("defaults to 7 when USAGE_DAYS is not set", () => {
      delete process.env.USAGE_DAYS;
      assert.equal(getUsageDays(), 7);
    });

    it("reads USAGE_DAYS environment variable when configured", () => {
      process.env.USAGE_DAYS = "14";
      assert.equal(getUsageDays(), 14);

      process.env.USAGE_DAYS = "3";
      assert.equal(getUsageDays(), 3);
    });

    it("explicit parameter overrides environment variable", () => {
      process.env.USAGE_DAYS = "14";
      assert.equal(getUsageDays(5), 5);
      assert.equal(getUsageDays(1), 1);
    });

    it("integrates with selectCarouselForAccount: automatically fetches recentlyUsedFilenames from Postgres", async () => {
      delete process.env.USAGE_DAYS;

      await upsertAccount(
        {
          id: "acc_select_usage",
          persona: "Mulher autônoma",
          role: "single_woman",
          enabled: true,
        },
        pool
      );

      await replaceContentItemsForScope(
        "single_woman",
        "archetype",
        [{ text: "Compre e economize", sort_order: 1 }],
        pool
      );

      // Asset 1
      const asset1 = await upsertMediaAsset(
        {
          scope: "single_woman",
          category: "capas",
          storage_path: "media/single_woman/capas/woman_capa_1.jpg",
          filename: "woman_capa_1.jpg",
        },
        pool
      );

      // Asset 2
      await upsertMediaAsset(
        {
          scope: "single_woman",
          category: "capas",
          storage_path: "media/single_woman/capas/woman_capa_2.jpg",
          filename: "woman_capa_2.jpg",
        },
        pool
      );

      // Random & listo assets for selection
      for (const name of ["woman_aleat_1.jpg", "woman_aleat_2.jpg", "woman_aleat_3.jpg"]) {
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
          storage_path: "media/listo/listo_1.png",
          filename: "listo_1.png",
        },
        pool
      );

      // Record usage for woman_capa_1.jpg via a previous carousel slide
      const previousRunId = await insertRun({
        accountId: "acc_select_usage",
        role: "single_woman",
      });
      await insertSlide(previousRunId, 1, asset1.id);

      // Run selection for account without passing explicit usage; it should load from DB!
      const selection = await selectCarouselForAccount("acc_select_usage", {
        pool,
        mediaRoot: tmpMediaDir,
        aleatoriasCount: 3,
      });

      // Capa slide should be woman_capa_2.jpg because woman_capa_1.jpg was recently used
      assert.equal(selection.slides[0].filename, "woman_capa_2.jpg");
    });
  });
});
