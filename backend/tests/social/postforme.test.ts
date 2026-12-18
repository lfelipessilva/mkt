import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { AppError } from "../../src/shared/errors.js";
import {
  PostForMePublisherAdapter,
  buildPostForMePayload,
  mapPostForMeMetrics,
  type PostForMeClient,
  type PostForMePlatformPostDto,
} from "../../src/domain/social/providers/postforme.js";

function fakeClient(overrides: Partial<PostForMeClient> = {}): PostForMeClient {
  return {
    listSocialAccounts: async () => ({ data: [] }),
    getSocialAccount: async (id) => ({
      id,
      platform: "tiktok",
      username: "conta",
      status: "connected",
    }),
    createAuthUrl: async () => ({
      url: "https://auth.postforme.example/oauth",
      platform: "tiktok",
    }),
    createPost: async () => ({ id: "sp_post_1", status: "processing" }),
    getPost: async (id) => ({ id, status: "processing" }),
    listPostResults: async () => ({ data: [] }),
    getAccountFeed: async () => ({ data: [] }),
    createUploadUrl: async () => ({
      upload_url: "https://upload.example/1",
      media_url: "https://media.example/1.jpg",
    }),
    uploadMedia: async () => {},
    ...overrides,
  };
}

const fakeFetch = (async () =>
  new Response(new Uint8Array([1, 2, 3]), {
    status: 200,
    headers: { "content-type": "image/jpeg" },
  })) as unknown as typeof fetch;

function imageUrls(count: number): string[] {
  return Array.from({ length: count }, (_, index) => `https://silo.example/slide-${index + 1}.jpg`);
}

describe("PostForMePublisherAdapter - payload building", () => {
  it("builds a TikTok carousel payload with caption, media and TikTok settings", () => {
    const payload = buildPostForMePayload({
      internalPostId: "run-123",
      caption: "Legenda do post",
      mediaUrls: ["https://media.example/1.jpg", "https://media.example/2.jpg"],
      targets: [{ externalAccountId: "spc_tiktok_1", platform: "tiktok" }],
      publishMode: "immediate",
    });

    assert.equal(payload.caption, "Legenda do post");
    assert.deepEqual(payload.social_accounts, ["spc_tiktok_1"]);
    assert.deepEqual(payload.media, [
      { url: "https://media.example/1.jpg" },
      { url: "https://media.example/2.jpg" },
    ]);
    assert.equal(payload.external_id, "run-123");
    assert.equal(payload.scheduled_at, undefined);
    assert.deepEqual(payload.platform_configurations, {
      tiktok: {
        privacy_status: "public",
        allow_comment: true,
        allow_duet: true,
        allow_stitch: true,
        auto_add_music: true,
      },
    });
    assert.equal(payload.account_configurations, undefined);
  });

  it("builds an Instagram carousel payload without TikTok-only settings", () => {
    const payload = buildPostForMePayload({
      internalPostId: "run-ig",
      caption: "Legenda IG",
      mediaUrls: imageUrls(10),
      targets: [{ externalAccountId: "spc_ig_1", platform: "instagram" }],
      publishMode: "scheduled",
      scheduledAt: "2026-12-10T15:00:00.000Z",
    });

    assert.equal(payload.social_accounts.length, 1);
    assert.equal(payload.media?.length, 10);
    assert.equal(payload.scheduled_at, "2026-12-10T15:00:00.000Z");
    assert.equal(payload.platform_configurations, undefined);
  });

  it("rejects more than 10 images for Instagram with a clear error", () => {
    assert.throws(
      () =>
        buildPostForMePayload({
          internalPostId: "run-ig",
          caption: "x",
          mediaUrls: imageUrls(11),
          targets: [{ externalAccountId: "spc_ig_1", platform: "instagram" }],
          publishMode: "immediate",
        }),
      (error: unknown) => {
        assert.ok(error instanceof AppError);
        assert.equal(error.code, "platform_media_limit");
        assert.match(error.message, /Instagram aceita no máximo 10/);
        return true;
      }
    );
  });

  it("rejects more than 35 images for TikTok", () => {
    assert.throws(
      () =>
        buildPostForMePayload({
          internalPostId: "run-tt",
          caption: "x",
          mediaUrls: imageUrls(36),
          targets: [{ externalAccountId: "spc_tt_1", platform: "tiktok" }],
          publishMode: "immediate",
        }),
      (error: unknown) => {
        assert.ok(error instanceof AppError);
        assert.equal(error.code, "platform_media_limit");
        assert.match(error.message, /TikTok aceita no máximo 35/);
        return true;
      }
    );
  });

  it("supports several accounts with per-account caption overrides", () => {
    const payload = buildPostForMePayload({
      internalPostId: "run-multi",
      caption: "Legenda base",
      mediaUrls: imageUrls(2),
      targets: [
        {
          externalAccountId: "spc_tt_1",
          platform: "tiktok",
          caption: "Legenda TikTok da persona",
        },
        { externalAccountId: "spc_ig_1", platform: "instagram" },
      ],
      publishMode: "immediate",
    });

    assert.deepEqual(payload.social_accounts, ["spc_tt_1", "spc_ig_1"]);
    assert.deepEqual(payload.account_configurations, [
      {
        social_account_id: "spc_tt_1",
        configuration: { caption: "Legenda TikTok da persona" },
      },
    ]);
    assert.ok(payload.platform_configurations?.tiktok);
  });

  it("requires scheduledAt for scheduled posts", () => {
    assert.throws(
      () =>
        buildPostForMePayload({
          internalPostId: "run-1",
          caption: "x",
          mediaUrls: imageUrls(2),
          targets: [{ externalAccountId: "spc_1", platform: "tiktok" }],
          publishMode: "scheduled",
        }),
      (error: unknown) => {
        assert.ok(error instanceof AppError);
        assert.equal(error.code, "validation_error");
        return true;
      }
    );
  });
});

describe("PostForMePublisherAdapter - publishing", () => {
  it("uploads media and creates a post for every target with overrides", async () => {
    let createdPayload: Record<string, unknown> | null = null;
    let uploads = 0;
    const client = fakeClient({
      createUploadUrl: async () => {
        uploads++;
        return {
          upload_url: `https://upload.example/${uploads}`,
          media_url: `https://media.example/${uploads}.jpg`,
        };
      },
      createPost: async (input) => {
        createdPayload = input as unknown as Record<string, unknown>;
        return { id: "sp_post_42", status: "processing" };
      },
    });
    const adapter = new PostForMePublisherAdapter(client, "pk_test", fakeFetch);

    const result = await adapter.publishPost({
      internalPostId: "run-42",
      externalAccountId: "spc_tt_1",
      caption: "Legenda base",
      media: { type: "carousel", imageUrls: imageUrls(3) },
      publishMode: "immediate",
      targets: [
        { externalAccountId: "spc_tt_1", platform: "tiktok", caption: "TikTok persona" },
        { externalAccountId: "spc_ig_1", platform: "instagram" },
      ],
    });

    assert.equal(result.externalPostId, "sp_post_42");
    assert.equal(result.status, "processing");
    assert.equal(uploads, 3);
    assert.ok(createdPayload);
    assert.deepEqual(createdPayload!.social_accounts, ["spc_tt_1", "spc_ig_1"]);
    assert.deepEqual(createdPayload!.media, [
      { url: "https://media.example/1.jpg" },
      { url: "https://media.example/2.jpg" },
      { url: "https://media.example/3.jpg" },
    ]);
    assert.deepEqual(createdPayload!.account_configurations, [
      {
        social_account_id: "spc_tt_1",
        configuration: { caption: "TikTok persona" },
      },
    ]);
  });

  it("resolves the platform from the provider account when the target omits it", async () => {
    let requestedAccount: string | null = null;
    let createdPayload: any = null;
    const client = fakeClient({
      getSocialAccount: async (id) => {
        requestedAccount = id;
        return { id, platform: "instagram", username: "ig", status: "connected" };
      },
      createPost: async (input) => {
        createdPayload = input;
        return { id: "sp_post_ig", status: "scheduled" };
      },
    });
    const adapter = new PostForMePublisherAdapter(client, "pk_test", fakeFetch);

    const result = await adapter.publishPost({
      internalPostId: "run-ig",
      externalAccountId: "spc_ig_1",
      caption: "x",
      media: { type: "carousel", imageUrls: imageUrls(2) },
      publishMode: "scheduled",
      scheduledAt: "2026-12-10T15:00:00.000Z",
    });

    assert.equal(requestedAccount, "spc_ig_1");
    assert.equal(result.status, "queued");
    assert.equal(createdPayload.scheduled_at, "2026-12-10T15:00:00.000Z");
    assert.equal(createdPayload.platform_configurations, undefined);
  });

  it("maps a processed post with failed results to failed", async () => {
    const client = fakeClient({
      createPost: async () => ({ id: "sp_failed", status: "processed" }),
      listPostResults: async () => ({
        data: [
          {
            id: "spr_1",
            social_account_id: "spc_tt_1",
            post_id: "sp_failed",
            success: false,
            error: { message: "TikTok rejected the media" },
            platform_data: null,
          },
        ],
      }),
    });
    const adapter = new PostForMePublisherAdapter(client, "pk_test", fakeFetch);

    const result = await adapter.publishPost({
      internalPostId: "run-fail",
      externalAccountId: "spc_tt_1",
      caption: "x",
      media: { type: "carousel", imageUrls: imageUrls(2) },
      publishMode: "immediate",
      targets: [{ externalAccountId: "spc_tt_1", platform: "tiktok" }],
    });

    assert.equal(result.status, "failed");
    assert.match(result.errorMessage || "", /TikTok rejected the media/);
  });

  it("maps a processed post with a successful result to published with the post URL", async () => {
    const client = fakeClient({
      createPost: async () => ({ id: "sp_ok", status: "processed" }),
      listPostResults: async () => ({
        data: [
          {
            id: "spr_1",
            social_account_id: "spc_ig_1",
            post_id: "sp_ok",
            success: true,
            platform_data: {
              id: "1789",
              url: "https://www.instagram.com/p/abc",
            },
          },
        ],
      }),
    });
    const adapter = new PostForMePublisherAdapter(client, "pk_test", fakeFetch);

    const result = await adapter.publishPost({
      internalPostId: "run-ok",
      externalAccountId: "spc_ig_1",
      caption: "x",
      media: { type: "carousel", imageUrls: imageUrls(2) },
      publishMode: "immediate",
      targets: [{ externalAccountId: "spc_ig_1", platform: "instagram" }],
    });

    assert.equal(result.status, "published");
    assert.equal(result.postUrl, "https://www.instagram.com/p/abc");
    assert.ok(result.publishedAt);
  });

  it("maps an Instagram business/creator API error to a clear error", async () => {
    const client = fakeClient({
      createPost: async () => {
        throw new AppError(
          "Post for Me API error (400): Instagram account must be a business or creator account",
          502,
          "postforme_http_error"
        );
      },
    });
    const adapter = new PostForMePublisherAdapter(client, "pk_test", fakeFetch);

    await assert.rejects(
      () =>
        adapter.publishPost({
          internalPostId: "run-ig",
          externalAccountId: "spc_ig_1",
          caption: "x",
          media: { type: "carousel", imageUrls: imageUrls(2) },
          publishMode: "immediate",
          targets: [{ externalAccountId: "spc_ig_1", platform: "instagram" }],
        }),
      (error: unknown) => {
        assert.ok(error instanceof AppError);
        assert.equal(error.code, "instagram_not_business");
        assert.match(error.message, /Business ou Criadora/);
        return true;
      }
    );
  });
});

describe("PostForMePublisherAdapter - accounts, auth and status", () => {
  it("lists connected TikTok and Instagram accounts, skipping disconnected and unsupported ones", async () => {
    const client = fakeClient({
      listSocialAccounts: async () => ({
        data: [
          {
            id: "spc_tt",
            platform: "tiktok",
            username: "@persona",
            status: "connected",
            external_id: "rebeca.andrade.daily",
            metadata: { display_name: "Rebeca" },
          },
          {
            id: "spc_ig",
            platform: "instagram",
            username: "persona.ig",
            status: "connected",
          },
          {
            id: "spc_off",
            platform: "tiktok",
            username: "off",
            status: "disconnected",
          },
          { id: "spc_yt", platform: "youtube", username: "yt", status: "connected" },
        ],
        meta: { next: null },
      }),
    });
    const adapter = new PostForMePublisherAdapter(client, "pk_test");

    const accounts = await adapter.listConnectedAccounts();
    assert.deepEqual(
      accounts.map((account) => [account.externalAccountId, account.service]),
      [
        ["spc_tt", "tiktok"],
        ["spc_ig", "instagram"],
      ]
    );
    assert.equal(accounts[0].provider, "postforme");
    assert.equal(accounts[0].username, "persona");
    assert.equal(accounts[0].externalId, "rebeca.andrade.daily");
  });

  it("paginates social accounts while the API returns a next page", async () => {
    const calls: number[] = [];
    const client = fakeClient({
      listSocialAccounts: async ({ offset = 0 } = {}) => {
        calls.push(offset);
        if (offset === 0) {
          return {
            data: [{ id: "spc_1", platform: "tiktok", username: "a", status: "connected" }],
            meta: { next: "page-2", offset: 0, limit: 1 },
          };
        }
        return {
          data: [{ id: "spc_2", platform: "instagram", username: "b", status: "connected" }],
          meta: { next: null },
        };
      },
    });
    const adapter = new PostForMePublisherAdapter(client, "pk_test");

    const accounts = await adapter.listConnectedAccounts();
    assert.deepEqual(calls, [0, 100]);
    assert.equal(accounts.length, 2);
  });

  it("requests an auth URL with post and feed permissions and the external id", async () => {
    let authInput: Record<string, unknown> | null = null;
    const client = fakeClient({
      createAuthUrl: async (input) => {
        authInput = input as unknown as Record<string, unknown>;
        return { url: "https://auth.example/url", platform: "instagram" };
      },
    });
    const adapter = new PostForMePublisherAdapter(client, "pk_test");

    const url = await adapter.getAuthUrl({
      platform: "instagram",
      externalId: "rebeca.andrade.daily",
      redirectUrl: "https://app.example/callback",
    });

    assert.equal(url, "https://auth.example/url");
    assert.deepEqual(authInput, {
      platform: "instagram",
      permissions: ["posts", "feeds"],
      external_id: "rebeca.andrade.daily",
      redirect_url_override: "https://app.example/callback",
    });
  });

  it("reads a post status through the results endpoint", async () => {
    const client = fakeClient({
      getPost: async (id) => ({ id, status: "processed" }),
      listPostResults: async () => ({
        data: [
          {
            id: "spr_1",
            social_account_id: "spc_tt",
            post_id: "sp_1",
            success: true,
            platform_data: { id: "tt_1", url: "https://tiktok.com/@x/photo/1" },
          },
        ],
      }),
    });
    const adapter = new PostForMePublisherAdapter(client, "pk_test");

    const status = await adapter.getPostStatus("sp_1");
    assert.equal(status.status, "published");
    assert.equal(status.postUrl, "https://tiktok.com/@x/photo/1");
  });
});

describe("PostForMePublisherAdapter - metrics mapping", () => {
  it("maps TikTok metrics", () => {
    const item: PostForMePlatformPostDto = {
      platform: "tiktok",
      platform_post_id: "tt_1",
      social_account_id: "spc_tt",
      platform_url: "https://tiktok.com/@x/photo/1",
      metrics: {
        view_count: 1500,
        like_count: 120,
        comment_count: 8,
        share_count: 4,
      },
    };

    const metrics = mapPostForMeMetrics(item, "tiktok", "sp_1");
    assert.ok(metrics);
    assert.equal(metrics.externalPostId, "sp_1");
    assert.equal(metrics.views, 1500);
    assert.equal(metrics.likes, 120);
    assert.equal(metrics.comments, 8);
    assert.equal(metrics.shares, 4);
    assert.equal(metrics.saves, 0);
    assert.equal(metrics.postUrl, "https://tiktok.com/@x/photo/1");
  });

  it("maps Instagram metrics including saves, reach and profile visits", () => {
    const item: PostForMePlatformPostDto = {
      platform: "instagram",
      platform_post_id: "ig_1",
      social_account_id: "spc_ig",
      platform_url: "https://www.instagram.com/p/abc",
      metrics: {
        views: 900,
        likes: 80,
        comments: 5,
        shares: 3,
        saved: 11,
        reach: 700,
        profile_visits: 6,
      },
    };

    const metrics = mapPostForMeMetrics(item, "instagram", "sp_2");
    assert.ok(metrics);
    assert.equal(metrics.views, 900);
    assert.equal(metrics.likes, 80);
    assert.equal(metrics.comments, 5);
    assert.equal(metrics.shares, 3);
    assert.equal(metrics.saves, 11);
    assert.equal(metrics.reach, 700);
    assert.equal(metrics.profileVisits, 6);
  });

  it("returns null when the feed has no metrics", () => {
    const item: PostForMePlatformPostDto = {
      platform: "tiktok",
      platform_post_id: "tt_1",
      social_account_id: "spc_tt",
      platform_url: "https://tiktok.com/@x/photo/1",
      metrics: null,
    };
    assert.equal(mapPostForMeMetrics(item), null);
  });

  it("queries the account feed with the post id and metrics expansion", async () => {
    let feedQuery: Record<string, unknown> | null = null;
    const client = fakeClient({
      getAccountFeed: async (_accountId, query) => {
        feedQuery = query as unknown as Record<string, unknown>;
        return {
          data: [
            {
              platform: "instagram",
              platform_post_id: "ig_1",
              social_post_id: "sp_9",
              social_account_id: "spc_ig",
              platform_url: "https://www.instagram.com/p/abc",
              metrics: { views: 10, likes: 2, saved: 1, profile_visits: 3 },
            },
          ],
        };
      },
    });
    const adapter = new PostForMePublisherAdapter(client, "pk_test");

    const metrics = await adapter.getPostMetrics("sp_9", {
      externalAccountId: "spc_ig",
      platform: "instagram",
    });

    assert.ok(metrics);
    assert.equal(metrics.saves, 1);
    assert.equal(metrics.profileVisits, 3);
    assert.deepEqual(feedQuery, {
      social_post_id: ["sp_9"],
      expand: ["metrics"],
      limit: 50,
    });
  });
});
