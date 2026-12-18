import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../../src/app.js";
import {
  enableMockSilo,
  disableMockSilo,
  resetMockSilo,
  uploadMediaToSilo,
  resetSignedUrlClients,
  signMediaUrl,
  signCarouselUrl,
} from "../../src/shared/storage/silo.js";

describe("Signed Silo URLs", { timeout: 60000 }, () => {
  let app: FastifyInstance;
  const testToken = "test-secret-token-sign";
  const authHeaders = { authorization: `Bearer ${testToken}` };
  const envKeys = [
    "API_TOKEN",
    "SILO_SERVER_URL",
    "SILO_ACCESS_KEY",
    "SILO_SECRET_KEY",
    "SILO_MEDIA_BUCKET",
    "SILO_CAROUSELS_BUCKET",
    "SILO_PUBLIC_URL",
  ] as const;
  const savedEnv: Record<string, string | undefined> = {};

  before(async () => {
    for (const key of envKeys) {
      savedEnv[key] = process.env[key];
    }
    process.env.API_TOKEN = testToken;
    delete process.env.SILO_SERVER_URL;
    delete process.env.SILO_ACCESS_KEY;
    delete process.env.SILO_SECRET_KEY;
    delete process.env.SILO_PUBLIC_URL;
    delete process.env.SILO_MEDIA_BUCKET;
    delete process.env.SILO_CAROUSELS_BUCKET;

    enableMockSilo();
    resetMockSilo();
    resetSignedUrlClients();
    await uploadMediaToSilo(
      "media/single_man/cover/cache_test.jpg",
      Buffer.from("sample-jpg-bytes"),
      "image/jpeg"
    );
    app = await buildApp();
  });

  after(async () => {
    if (app) {
      await app.close();
    }
    disableMockSilo();
    resetSignedUrlClients();
    for (const key of envKeys) {
      if (savedEnv[key] === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = savedEnv[key];
      }
    }
  });

  it("POST /api/v1/media/sign signs media and carousel paths, omits traversal, and signs missing keys without network", async () => {
    const mediaPath = "media/single_man/cover/does_not_exist.jpg";
    const carouselPath = "output/run_1/slide_1.jpg";
    const invalidPath = "../etc/passwd";

    const res = await app.inject({
      method: "POST",
      url: "/api/v1/media/sign",
      headers: { ...authHeaders, "content-type": "application/json" },
      payload: { paths: [mediaPath, carouselPath, invalidPath] },
    });

    assert.equal(res.statusCode, 200);
    const body = res.json() as { urls: Record<string, string> };
    assert.ok(body.urls[mediaPath], "media path should be signed");
    assert.ok(body.urls[carouselPath], "carousel path should be signed");
    assert.equal(body.urls[invalidPath], undefined, "invalid path should be omitted");

    assert.match(body.urls[mediaPath], /X-Amz-Signature=/);
    assert.match(body.urls[mediaPath], /\/media\/single_man\/cover\/does_not_exist\.jpg\?/);

    assert.match(body.urls[carouselPath], /X-Amz-Signature=/);
    assert.match(body.urls[carouselPath], /\/carousels\/run_1\/slide_1\.jpg\?/);
  });

  it("signMediaUrl uses Silo configuration and resolves without network or S3 mocks", async () => {
    process.env.SILO_SERVER_URL = "http://127.0.0.1:1";
    process.env.SILO_ACCESS_KEY = "sign-access-key";
    process.env.SILO_SECRET_KEY = "sign-secret-key";
    process.env.SILO_PUBLIC_URL = "https://public-silo.example.com/";
    process.env.SILO_MEDIA_BUCKET = "media";
    process.env.SILO_CAROUSELS_BUCKET = "carousels";
    resetSignedUrlClients();

    const mediaUrl = await signMediaUrl("media/shared/random/missing.jpg", 120);
    assert.match(
      mediaUrl,
      /^https:\/\/public-silo\.example\.com\/media\/shared\/random\/missing\.jpg\?/
    );
    assert.match(mediaUrl, /X-Amz-Signature=/);
    assert.match(mediaUrl, /X-Amz-Expires=120/);

    delete process.env.SILO_PUBLIC_URL;
    resetSignedUrlClients();

    const carouselUrl = await signCarouselUrl("output/run_2/slide_2.jpg");
    assert.match(
      carouselUrl,
      /^http:\/\/127\.0\.0\.1:1\/carousels\/run_2\/slide_2\.jpg\?/
    );
    assert.match(carouselUrl, /X-Amz-Signature=/);

    delete process.env.SILO_SERVER_URL;
    delete process.env.SILO_ACCESS_KEY;
    delete process.env.SILO_SECRET_KEY;
    delete process.env.SILO_MEDIA_BUCKET;
    delete process.env.SILO_CAROUSELS_BUCKET;
    resetSignedUrlClients();
  });

  it("GET /api/v1/media/file returns private cache-control with max-age=3600", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/api/v1/media/file?path=single_man/cover/cache_test.jpg",
      headers: authHeaders,
    });

    assert.equal(res.statusCode, 200);
    assert.equal(res.body, "sample-jpg-bytes");
    const cacheControl = res.headers["cache-control"] as string;
    assert.ok(cacheControl, "cache-control header should be present");
    assert.match(cacheControl, /max-age=3600/);
  });
});
