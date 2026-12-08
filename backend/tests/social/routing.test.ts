import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  normalizeSocialPlatform,
  platformFromAccountMetadata,
  resolveProviderForAccount,
  resolveProviderForPost,
} from "../../src/domain/social/routing.js";

describe("social provider routing", () => {
  it("selects Post for Me only when the account says postforme", () => {
    assert.equal(resolveProviderForAccount({ social_provider: "postforme" }), "postforme");
    assert.equal(resolveProviderForAccount({ social_provider: "POSTFORME" }), "postforme");
    assert.equal(resolveProviderForAccount({ social_provider: "zernio" }), "zernio");
    assert.equal(resolveProviderForAccount({ social_provider: "buffer" }), "zernio");
    assert.equal(resolveProviderForAccount({ social_provider: null }), "zernio");
  });

  it("prefers the provider stored on the post over the account provider", () => {
    assert.equal(resolveProviderForPost("postforme", "zernio"), "postforme");
    assert.equal(resolveProviderForPost("zernio", "postforme"), "zernio");
    assert.equal(resolveProviderForPost(null, "postforme"), "postforme");
    assert.equal(resolveProviderForPost(undefined, null), "zernio");
  });

  it("reads the platform from account metadata", () => {
    assert.equal(platformFromAccountMetadata({ platform: "instagram" }), "instagram");
    assert.equal(platformFromAccountMetadata({ service: "TikTok" }), "tiktok");
    assert.equal(platformFromAccountMetadata({ channel_platform: "@Instagram" }), "instagram");
    assert.equal(platformFromAccountMetadata({}), undefined);
    assert.equal(platformFromAccountMetadata(null), undefined);
  });

  it("normalizes supported platform names only", () => {
    assert.equal(normalizeSocialPlatform("TikTok"), "tiktok");
    assert.equal(normalizeSocialPlatform("@instagram"), "instagram");
    assert.equal(normalizeSocialPlatform("youtube"), undefined);
    assert.equal(normalizeSocialPlatform(undefined), undefined);
  });
});
