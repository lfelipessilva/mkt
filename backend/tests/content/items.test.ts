import { describe, it, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import pg from "pg";
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import { runMigrations } from "../../src/shared/db/migrate.js";
import { closePool } from "../../src/shared/db/client.js";
import { buildApp } from "../../src/app.js";
import type { FastifyInstance } from "fastify";
import {
  deleteContentItem,
  getContentItem,
  listContentItems,
  replaceContentItemsForScope,
} from "../../src/domain/content/items/store.js";

const { Pool } = pg;

describe("content items unified CRUD", { timeout: 60000 }, () => {
  let container: StartedPostgreSqlContainer | null = null;
  let pool: pg.Pool;
  let app: FastifyInstance;
  const testToken = "test-secret-token-content-items";
  const authHeaders = { authorization: `Bearer ${testToken}` };

  before(async () => {
    process.env.API_TOKEN = testToken;
    let connectionString = process.env.TEST_DATABASE_URL;

    if (!connectionString) {
      container = await new PostgreSqlContainer("postgres:16-alpine").start();
      connectionString = container.getConnectionUri();
      process.env.DATABASE_URL = connectionString;
    }

    pool = new Pool({ connectionString });
    await runMigrations(pool);
    app = await buildApp();
  });

  beforeEach(async () => {
    await pool.query("TRUNCATE TABLE content_items CASCADE;");
  });

  after(async () => {
    if (app) await app.close();
    await closePool();
    if (pool) await pool.end();
    if (container) await container.stop();
  });

  it("PUT saves items and GET returns them ordered by sort_order for scope and kind", async () => {
    const putRes = await app.inject({
      method: "PUT",
      url: "/api/v1/content/items",
      headers: authHeaders,
      payload: {
        scope: "couple_men",
        kind: "archetype",
        items: [
          { text: "Romance na Praia", sort_order: 2, active: true },
          { text: "Viagem dos Sonhos", sort_order: 1, active: true },
          { text: "Primeiro Encontro", sort_order: 3, active: false },
        ],
      },
    });

    assert.equal(putRes.statusCode, 200);
    assert.equal(putRes.json().length, 3);

    const getRes = await app.inject({
      method: "GET",
      url: "/api/v1/content/items?scope=couple_men&kind=archetype",
      headers: authHeaders,
    });
    assert.equal(getRes.statusCode, 200);
    const data = getRes.json();
    assert.deepEqual(
      data.map((item: { text: string }) => item.text),
      ["Viagem dos Sonhos", "Romance na Praia", "Primeiro Encontro"]
    );
    assert.equal(data[0].scope, "couple_men");
    assert.equal(data[0].kind, "archetype");
    assert.equal(data[0].sort_order, 1);
    assert.equal(data[2].active, false);
    assert.ok(data[0].id);
  });

  it("updates an existing item in place by id without changing its id", async () => {
    const firstPut = await app.inject({
      method: "PUT",
      url: "/api/v1/content/items",
      headers: authHeaders,
      payload: {
        scope: "shared",
        kind: "bait",
        items: [{ text: "a regra do primeiro gole", sort_order: 1, active: true }],
      },
    });
    const [initial] = firstPut.json();

    const secondPut = await app.inject({
      method: "PUT",
      url: "/api/v1/content/items",
      headers: authHeaders,
      payload: {
        scope: "shared",
        kind: "bait",
        items: [
          {
            id: initial.id,
            text: "a regra do primeiro gole",
            sort_order: 9,
            active: false,
          },
        ],
      },
    });
    assert.equal(secondPut.statusCode, 200);
    const [updated] = secondPut.json();
    assert.equal(updated.id, initial.id);
    assert.equal(updated.sort_order, 9);
    assert.equal(updated.active, false);

    const count = await pool.query(
      "SELECT COUNT(*)::int AS count FROM content_items WHERE scope = 'shared' AND kind = 'bait'"
    );
    assert.equal(count.rows[0].count, 1);
  });

  it("renames an item by id preserving the same id", async () => {
    const initialPut = await app.inject({
      method: "PUT",
      url: "/api/v1/content/items",
      headers: authHeaders,
      payload: {
        scope: "couple_men",
        kind: "archetype",
        items: [{ text: "Titulo Antigo", sort_order: 0 }],
      },
    });
    const [initial] = initialPut.json();

    const rename = await app.inject({
      method: "PUT",
      url: "/api/v1/content/items",
      headers: authHeaders,
      payload: {
        scope: "couple_men",
        kind: "archetype",
        items: [
          { id: initial.id, text: "Titulo Novo Renomeado", sort_order: 2, active: true },
        ],
      },
    });
    assert.equal(rename.statusCode, 200);
    const [renamed] = rename.json();
    assert.equal(renamed.id, initial.id);
    assert.equal(renamed.text, "Titulo Novo Renomeado");
    assert.equal(renamed.sort_order, 2);

    const oldRow = await pool.query(
      "SELECT COUNT(*)::int AS count FROM content_items WHERE text = 'Titulo Antigo'"
    );
    assert.equal(oldRow.rows[0].count, 0);
  });

  it("replace removes omitted items only from the same scope and kind", async () => {
    await replaceContentItemsForScope("shared", "bait", [
      { text: "Shared Bait 1", sort_order: 0 },
      { text: "Shared Bait 2", sort_order: 1 },
    ], pool);
    await replaceContentItemsForScope("single_man", "bait", [
      { text: "Man Bait 1", sort_order: 0 },
    ], pool);
    await replaceContentItemsForScope("shared", "archetype", [
      { text: "Shared Bait 1", sort_order: 0 },
    ], pool);

    const updated = await replaceContentItemsForScope("shared", "bait", [
      { text: "Shared Bait 2", sort_order: 0 },
      { text: "Shared Bait 3", sort_order: 1 },
    ], pool);

    assert.deepEqual(
      updated.map((item) => item.text),
      ["Shared Bait 2", "Shared Bait 3"]
    );

    const manBaits = await listContentItems({ scope: "single_man", kind: "bait" }, pool);
    assert.deepEqual(manBaits.map((item) => item.text), ["Man Bait 1"]);

    const sharedArchetypes = await listContentItems({ scope: "shared", kind: "archetype" }, pool);
    assert.deepEqual(sharedArchetypes.map((item) => item.text), ["Shared Bait 1"]);
  });

  it("same text in a different kind or scope is independent", async () => {
    await replaceContentItemsForScope("shared", "bait", [{ text: "Texto repetido" }], pool);
    await replaceContentItemsForScope("single_woman", "bait", [{ text: "Texto repetido" }], pool);
    await replaceContentItemsForScope("shared", "archetype", [{ text: "Texto repetido" }], pool);

    const all = await listContentItems({}, pool);
    assert.equal(all.length, 3);

    await replaceContentItemsForScope("shared", "bait", [], pool);
    const remaining = await listContentItems({}, pool);
    assert.equal(remaining.length, 2);
    assert.ok(remaining.every((item) => item.text === "Texto repetido"));
  });

  it("rejects duplicate texts (case/trim insensitive) in payload with 400 without deleting data", async () => {
    await replaceContentItemsForScope("shared", "bait", [
      { text: "Bait existente", sort_order: 0 },
    ], pool);

    const res = await app.inject({
      method: "PUT",
      url: "/api/v1/content/items",
      headers: authHeaders,
      payload: {
        scope: "shared",
        kind: "bait",
        items: [
          { text: "Novo Bait", sort_order: 0 },
          { text: "  novo bait  ", sort_order: 1 },
        ],
      },
    });
    assert.equal(res.statusCode, 400);

    const existing = await listContentItems({ scope: "shared", kind: "bait" }, pool);
    assert.deepEqual(existing.map((item) => item.text), ["Bait existente"]);
  });

  it("DELETE removes an item and returns 404 when it does not exist", async () => {
    const [item] = await replaceContentItemsForScope("listo", "bait", [
      { text: "Bait listo" },
    ], pool);

    const deleteRes = await app.inject({
      method: "DELETE",
      url: `/api/v1/content/items/${item.id}`,
      headers: authHeaders,
    });
    assert.equal(deleteRes.statusCode, 200);
    assert.equal(await getContentItem(item.id, pool), null);

    const missingRes = await app.inject({
      method: "DELETE",
      url: `/api/v1/content/items/${item.id}`,
      headers: authHeaders,
    });
    assert.equal(missingRes.statusCode, 404);

    await assert.rejects(
      async () => deleteContentItem(item.id, pool),
      { name: "AppError", statusCode: 404 }
    );
  });

  it("validates payload and requires bearer auth", async () => {
    const invalidKind = await app.inject({
      method: "PUT",
      url: "/api/v1/content/items",
      headers: authHeaders,
      payload: {
        scope: "shared",
        kind: "family",
        items: [{ text: "x" }],
      },
    });
    assert.equal(invalidKind.statusCode, 400);

    const missingText = await app.inject({
      method: "PUT",
      url: "/api/v1/content/items",
      headers: authHeaders,
      payload: {
        scope: "shared",
        kind: "bait",
        items: [{ text: "   " }],
      },
    });
    assert.equal(missingText.statusCode, 400);

    const noAuth = await app.inject({
      method: "GET",
      url: "/api/v1/content/items?scope=shared",
    });
    assert.equal(noAuth.statusCode, 401);
  });
});
