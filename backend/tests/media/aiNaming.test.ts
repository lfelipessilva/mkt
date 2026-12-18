import { describe, it, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import pg from "pg";
import {
  PostgreSqlContainer,
  type StartedPostgreSqlContainer,
} from "@testcontainers/postgresql";
import { runMigrations } from "../../src/shared/db/migrate.js";
import {
  enableMockSilo,
  disableMockSilo,
  resetMockSilo,
  uploadMediaToSilo,
  downloadMediaFromSilo,
  siloObjectExists,
} from "../../src/shared/storage/silo.js";
import {
  upsertMediaAsset,
  getMediaAssetByStoragePath,
  listPendingAiNameAssets,
} from "../../src/domain/media/store.js";
import { namePendingMediaJob } from "../../src/domain/media/aiNaming.js";
import type { ImageNameModel } from "../../src/pipeline/imageNaming.js";

const { Pool } = pg;

function fakeModel(slug: string): ImageNameModel {
  return {
    async generateContent() {
      return { response: { text: () => slug } };
    },
  };
}

function failingModel(message = "gemini offline"): ImageNameModel {
  return {
    async generateContent() {
      throw new Error(message);
    },
  };
}

async function withEnv<T>(
  patch: Record<string, string | undefined>,
  fn: () => Promise<T> | T
): Promise<T> {
  const previous = new Map<string, string | undefined>();
  for (const key of Object.keys(patch)) {
    previous.set(key, process.env[key]);
    const value = patch[key];
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }

  try {
    return await fn();
  } finally {
    for (const [key, value] of previous) {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
  }
}

describe("media AI naming queue", { timeout: 60000 }, () => {
  let container: StartedPostgreSqlContainer | null = null;
  let pool: pg.Pool;

  before(async () => {
    let connectionString = process.env.TEST_DATABASE_URL;

    if (!connectionString) {
      container = await new PostgreSqlContainer("postgres:16-alpine").start();
      connectionString = container.getConnectionUri();
    }

    pool = new Pool({ connectionString });
    await runMigrations(pool);
    enableMockSilo();
  });

  beforeEach(async () => {
    await pool.query("TRUNCATE TABLE media_assets CASCADE;");
    resetMockSilo();
  });

  after(async () => {
    disableMockSilo();
    if (pool) await pool.end();
    if (container) await container.stop();
  });

  it("adds the ai naming columns through migration 008", async () => {
    const result = await pool.query<{ column_name: string }>(
      `SELECT column_name
       FROM information_schema.columns
       WHERE table_name = 'media_assets'
         AND column_name IN ('ai_name_status', 'ai_name_attempts', 'ai_name_error', 'ai_named_at')`
    );
    assert.equal(result.rows.length, 4);
  });

  it("renames the Silo object and DB row after Gemini returns a slug", async () => {
    const oldPath = "media/single_man/cover/IMG_1234.jpg";
    const content = Buffer.from("fake-image-bytes");
    await uploadMediaToSilo(oldPath, content, "image/jpeg");

    await upsertMediaAsset(
      {
        scope: "single_man",
        category: "cover",
        storage_path: oldPath,
        filename: "IMG_1234.jpg",
        ai_name_status: "pending",
      },
      pool
    );

    const result = await namePendingMediaJob({
      pool,
      apiKey: "test-key",
      modelClient: fakeModel("Homem Selfie Elevador Estilo"),
      limit: 10,
      pauseMs: 0,
    });

    assert.deepEqual(result, {
      processed: 1,
      named: 1,
      unchanged: 0,
      failed: 0,
    });

    const asset = await getMediaAssetByStoragePath(
      "media/single_man/cover/homem_selfie_elevador_estilo.jpg",
      pool
    );
    assert.ok(asset);
    assert.equal(asset.filename, "homem_selfie_elevador_estilo.jpg");
    assert.equal(asset.ai_name_status, "named");
    assert.equal(asset.ai_named, true);
    assert.ok(asset.ai_named_at);

    assert.equal(
      await siloObjectExists("media", "single_man/cover/IMG_1234.jpg"),
      false,
      "old object should be removed"
    );
    assert.equal(
      await siloObjectExists(
        "media",
        "single_man/cover/homem_selfie_elevador_estilo.jpg"
      ),
      true,
      "new object should exist"
    );
    const moved = await downloadMediaFromSilo(
      "media/single_man/cover/homem_selfie_elevador_estilo.jpg"
    );
    assert.equal(moved.toString(), content.toString());
  });

  it("marks as named without renaming when Gemini returns the current slug", async () => {
    const path = "media/single_woman/cover/mulher_mercado.jpg";
    await uploadMediaToSilo(path, Buffer.from("fake"), "image/jpeg");
    await upsertMediaAsset(
      {
        scope: "single_woman",
        category: "cover",
        storage_path: path,
        filename: "mulher_mercado.jpg",
        ai_name_status: "pending",
      },
      pool
    );

    const result = await namePendingMediaJob({
      pool,
      apiKey: "test-key",
      modelClient: fakeModel("mulher mercado"),
      pauseMs: 0,
    });

    assert.equal(result.unchanged, 1);
    assert.equal(result.named, 0);

    const asset = await getMediaAssetByStoragePath(path, pool);
    assert.equal(asset?.filename, "mulher_mercado.jpg");
    assert.equal(asset?.ai_name_status, "named");
  });

  it("keeps the fallback name and records failures until max attempts", async () => {
    const path = "media/couple_men/random/casal_foto.jpg";
    await uploadMediaToSilo(path, Buffer.from("fake"), "image/jpeg");
    const created = await upsertMediaAsset(
      {
        scope: "couple_men",
        category: "random",
        storage_path: path,
        filename: "casal_foto.jpg",
        ai_name_status: "pending",
      },
      pool
    );

    const result = await namePendingMediaJob({
      pool,
      apiKey: "test-key",
      modelClient: failingModel(),
      pauseMs: 0,
      maxAttempts: 2,
    });

    assert.equal(result.failed, 1);

    let asset = await getMediaAssetByStoragePath(path, pool);
    assert.equal(asset?.filename, "casal_foto.jpg");
    assert.equal(asset?.ai_name_status, "pending");
    assert.equal(asset?.ai_name_attempts, 1);
    assert.match(asset?.ai_name_error ?? "", /gemini offline/);

    // Max attempts reached: the asset leaves the pending queue.
    const second = await namePendingMediaJob({
      pool,
      apiKey: "test-key",
      modelClient: failingModel(),
      pauseMs: 0,
      maxAttempts: 2,
    });
    assert.equal(second.failed, 1);

    asset = await getMediaAssetByStoragePath(path, pool);
    assert.equal(asset?.ai_name_status, "failed");
    assert.equal(asset?.ai_name_attempts, 2);

    const pending = await listPendingAiNameAssets(10, 2, pool);
    assert.equal(
      pending.some((item) => item.id === created.id),
      false
    );
  });

  it("does not process assets explicitly marked as skipped", async () => {
    await uploadMediaToSilo(
      "media/shared/random/manual.jpg",
      Buffer.from("fake"),
      "image/jpeg"
    );
    await upsertMediaAsset(
      {
        scope: "shared",
        category: "random",
        storage_path: "media/shared/random/manual.jpg",
        filename: "manual.jpg",
        ai_name_status: "skipped",
      },
      pool
    );

    const result = await namePendingMediaJob({
      pool,
      apiKey: "test-key",
      modelClient: fakeModel("nao deveria rodar"),
      pauseMs: 0,
    });

    assert.equal(result.processed, 0);
  });

  it("skips the whole job when no vision provider is configured", async () => {
    const result = await withEnv(
      {
        GEMINI_API_KEY: undefined,
        DEEPSEEK_API_KEY: undefined,
        DEEPSEEK_VISION_MODEL: undefined,
      },
      () =>
        namePendingMediaJob({
          pool,
          apiKey: "",
          pauseMs: 0,
        })
    );

    assert.match(result.skippedReason ?? "", /GEMINI_API_KEY/);
    assert.equal(result.processed, 0);
  });

  it("runs the job when only DeepSeek vision is configured via env", async () => {
    const result = await withEnv(
      {
        GEMINI_API_KEY: undefined,
        DEEPSEEK_API_KEY: "env-ds",
        DEEPSEEK_VISION_MODEL: "deepseek-vl",
      },
      () =>
        namePendingMediaJob({
          pool,
          apiKey: "",
          pauseMs: 0,
        })
    );

    assert.equal(result.skippedReason, undefined);
    assert.equal(result.processed, 0);
  });

  it("names the missing DEEPSEEK_VISION_MODEL when only DeepSeek text is configured", async () => {
    const result = await withEnv(
      {
        GEMINI_API_KEY: undefined,
        DEEPSEEK_API_KEY: "env-ds",
        DEEPSEEK_VISION_MODEL: undefined,
      },
      () =>
        namePendingMediaJob({
          pool,
          apiKey: "",
          pauseMs: 0,
        })
    );

    assert.match(result.skippedReason ?? "", /DEEPSEEK_VISION_MODEL/);
    assert.equal(result.processed, 0);
  });

  it("skips with AI_PROVIDER_ORDER=gemini when only DeepSeek vision env is configured", async () => {
    const path = "media/single_man/cover/gemini_order_only.jpg";
    await uploadMediaToSilo(path, Buffer.from("fake"), "image/jpeg");
    await upsertMediaAsset(
      {
        scope: "single_man",
        category: "cover",
        storage_path: path,
        filename: "gemini_order_only.jpg",
        ai_name_status: "pending",
      },
      pool
    );

    const result = await withEnv(
      {
        AI_PROVIDER_ORDER: "gemini",
        AI_PROVIDER: undefined,
        GEMINI_API_KEY: undefined,
        DEEPSEEK_API_KEY: "env-ds",
        DEEPSEEK_VISION_MODEL: "deepseek-vl",
      },
      () =>
        namePendingMediaJob({
          pool,
          apiKey: "",
          pauseMs: 0,
        })
    );

    assert.match(result.skippedReason ?? "", /GEMINI_API_KEY/);
    assert.equal(result.processed, 0);

    const asset = await getMediaAssetByStoragePath(path, pool);
    assert.equal(asset?.ai_name_status, "pending");
    assert.equal(asset?.ai_name_attempts, 0);
  });

  it("skips with AI_PROVIDER_ORDER=deepseek when GEMINI_API_KEY is set but DEEPSEEK_VISION_MODEL is missing", async () => {
    const result = await withEnv(
      {
        AI_PROVIDER_ORDER: "deepseek",
        AI_PROVIDER: undefined,
        GEMINI_API_KEY: "gemini-env-key",
        DEEPSEEK_API_KEY: "env-ds",
        DEEPSEEK_VISION_MODEL: undefined,
      },
      () =>
        namePendingMediaJob({
          pool,
          pauseMs: 0,
        })
    );

    assert.match(result.skippedReason ?? "", /DEEPSEEK_VISION_MODEL/);
    assert.equal(result.processed, 0);
  });
});
