import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import pg from "pg";
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import type { FastifyInstance } from "fastify";
import { runMigrations } from "../../src/shared/db/migrate.js";
import { closePool } from "../../src/shared/db/client.js";
import { buildApp } from "../../src/app.js";
import { upsertAccount } from "../../src/domain/accounts/store.js";
import { replaceContentItemsForScope } from "../../src/domain/content/items/store.js";
import { upsertMediaAsset } from "../../src/domain/media/store.js";

const { Pool } = pg;

interface SeedRunInput {
  accountId: string;
  role: "single_woman" | "single_man";
  title: string;
  bait: string;
  status: string;
  generatedAt: string | null;
  createdAt: string;
  postStatus?: string;
  views?: number;
  likes?: number;
  comments?: number;
  shares?: number;
  saves?: number;
  slideMediaIds?: string[];
}

async function seedRun(pool: pg.Pool, input: SeedRunInput): Promise<string> {
  const runRes = await pool.query<{ id: string }>(
    `INSERT INTO carousel_runs
       (account_id, account_role, archetype_title, bait_body, legenda, status, generated_at, created_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     RETURNING id`,
    [
      input.accountId,
      input.role,
      input.title,
      input.bait,
      "Legenda de teste",
      input.status,
      input.generatedAt,
      input.createdAt,
    ]
  );
  const runId = runRes.rows[0].id;

  if (input.postStatus) {
    await pool.query(
      `INSERT INTO tiktok_posts
         (run_id, publish_status, views, likes, comments, shares, saves)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [
        runId,
        input.postStatus,
        input.views ?? 0,
        input.likes ?? 0,
        input.comments ?? 0,
        input.shares ?? 0,
        input.saves ?? 0,
      ]
    );
  }

  const slideMediaIds = input.slideMediaIds ?? [];
  for (let index = 0; index < slideMediaIds.length; index++) {
    await pool.query(
      `INSERT INTO carousel_slides (run_id, position, storage_path, media_id)
       VALUES ($1, $2, $3, $4)`,
      [
        runId,
        index + 1,
        `output/${runId}/slide_${index + 1}.jpg`,
        slideMediaIds[index],
      ]
    );
  }

  return runId;
}

async function seedWorkspaceData(pool: pg.Pool): Promise<void> {
  await upsertAccount(
    {
      id: "w1",
      display_name: "Mulher Um",
      persona: "Persona W1",
      role: "single_woman",
      enabled: true,
    },
    pool
  );
  await upsertAccount(
    {
      id: "w2",
      display_name: "Mulher Dois",
      persona: "Persona W2",
      role: "single_woman",
      enabled: false,
    },
    pool
  );
  await upsertAccount(
    {
      id: "m1",
      display_name: "Homem Um",
      persona: "Persona M1",
      role: "single_man",
      enabled: true,
    },
    pool
  );

  await replaceContentItemsForScope(
    "shared",
    "archetype",
    [
      { text: "Rotina Matinal", sort_order: 0, active: true },
      { text: "amor próprio", sort_order: 1, active: true },
      { text: "Arquétipo Shared Inativo", sort_order: 2, active: false },
    ],
    pool
  );
  await replaceContentItemsForScope(
    "single_woman",
    "archetype",
    [
      { text: "Amor Próprio", sort_order: 0, active: true },
      { text: "Carreira", sort_order: 1, active: true },
      { text: "Arquétipo Role Inativo", sort_order: 2, active: false },
    ],
    pool
  );
  await replaceContentItemsForScope(
    "single_man",
    "archetype",
    [{ text: "Arquétipo Homem", sort_order: 0, active: true }],
    pool
  );

  await replaceContentItemsForScope(
    "shared",
    "bait",
    [
      { text: "Bait Shared Ativo", sort_order: 0, active: true },
      { text: "confira essa dica", sort_order: 1, active: true },
      { text: "Bait Shared Inativo", sort_order: 2, active: false },
    ],
    pool
  );
  await replaceContentItemsForScope(
    "single_woman",
    "bait",
    [
      { text: "Confira Essa Dica", sort_order: 0, active: true },
      { text: "Bait Role Inativo", sort_order: 1, active: false },
    ],
    pool
  );
  await replaceContentItemsForScope(
    "single_man",
    "bait",
    [{ text: "Bait Homem", sort_order: 0, active: true }],
    pool
  );

  const swCover = await upsertMediaAsset(
    {
      scope: "single_woman",
      category: "cover",
      storage_path: "media/single_woman/cover/sw-cover.jpg",
      filename: "sw-cover.jpg",
    },
    pool
  );
  const swRandom = await upsertMediaAsset(
    {
      scope: "single_woman",
      category: "random",
      storage_path: "media/single_woman/random/sw-random.jpg",
      filename: "sw-random.jpg",
    },
    pool
  );
  const sharedRandom = await upsertMediaAsset(
    {
      scope: "shared",
      category: "random",
      storage_path: "media/shared/random/shared-random.jpg",
      filename: "shared-random.jpg",
    },
    pool
  );
  const listo = await upsertMediaAsset(
    {
      scope: "listo",
      category: "listo",
      storage_path: "media/listo/listo.jpg",
      filename: "listo.jpg",
    },
    pool
  );
  const manRandom = await upsertMediaAsset(
    {
      scope: "single_man",
      category: "random",
      storage_path: "media/single_man/random/man-random.jpg",
      filename: "man-random.jpg",
    },
    pool
  );

  // R1: non-failed single_woman run, repeated swRandom in two slides of the same run.
  await seedRun(pool, {
    accountId: "w1",
    role: "single_woman",
    title: "Amor Próprio",
    bait: "Confira Essa Dica",
    status: "published",
    generatedAt: "2026-01-10T12:00:00.000Z",
    createdAt: "2026-01-01T00:00:00.000Z",
    postStatus: "published",
    views: 100,
    likes: 5,
    slideMediaIds: [swCover.id, swRandom.id, swRandom.id],
  });

  // R2: second non-failed single_woman run using shared and listo media.
  await seedRun(pool, {
    accountId: "w1",
    role: "single_woman",
    title: "Amor Próprio",
    bait: "Confira Essa Dica",
    status: "published",
    generatedAt: "2026-02-15T09:30:00.000Z",
    createdAt: "2026-02-01T00:00:00.000Z",
    postStatus: "published",
    views: 200,
    likes: 0,
    slideMediaIds: [swRandom.id, sharedRandom.id, listo.id],
  });

  // R3: non-failed single_woman run with shared items and a queued post.
  await seedRun(pool, {
    accountId: "w1",
    role: "single_woman",
    title: "Rotina Matinal",
    bait: "Bait Shared Ativo",
    status: "generated",
    generatedAt: "2026-02-20T10:00:00.000Z",
    createdAt: "2026-02-19T00:00:00.000Z",
    postStatus: "queued",
    views: 500,
    likes: 10,
  });

  // R4: failed single_woman run that must be ignored by every counter.
  await seedRun(pool, {
    accountId: "w1",
    role: "single_woman",
    title: "Amor Próprio",
    bait: "Confira Essa Dica",
    status: "failed",
    generatedAt: "2026-03-01T00:00:00.000Z",
    createdAt: "2026-03-01T00:00:00.000Z",
    postStatus: "published",
    views: 1000,
    likes: 100,
    slideMediaIds: [swCover.id],
  });

  // R5: single_man run that must be ignored in single_woman workspace counters.
  await seedRun(pool, {
    accountId: "m1",
    role: "single_man",
    title: "Rotina Matinal",
    bait: "Bait Shared Ativo",
    status: "published",
    generatedAt: "2026-04-01T00:00:00.000Z",
    createdAt: "2026-04-01T00:00:00.000Z",
    postStatus: "published",
    views: 1000,
    likes: 100,
    slideMediaIds: [sharedRandom.id, listo.id, swRandom.id, manRandom.id],
  });

  // R6: single_woman run from a disabled account, no generated_at (uses created_at),
  // and a published post with no metrics.
  await seedRun(pool, {
    accountId: "w2",
    role: "single_woman",
    title: "Carreira",
    bait: "Bait Role Inativo",
    status: "published",
    generatedAt: null,
    createdAt: "2026-02-25T08:00:00.000Z",
    postStatus: "published",
    views: 0,
    likes: 0,
    comments: 0,
    shares: 0,
    saves: 0,
    slideMediaIds: [swCover.id],
  });
}

function findItem<T extends { text: string }>(items: T[], text: string): T {
  const found = items.find((item) => item.text === text);
  assert.ok(found, `Expected item '${text}' to exist`);
  return found;
}

function findMedia<T extends { filename: string }>(items: T[], filename: string): T {
  const found = items.find((item) => item.filename === filename);
  assert.ok(found, `Expected media '${filename}' to exist`);
  return found;
}

describe("content workspace by scope", { timeout: 60000 }, () => {
  let container: StartedPostgreSqlContainer | null = null;
  let pool: pg.Pool;
  let app: FastifyInstance;
  const testToken = "test-secret-token-content-workspace";
  const authHeaders = { authorization: `Bearer ${testToken}` };

  before(async () => {
    process.env.API_TOKEN = testToken;
    let connectionString = process.env.TEST_DATABASE_URL;

    if (!connectionString) {
      container = await new PostgreSqlContainer("postgres:16-alpine").start();
      connectionString = container.getConnectionUri();
    }
    process.env.DATABASE_URL = connectionString;

    pool = new Pool({ connectionString });
    await runMigrations(pool);
    await seedWorkspaceData(pool);
    app = await buildApp();
  });

  after(async () => {
    if (app) await app.close();
    await closePool();
    if (pool) await pool.end();
    if (container) await container.stop();
  });

  it("aggregates single_woman workspace with merged items, origins, media and scope counters", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/api/v1/content/workspaces/single_woman",
      headers: authHeaders,
    });
    assert.equal(res.statusCode, 200);
    const body = res.json();

    assert.equal(body.scope, "single_woman");

    // Accounts include disabled accounts of the same role, but not other roles.
    assert.equal(body.accounts.length, 2);
    assert.deepEqual(
      body.accounts.find((a: { id: string }) => a.id === "w1"),
      {
        id: "w1",
        display_name: "Mulher Um",
        enabled: true,
        persona: "Persona W1",
      }
    );
    assert.deepEqual(
      body.accounts.find((a: { id: string }) => a.id === "w2"),
      {
        id: "w2",
        display_name: "Mulher Dois",
        enabled: false,
        persona: "Persona W2",
      }
    );

    // Archetypes: shared first, role wins case-insensitive duplicate, inactive included.
    assert.deepEqual(
      body.archetypes.map((item: { text: string }) => item.text),
      [
        "Rotina Matinal",
        "Arquétipo Shared Inativo",
        "Amor Próprio",
        "Carreira",
        "Arquétipo Role Inativo",
      ]
    );

    const rotina = findItem(body.archetypes, "Rotina Matinal");
    assert.equal(rotina.scope, "shared");
    assert.equal(rotina.origin, "shared");
    assert.equal(rotina.active, true);
    assert.deepEqual(rotina.stats, {
      uses: 1,
      last_used_at: "2026-02-20T10:00:00.000Z",
      published_count: 0,
      avg_views: null,
    });

    const archetypeSharedInactive = findItem(
      body.archetypes,
      "Arquétipo Shared Inativo"
    );
    assert.equal(archetypeSharedInactive.origin, "shared");
    assert.equal(archetypeSharedInactive.active, false);
    assert.deepEqual(archetypeSharedInactive.stats, {
      uses: 0,
      last_used_at: null,
      published_count: 0,
      avg_views: null,
    });

    const amorProprio = findItem(body.archetypes, "Amor Próprio");
    assert.equal(amorProprio.scope, "single_woman");
    assert.equal(amorProprio.origin, "single_woman");
    assert.deepEqual(amorProprio.stats, {
      uses: 2,
      last_used_at: "2026-02-15T09:30:00.000Z",
      published_count: 2,
      avg_views: 150,
    });

    const amorProprioDuplicates = body.archetypes.filter(
      (item: { text: string }) => item.text.trim().toLowerCase() === "amor próprio"
    );
    assert.equal(amorProprioDuplicates.length, 1);
    assert.equal(amorProprioDuplicates[0].origin, "single_woman");

    const carreira = findItem(body.archetypes, "Carreira");
    assert.equal(carreira.origin, "single_woman");
    assert.deepEqual(carreira.stats, {
      uses: 1,
      // R6 has generated_at NULL, so COALESCE falls back to created_at.
      last_used_at: "2026-02-25T08:00:00.000Z",
      // Published post without any metrics counts as published but not in avg_views.
      published_count: 1,
      avg_views: null,
    });

    const archetypeRoleInactive = findItem(
      body.archetypes,
      "Arquétipo Role Inativo"
    );
    assert.equal(archetypeRoleInactive.origin, "single_woman");
    assert.equal(archetypeRoleInactive.active, false);
    assert.deepEqual(archetypeRoleInactive.stats, {
      uses: 0,
      last_used_at: null,
      published_count: 0,
      avg_views: null,
    });

    // Baits: same merge rules and stats keyed by bait_body.
    assert.deepEqual(
      body.baits.map((item: { text: string }) => item.text),
      [
        "Bait Shared Ativo",
        "Bait Shared Inativo",
        "Confira Essa Dica",
        "Bait Role Inativo",
      ]
    );

    const baitShared = findItem(body.baits, "Bait Shared Ativo");
    assert.equal(baitShared.origin, "shared");
    assert.deepEqual(baitShared.stats, {
      uses: 1,
      last_used_at: "2026-02-20T10:00:00.000Z",
      published_count: 0,
      avg_views: null,
    });

    const baitSharedInactive = findItem(body.baits, "Bait Shared Inativo");
    assert.equal(baitSharedInactive.origin, "shared");
    assert.equal(baitSharedInactive.active, false);

    const confira = findItem(body.baits, "Confira Essa Dica");
    assert.equal(confira.origin, "single_woman");
    assert.deepEqual(confira.stats, {
      uses: 2,
      last_used_at: "2026-02-15T09:30:00.000Z",
      published_count: 2,
      avg_views: 150,
    });

    const confiraDuplicates = body.baits.filter(
      (item: { text: string }) => item.text.trim().toLowerCase() === "confira essa dica"
    );
    assert.equal(confiraDuplicates.length, 1);
    assert.equal(confiraDuplicates[0].origin, "single_woman");

    const baitRoleInactive = findItem(body.baits, "Bait Role Inativo");
    assert.equal(baitRoleInactive.origin, "single_woman");
    assert.equal(baitRoleInactive.active, false);
    assert.deepEqual(baitRoleInactive.stats, {
      uses: 1,
      last_used_at: "2026-02-25T08:00:00.000Z",
      published_count: 1,
      avg_views: null,
    });

    // Media: cover only role scope, random role + shared, listo from listo scope.
    assert.equal(body.media.cover.length, 1);
    const swCover = findMedia(body.media.cover, "sw-cover.jpg");
    assert.equal(swCover.scope, "single_woman");
    assert.equal(swCover.origin, "single_woman");
    assert.deepEqual(swCover.stats, {
      uses: 2,
      last_used_at: "2026-02-25T08:00:00.000Z",
    });

    assert.equal(body.media.random.length, 2);
    const swRandom = findMedia(body.media.random, "sw-random.jpg");
    assert.equal(swRandom.scope, "single_woman");
    assert.equal(swRandom.origin, "single_woman");
    // Repeated in two slides of R1 still counts once; R5 (single_man) is excluded.
    assert.deepEqual(swRandom.stats, {
      uses: 2,
      last_used_at: "2026-02-15T09:30:00.000Z",
    });

    const sharedRandom = findMedia(body.media.random, "shared-random.jpg");
    assert.equal(sharedRandom.scope, "shared");
    assert.equal(sharedRandom.origin, "shared");
    assert.deepEqual(sharedRandom.stats, {
      uses: 1,
      last_used_at: "2026-02-15T09:30:00.000Z",
    });

    assert.ok(
      !body.media.random.some(
        (asset: { filename: string }) => asset.filename === "man-random.jpg"
      )
    );

    assert.equal(body.media.listo.length, 1);
    const listoMedia = findMedia(body.media.listo, "listo.jpg");
    assert.equal(listoMedia.scope, "listo");
    assert.equal(listoMedia.origin, "listo");
    assert.deepEqual(listoMedia.stats, {
      uses: 1,
      last_used_at: "2026-02-15T09:30:00.000Z",
    });
  });

  it("aggregates shared workspace with no accounts, only shared items and global counters", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/api/v1/content/workspaces/shared",
      headers: authHeaders,
    });
    assert.equal(res.statusCode, 200);
    const body = res.json();

    assert.equal(body.scope, "shared");
    assert.deepEqual(body.accounts, []);

    assert.deepEqual(
      body.archetypes.map((item: { text: string }) => item.text),
      ["Rotina Matinal", "amor próprio", "Arquétipo Shared Inativo"]
    );
    assert.ok(
      body.archetypes.every(
        (item: { origin: string }) => item.origin === "shared"
      )
    );

    const rotina = findItem(body.archetypes, "Rotina Matinal");
    assert.deepEqual(rotina.stats, {
      // R3 (single_woman) + R5 (single_man); failed R4 excluded.
      uses: 2,
      last_used_at: "2026-04-01T00:00:00.000Z",
      // Only R5 is published; R3 post is queued.
      published_count: 1,
      avg_views: 1000,
    });

    assert.deepEqual(
      body.baits.map((item: { text: string }) => item.text),
      ["Bait Shared Ativo", "confira essa dica", "Bait Shared Inativo"]
    );
    assert.ok(
      body.baits.every((item: { origin: string }) => item.origin === "shared")
    );

    const baitShared = findItem(body.baits, "Bait Shared Ativo");
    assert.deepEqual(baitShared.stats, {
      uses: 2,
      last_used_at: "2026-04-01T00:00:00.000Z",
      published_count: 1,
      avg_views: 1000,
    });

    assert.deepEqual(body.media.cover, []);

    assert.equal(body.media.random.length, 1);
    const sharedRandom = findMedia(body.media.random, "shared-random.jpg");
    assert.equal(sharedRandom.origin, "shared");
    assert.deepEqual(sharedRandom.stats, {
      uses: 2,
      last_used_at: "2026-04-01T00:00:00.000Z",
    });

    assert.equal(body.media.listo.length, 1);
    const listoMedia = findMedia(body.media.listo, "listo.jpg");
    assert.equal(listoMedia.origin, "listo");
    assert.deepEqual(listoMedia.stats, {
      uses: 2,
      last_used_at: "2026-04-01T00:00:00.000Z",
    });
  });

  it("returns 400 validation_error for an invalid workspace scope", async () => {
    const listoRes = await app.inject({
      method: "GET",
      url: "/api/v1/content/workspaces/listo",
      headers: authHeaders,
    });
    assert.equal(listoRes.statusCode, 400);
    assert.equal(listoRes.json().error, "validation_error");

    const invalidRes = await app.inject({
      method: "GET",
      url: "/api/v1/content/workspaces/invalid_scope",
      headers: authHeaders,
    });
    assert.equal(invalidRes.statusCode, 400);
    assert.equal(invalidRes.json().error, "validation_error");
  });
});
