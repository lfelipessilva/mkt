import { describe, it, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import sharp from "sharp";
import pg from "pg";
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import { runMigrations } from "../../src/shared/db/migrate.js";
import { closePool } from "../../src/shared/db/client.js";
import { buildApp } from "../../src/app.js";
import type { FastifyInstance } from "fastify";
import {
  scanSiloMediaToDb,
  listMediaAssets,
  deleteMediaAsset,
} from "../../src/domain/media/store.js";
import {
  enableMockSilo,
  disableMockSilo,
  resetMockSilo,
  uploadMediaToSilo,
  downloadMediaFromSilo,
  siloObjectExists,
} from "../../src/shared/storage/silo.js";

const { Pool } = pg;

describe("media assets routes, store & traversal security", { timeout: 60000 }, () => {
  let container: StartedPostgreSqlContainer | null = null;
  let pool: pg.Pool;
  let app: FastifyInstance;
  const testToken = "test-secret-token-media";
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

    enableMockSilo();

    // Seed dummy media in Silo
    await uploadMediaToSilo(
      "media/single_man/cover/man_capa.jpg",
      Buffer.from("sample-jpg-bytes"),
      "image/jpeg"
    );
    await uploadMediaToSilo(
      "media/shared/listo/listo_screen.png",
      Buffer.from("sample-png-bytes"),
      "image/png"
    );

    app = await buildApp();
  });

  beforeEach(async () => {
    await pool.query("TRUNCATE TABLE media_assets CASCADE;");
  });

  after(async () => {
    disableMockSilo();
    if (app) {
      await app.close();
    }
    await closePool();
    if (pool) {
      await pool.end();
    }
    if (container) {
      await container.stop();
    }
  });

  describe("Step 1: Test file endpoint rejects ../../etc/passwd & enforces auth", () => {
    it("rejects unauthenticated requests with 401", async () => {
      const res = await app.inject({
        method: "GET",
        url: "/api/v1/media/file?path=single_man/cover/man_capa.jpg",
      });
      assert.equal(res.statusCode, 401);
    });

    it("rejects missing path parameter with 400", async () => {
      const res = await app.inject({
        method: "GET",
        url: "/api/v1/media/file",
        headers: authHeaders,
      });
      assert.equal(res.statusCode, 400);
    });

    it("rejects ../../etc/passwd path traversal with 400", async () => {
      const res = await app.inject({
        method: "GET",
        url: "/api/v1/media/file?path=../../etc/passwd",
        headers: authHeaders,
      });
      assert.equal(res.statusCode, 400);
      const json = res.json();
      assert.match(json.message, /traversal|invalid/i);
    });

    it("rejects nested traversal like media/../../../etc/passwd with 400", async () => {
      const res = await app.inject({
        method: "GET",
        url: "/api/v1/media/file?path=media/../../../etc/passwd",
        headers: authHeaders,
      });
      assert.equal(res.statusCode, 400);
    });

    it("rejects absolute path traversal with 400", async () => {
      const res = await app.inject({
        method: "GET",
        url: "/api/v1/media/file?path=/etc/passwd",
        headers: authHeaders,
      });
      assert.equal(res.statusCode, 400);
    });

    it("returns 404 for non-existent file inside Silo", async () => {
      const res = await app.inject({
        method: "GET",
        url: "/api/v1/media/file?path=single_man/cover/non_existent.jpg",
        headers: authHeaders,
      });
      assert.equal(res.statusCode, 404);
    });

    it("returns 200 and image file contents when file exists in Silo", async () => {
      const res = await app.inject({
        method: "GET",
        url: "/api/v1/media/file?path=single_man/cover/man_capa.jpg",
        headers: authHeaders,
      });
      assert.equal(res.statusCode, 200);
      assert.equal(res.body, "sample-jpg-bytes");
      assert.match(res.headers["content-type"] as string, /image\/jpeg/);
    });

    it("supports path with leading 'media/' prefix", async () => {
      const res = await app.inject({
        method: "GET",
        url: "/api/v1/media/file?path=media/shared/listo/listo_screen.png",
        headers: authHeaders,
      });
      assert.equal(res.statusCode, 200);
      assert.equal(res.body, "sample-png-bytes");
      assert.match(res.headers["content-type"] as string, /image\/png/);
    });
  });

  describe("Step 2: scanSiloMediaToDb & GET /api/v1/media", () => {
    it("scans files from Silo and upserts into media_assets", async () => {
      const count = await scanSiloMediaToDb(pool);
      assert.equal(count, 2);

      const items = await listMediaAssets({}, pool);
      assert.equal(items.length, 2);

      const cover = items.find((i) => i.filename === "man_capa.jpg");
      assert.ok(cover);
      assert.equal(cover.scope, "single_man");
      assert.equal(cover.category, "cover");
      assert.equal(cover.byte_size, 16);
      assert.equal(cover.active, true);

      const listo = items.find((i) => i.filename === "listo_screen.png");
      assert.ok(listo);
      assert.equal(listo.scope, "shared");
      assert.equal(listo.category, "listo");
    });

    it("is idempotent: scanning twice does not duplicate records", async () => {
      const count1 = await scanSiloMediaToDb(pool);
      assert.equal(count1, 2);

      const count2 = await scanSiloMediaToDb(pool);
      assert.equal(count2, 2);

      const items = await listMediaAssets({}, pool);
      assert.equal(items.length, 2);
    });

    it("GET /api/v1/media filters by scope and category", async () => {
      await scanSiloMediaToDb(pool);

      // Filter by scope
      const resScope = await app.inject({
        method: "GET",
        url: "/api/v1/media?scope=single_man",
        headers: authHeaders,
      });
      assert.equal(resScope.statusCode, 200);
      const itemsScope = resScope.json();
      assert.equal(itemsScope.length, 1);
      assert.equal(itemsScope[0].filename, "man_capa.jpg");

      // Filter by scope and category
      const resCategory = await app.inject({
        method: "GET",
        url: "/api/v1/media?scope=shared&category=listo",
        headers: authHeaders,
      });
      assert.equal(resCategory.statusCode, 200);
      const itemsCategory = resCategory.json();
      assert.equal(itemsCategory.length, 1);
      assert.equal(itemsCategory[0].filename, "listo_screen.png");

      // Filter with no matches
      const resEmpty = await app.inject({
        method: "GET",
        url: "/api/v1/media?scope=couple_men",
        headers: authHeaders,
      });
      assert.equal(resEmpty.statusCode, 200);
      assert.deepEqual(resEmpty.json(), []);
    });
  });

  describe("Step 3: Upload writes to Silo and upserts into DB", () => {
    it("POST /api/v1/media/upload writes buffer to Silo and creates DB asset", async () => {
      const form = new FormData();
      form.append("scope", "single_woman");
      form.append("category", "cover");
      form.append(
        "file",
        new Blob(["uploaded-test-image-content"], { type: "image/jpeg" }),
        "uploaded_woman.jpg"
      );

      const resObj = new Response(form);
      const payload = Buffer.from(await resObj.arrayBuffer());

      const res = await app.inject({
        method: "POST",
        url: "/api/v1/media/upload",
        headers: {
          ...authHeaders,
          "content-type": resObj.headers.get("content-type")!,
        },
        payload,
      });

      assert.equal(res.statusCode, 201);
      const asset = res.json();
      assert.equal(asset.scope, "single_woman");
      assert.equal(asset.category, "cover");
      assert.equal(asset.filename, "uploaded_woman.jpg");
      assert.equal(asset.byte_size, 27);
      assert.equal(asset.storage_path, "media/single_woman/cover/uploaded_woman.jpg");

      // Verify file exists in Silo
      const siloBuf = await downloadMediaFromSilo(asset.storage_path);
      assert.equal(siloBuf.toString(), "uploaded-test-image-content");
    });

    it("minifies images with compress=true and reports the original size", async () => {
      const source = await sharp({
        create: {
          width: 2000,
          height: 3000,
          channels: 3,
          background: { r: 120, g: 60, b: 30 },
        },
      })
        .jpeg()
        .toBuffer();

      const form = new FormData();
      form.append("scope", "single_man");
      form.append("category", "cover");
      form.append(
        "file",
        new Blob([source], { type: "image/jpeg" }),
        "foto_grande.jpg"
      );

      const resObj = new Response(form);
      const payload = Buffer.from(await resObj.arrayBuffer());

      const res = await app.inject({
        method: "POST",
        url: "/api/v1/media/upload?compress=true",
        headers: {
          ...authHeaders,
          "content-type": resObj.headers.get("content-type")!,
        },
        payload,
      });

      assert.equal(res.statusCode, 201);
      const asset = res.json();
      assert.equal(asset.filename, "foto_grande.jpg");
      assert.equal(asset.compressed, true);
      assert.equal(asset.original_byte_size, source.length);
      assert.equal(asset.width, 1080);
      assert.equal(asset.height, 1620);
      assert.ok(asset.byte_size > 0);
      assert.equal(asset.storage_path, "media/single_man/cover/foto_grande.jpg");

      const stored = await downloadMediaFromSilo(asset.storage_path);
      const metadata = await sharp(stored).metadata();
      assert.equal(metadata.format, "jpeg");
      assert.equal(metadata.width, 1080);
    });

    it("adds a numeric suffix instead of overwriting an existing filename", async () => {
      const send = async () => {
        const form = new FormData();
        form.append("scope", "single_woman");
        form.append("category", "cover");
        form.append(
          "file",
          new Blob(["same-content"], { type: "image/jpeg" }),
          "mesma_foto.jpg"
        );
        const resObj = new Response(form);
        const payload = Buffer.from(await resObj.arrayBuffer());
        return app.inject({
          method: "POST",
          url: "/api/v1/media/upload",
          headers: {
            ...authHeaders,
            "content-type": resObj.headers.get("content-type")!,
          },
          payload,
        });
      };

      const first = await send();
      const second = await send();

      assert.equal(first.statusCode, 201);
      assert.equal(second.statusCode, 201);
      assert.equal(first.json().filename, "mesma_foto.jpg");
      assert.equal(second.json().filename, "mesma_foto_2.jpg");
      assert.notEqual(first.json().storage_path, second.json().storage_path);
    });

    it("queues AI naming instead of blocking the upload on Gemini", async () => {
      const form = new FormData();
      form.append("scope", "single_man");
      form.append("category", "cover");
      form.append("auto_name", "true");
      form.append(
        "file",
        new Blob(["queued-content"], { type: "image/jpeg" }),
        "IMG_9999.jpg"
      );

      const resObj = new Response(form);
      const payload = Buffer.from(await resObj.arrayBuffer());

      const res = await app.inject({
        method: "POST",
        url: "/api/v1/media/upload",
        headers: {
          ...authHeaders,
          "content-type": resObj.headers.get("content-type")!,
        },
        payload,
      });

      assert.equal(res.statusCode, 201);
      const asset = res.json();
      assert.equal(asset.filename, "img_9999.jpg");
      assert.equal(asset.ai_name_status, "pending");
      assert.equal(asset.ai_name_pending, true);
      assert.equal(asset.ai_named, false);
      assert.equal(asset.storage_path, "media/single_man/cover/img_9999.jpg");
    });

    it("marks uploads as skipped when auto_name is off", async () => {
      const form = new FormData();
      form.append("scope", "shared");
      form.append("category", "random");
      form.append(
        "file",
        new Blob(["manual-content"], { type: "image/jpeg" }),
        "manual_foto.jpg"
      );

      const resObj = new Response(form);
      const payload = Buffer.from(await resObj.arrayBuffer());

      const res = await app.inject({
        method: "POST",
        url: "/api/v1/media/upload",
        headers: {
          ...authHeaders,
          "content-type": resObj.headers.get("content-type")!,
        },
        payload,
      });

      assert.equal(res.statusCode, 201);
      const asset = res.json();
      assert.equal(asset.ai_name_status, "skipped");
      assert.equal(asset.ai_name_pending, false);
    });

    it("rejects invalid scope or category with 400", async () => {
      const form = new FormData();
      form.append("scope", "invalid_scope");
      form.append("category", "cover");
      form.append(
        "file",
        new Blob(["data"], { type: "image/jpeg" }),
        "bad_scope.jpg"
      );

      const resObj = new Response(form);
      const payload = Buffer.from(await resObj.arrayBuffer());

      const res = await app.inject({
        method: "POST",
        url: "/api/v1/media/upload",
        headers: {
          ...authHeaders,
          "content-type": resObj.headers.get("content-type")!,
        },
        payload,
      });

      assert.equal(res.statusCode, 400);
    });

    it("rejects category not valid for scope (e.g. listo for single_woman) with 400", async () => {
      const form = new FormData();
      form.append("scope", "single_woman");
      form.append("category", "listo");
      form.append(
        "file",
        new Blob(["data"], { type: "image/jpeg" }),
        "invalid_category.jpg"
      );

      const resObj = new Response(form);
      const payload = Buffer.from(await resObj.arrayBuffer());

      const res = await app.inject({
        method: "POST",
        url: "/api/v1/media/upload",
        headers: {
          ...authHeaders,
          "content-type": resObj.headers.get("content-type")!,
        },
        payload,
      });

      assert.equal(res.statusCode, 400);
    });
  });

  describe("Step 4: DELETE /api/v1/media body { storage_path }", () => {
    it("deletes asset from DB and Silo", async () => {
      // First upload an asset
      const form = new FormData();
      form.append("scope", "single_man");
      form.append("category", "cover");
      form.append(
        "file",
        new Blob(["to-be-deleted"], { type: "image/jpeg" }),
        "delete_me.jpg"
      );

      const resObj = new Response(form);
      const payload = Buffer.from(await resObj.arrayBuffer());

      const uploadRes = await app.inject({
        method: "POST",
        url: "/api/v1/media/upload",
        headers: {
          ...authHeaders,
          "content-type": resObj.headers.get("content-type")!,
        },
        payload,
      });
      assert.equal(uploadRes.statusCode, 201);
      const asset = uploadRes.json();

      // Verify exists in Silo
      const existsBefore = await siloObjectExists("media", asset.storage_path);
      assert.ok(existsBefore);

      // DELETE /api/v1/media
      const delRes = await app.inject({
        method: "DELETE",
        url: "/api/v1/media",
        headers: {
          ...authHeaders,
          "content-type": "application/json",
        },
        payload: { storage_path: asset.storage_path },
      });

      assert.equal(delRes.statusCode, 200);
      assert.equal(delRes.json().ok, true);

      // Verify file was deleted from Silo
      const existsAfter = await siloObjectExists("media", asset.storage_path);
      assert.ok(!existsAfter);

      // Verify asset is no longer returned in DB list
      const list = await listMediaAssets({ scope: "single_man" }, pool);
      assert.ok(!list.some((a) => a.storage_path === asset.storage_path));
    });

    it("returns 404 when deleting a non-existent storage_path", async () => {
      const res = await app.inject({
        method: "DELETE",
        url: "/api/v1/media",
        headers: {
          ...authHeaders,
          "content-type": "application/json",
        },
        payload: { storage_path: "media/shared/listo/does_not_exist.jpg" },
      });
      assert.equal(res.statusCode, 404);
    });

    it("direct deleteMediaAsset store function deletes asset", async () => {
      await scanSiloMediaToDb(pool);
      const items = await listMediaAssets({ scope: "single_man" }, pool);
      assert.ok(items.length > 0);

      await deleteMediaAsset(items[0].storage_path, undefined, pool);
      const after = await listMediaAssets({ scope: "single_man" }, pool);
      assert.ok(!after.some((a) => a.storage_path === items[0].storage_path));
    });
  });
});
