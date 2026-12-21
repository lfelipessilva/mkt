import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { AppError } from "../../src/shared/errors.js";
import {
  ZernioPublisherAdapter,
  getZernioSdk,
  resetZernioCaches,
  musicSoundId,
  pickMusicSoundId,
  type ZernioSdk,
} from "../../src/domain/social/providers/zernio.js";

function client(partial: Partial<ZernioSdk>): ZernioSdk {
  return partial as ZernioSdk;
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function stubFetch(handler: (request: Request) => Response | Promise<Response>) {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = input instanceof Request ? input : new Request(input, init);
    return handler(request);
  }) as typeof fetch;
  return {
    restore() {
      globalThis.fetch = originalFetch;
    },
  };
}

describe("ZernioPublisherAdapter", () => {
  it("uses apiKey provided to constructor over env", async () => {
    const adapter = new ZernioPublisherAdapter(undefined, "zk_custom_test_key");
    assert.strictEqual((adapter as any).apiKey, "zk_custom_test_key");
  });

  it("uses clip.id, then track id", () => {
    assert.equal(musicSoundId([{ id: "track", clip: { id: "clip" } }]), "clip");
    assert.equal(musicSoundId([{ id: "track" }]), "track");
    assert.equal(musicSoundId([]), null);
  });

  it("rotates the chart track by run id instead of always the first", () => {
    const tracks = Array.from({ length: 10 }, (_, index) => ({ id: `track-${index}` }));
    const picks = new Set(
      Array.from({ length: 50 }, (_, index) => pickMusicSoundId(tracks, `run-${index}`))
    );

    assert.ok(picks.size > 1);
    assert.equal(pickMusicSoundId(tracks, "run-1"), pickMusicSoundId(tracks, "run-1"));
    assert.equal(pickMusicSoundId(tracks, "run-1"), "track-6");
    assert.equal(pickMusicSoundId([], "run-1"), null);
    assert.equal(pickMusicSoundId([{ id: "only" }], "run-1"), "only");
    assert.equal(pickMusicSoundId([{ id: "full", clip: { id: "clip" } }], "run-1"), "clip");
  });

  it("uses a different chart track for different runs", async () => {
    const soundIds: string[] = [];
    const tracks = Array.from({ length: 10 }, (_, index) => ({ id: `track-${index}` }));
    const adapter = new ZernioPublisherAdapter(
      client({
        accounts: {
          listAccounts: async () => ({ data: { accounts: [] } }),
          listTikTokCommercialMusic: async () => ({ data: { tracks } }),
        },
        posts: {
          createPost: async (options) => {
            const settings = options.body.tiktokSettings as {
              musicSoundInfo: { musicSoundId: string };
            };
            soundIds.push(settings.musicSoundInfo.musicSoundId);
            return { data: { post: { _id: "post", status: "published" } } };
          },
          getPost: async () => ({ data: {} }),
        },
      })
    );

    for (const internalPostId of ["run-1", "run-2", "run-3"]) {
      await adapter.publishPost({
        internalPostId,
        externalAccountId: "acc",
        caption: "oi",
        media: { type: "carousel", imageUrls: ["https://cdn.example/1.jpg"] },
        publishMode: "immediate",
      });
    }

    assert.equal(new Set(soundIds).size, 3);
  });

  it("lists only active tiktok accounts", async () => {
    const adapter = new ZernioPublisherAdapter(
      client({
        accounts: {
          listAccounts: async () => ({
            data: {
              accounts: [
                { _id: "tt", platform: "tiktok", username: "@ada", isActive: true, enabled: true },
                { _id: "ig", platform: "instagram", username: "ig", isActive: true },
                { _id: "off", platform: "tiktok", username: "off", isActive: false },
              ],
            },
          }),
          listTikTokCommercialMusic: async () => ({ data: { tracks: [] } }),
        },
      })
    );
    const accounts = await adapter.listConnectedAccounts();
    assert.deepEqual(
      accounts.map((account) => account.externalAccountId),
      ["tt"]
    );
    assert.equal(accounts[0].provider, "zernio");
    assert.equal(accounts[0].username, "ada");
  });

  it("does not create a post when the chart has no track", async () => {
    let created = false;
    const adapter = new ZernioPublisherAdapter(
      client({
        accounts: {
          listAccounts: async () => ({ data: { accounts: [] } }),
          listTikTokCommercialMusic: async () => ({ data: { tracks: [] } }),
        },
        posts: {
          createPost: async () => {
            created = true;
            return { data: { post: { _id: "nope", status: "published" } } };
          },
          getPost: async () => ({ data: {} }),
        },
      })
    );
    await assert.rejects(
      () =>
        adapter.publishPost({
          internalPostId: "run",
          externalAccountId: "acc",
          caption: "oi",
          media: { type: "carousel", imageUrls: ["https://cdn.example/1.jpg", "https://cdn.example/2.jpg"] },
          publishMode: "immediate",
        }),
      (err: unknown) => err instanceof AppError && err.code === "zernio_music_required"
    );
    assert.equal(created, false);
  });

  it("publishes a photo carousel with the clip id", async () => {
    let body: Record<string, unknown> | undefined;
    const adapter = new ZernioPublisherAdapter(
      client({
        accounts: {
          listAccounts: async () => ({ data: { accounts: [] } }),
          listTikTokCommercialMusic: async () => ({
            data: { tracks: [{ id: "full", clip: { id: "clip-1" } }] },
          }),
        },
        posts: {
          createPost: async (options) => {
            body = options.body;
            return { data: { post: { _id: "post1", status: "scheduled" } } };
          },
          getPost: async () => ({ data: {} }),
        },
      })
    );
    const result = await adapter.publishPost({
      internalPostId: "run",
      externalAccountId: "acc",
      caption: "legenda",
      media: { type: "carousel", imageUrls: ["https://cdn.example/1.jpg"] },
      publishMode: "immediate",
    });
    assert.equal(result.externalPostId, "post1");
    assert.equal(result.status, "processing");
    const settings = body?.tiktokSettings as { media_type: string; musicSoundInfo: { musicSoundId: string } };
    assert.equal(settings.media_type, "photo");
    assert.equal(settings.musicSoundInfo.musicSoundId, "clip-1");
    assert.equal(body?.publishNow, true);
  });

  it("retries with another commercial music track when TikTok rejects the sound with 51065", async () => {
    const tracks = [
      { id: "bad-track", clip: { id: "bad-clip" } },
      { id: "good-track", clip: { id: "good-clip" } },
    ];
    const primarySound = pickMusicSoundId(tracks, "run")!;
    const attemptedSounds: string[] = [];

    const adapter = new ZernioPublisherAdapter(
      client({
        accounts: {
          listAccounts: async () => ({ data: { accounts: [] } }),
          listTikTokCommercialMusic: async () => ({ data: { tracks } }),
        },
        posts: {
          createPost: async (options) => {
            const settings = options.body.tiktokSettings as {
              musicSoundInfo: { musicSoundId: string };
            };
            const soundId = settings.musicSoundInfo.musicSoundId;
            attemptedSounds.push(soundId);
            if (soundId === primarySound) {
              return {
                data: {
                  post: {
                    _id: "failed-post",
                    status: "failed",
                    platforms: [
                      {
                        platform: "tiktok",
                        errorMessage:
                          "TikTok Business API /business/photo/publish/ failed (code 51065): Something is wrong. Please try again later.",
                        platformError: {
                          code: 51065,
                          message: "Something is wrong. Please try again later.",
                        },
                      },
                    ],
                  },
                },
              };
            }
            return { data: { post: { _id: "retried-post", status: "published" } } };
          },
          getPost: async () => ({ data: {} }),
        },
      })
    );

    const result = await adapter.publishPost({
      internalPostId: "run",
      externalAccountId: "acc",
      caption: "legenda",
      media: { type: "carousel", imageUrls: ["https://cdn.example/1.jpg"] },
      publishMode: "immediate",
    });

    assert.equal(result.status, "published");
    assert.equal(result.externalPostId, "retried-post");
    assert.equal(attemptedSounds.length, 2);
    assert.equal(attemptedSounds[0], primarySound);
    assert.notEqual(attemptedSounds[1], primarySound);
  });

  it("treats a partial post as published for this TikTok-only flow", async () => {
    const adapter = new ZernioPublisherAdapter(
      client({
        posts: {
          createPost: async () => ({ data: {} }),
          getPost: async () => ({ data: { post: { _id: "post-partial", status: "partial" } } }),
        },
      })
    );

    const status = await adapter.getPostStatus("post-partial");
    assert.equal(status.status, "published");
  });

  it("maps Zernio analytics into post metrics", async () => {
    const adapter = new ZernioPublisherAdapter(
      client({
        analytics: {
          getAnalytics: async (options) => {
            assert.equal(options?.query?.postId, "post-metrics");
            return {
              data: {
                postId: "post-metrics",
                syncStatus: "synced",
                analytics: {
                  views: 61,
                  likes: 6,
                  comments: 2,
                  shares: 3,
                  lastUpdated: "2026-11-16T22:32:14Z",
                },
                platformPostUrl: "https://www.tiktok.com/@rebeca.andrade.daily/video/7708859399561055495",
              },
            };
          },
        },
      })
    );

    const metrics = await adapter.getPostMetrics("post-metrics");
    assert.deepEqual(metrics, {
      externalPostId: "post-metrics",
      views: 61,
      likes: 6,
      comments: 2,
      shares: 3,
      saves: 0,
      collectedAt: "2026-11-16T22:32:14Z",
      postUrl: "https://www.tiktok.com/@rebeca.andrade.daily/video/7708859399561055495",
    });
  });

  it("does not overwrite metrics while Zernio still reports pending sync", async () => {
    const adapter = new ZernioPublisherAdapter(
      client({
        analytics: {
          getAnalytics: async () => ({
            data: {
              syncStatus: "pending",
              analytics: { views: 0, likes: 0, comments: 0, shares: 0 },
            },
          }),
        },
      })
    );

    assert.equal(await adapter.getPostMetrics("post-pending"), null);
  });

  it("does not overwrite metrics with a zeroed payload without sync timestamp", async () => {
    const adapter = new ZernioPublisherAdapter(
      client({
        analytics: {
          getAnalytics: async () => ({
            data: {
              syncStatus: "synced",
              analytics: { views: 0, likes: 0, comments: 0, shares: 0, lastUpdated: null },
            },
          }),
        },
      })
    );

    assert.equal(await adapter.getPostMetrics("post-zero"), null);
  });

  it("caches one sdk per api key and resets caches", () => {
    resetZernioCaches();
    const first = getZernioSdk("k1");
    assert.strictEqual(getZernioSdk("k1"), first);
    assert.notStrictEqual(getZernioSdk("k2"), first);
    resetZernioCaches();
    assert.notStrictEqual(getZernioSdk("k1"), first);
  });

  it("resolves and caches the profile id from listProfiles", async () => {
    resetZernioCaches();
    let listCalls = 0;
    const adapter = new ZernioPublisherAdapter(
      client({
        profiles: {
          listProfiles: async () => {
            listCalls += 1;
            return { data: { profiles: [{ _id: "p1" }] } };
          },
          createProfile: async () => ({ data: { profile: { _id: "unused" } } }),
        },
        connect: {
          getConnectUrl: async (options) => {
            assert.equal(options.query.profileId, "p1");
            return { data: { authUrl: "https://auth.example/tiktok" } };
          },
        },
      })
    );

    assert.equal(await adapter.getTikTokConnectUrl(), "https://auth.example/tiktok");
    assert.equal(await adapter.getTikTokConnectUrl(), "https://auth.example/tiktok");
    assert.equal(listCalls, 1);
    resetZernioCaches();
  });

  it("creates the profile only once for concurrent connect url calls", async () => {
    resetZernioCaches();
    let createCalls = 0;
    const adapter = new ZernioPublisherAdapter(
      client({
        profiles: {
          listProfiles: async () => ({ data: { profiles: [] } }),
          createProfile: async () => {
            createCalls += 1;
            return { data: { profile: { _id: "created" } } };
          },
        },
        connect: {
          getConnectUrl: async (options) => {
            assert.equal(options.query.profileId, "created");
            return { data: { authUrl: "https://auth.example/tiktok" } };
          },
        },
      })
    );

    const [first, second] = await Promise.all([
      adapter.getTikTokConnectUrl(),
      adapter.getTikTokConnectUrl(),
    ]);
    assert.equal(first, "https://auth.example/tiktok");
    assert.equal(second, "https://auth.example/tiktok");
    assert.equal(createCalls, 1);
    resetZernioCaches();
  });

  it("keeps injected client profile ids isolated per adapter instance", async () => {
    resetZernioCaches();
    let callsA = 0;
    let callsB = 0;
    const adapterA = new ZernioPublisherAdapter(
      client({
        profiles: {
          listProfiles: async () => {
            callsA += 1;
            return { data: { profiles: [{ _id: "profile-a" }] } };
          },
          createProfile: async () => ({ data: { profile: { _id: "unused" } } }),
        },
        connect: {
          getConnectUrl: async (options) => {
            assert.equal(options.query.profileId, "profile-a");
            return { data: { authUrl: "https://auth.example/a" } };
          },
        },
      }),
      "zk_shared_key"
    );
    const adapterB = new ZernioPublisherAdapter(
      client({
        profiles: {
          listProfiles: async () => {
            callsB += 1;
            return { data: { profiles: [{ _id: "profile-b" }] } };
          },
          createProfile: async () => ({ data: { profile: { _id: "unused" } } }),
        },
        connect: {
          getConnectUrl: async (options) => {
            assert.equal(options.query.profileId, "profile-b");
            return { data: { authUrl: "https://auth.example/b" } };
          },
        },
      }),
      "zk_shared_key"
    );

    assert.equal(await adapterA.getTikTokConnectUrl(), "https://auth.example/a");
    assert.equal(await adapterB.getTikTokConnectUrl(), "https://auth.example/b");
    assert.equal(await adapterA.getTikTokConnectUrl(), "https://auth.example/a");
    assert.equal(await adapterB.getTikTokConnectUrl(), "https://auth.example/b");
    assert.equal(callsA, 1);
    assert.equal(callsB, 1);
    resetZernioCaches();
  });

  it("caches the module-scoped profile id per api key across adapters", async () => {
    resetZernioCaches();
    let callsA = 0;
    let callsB = 0;
    const fetchStub = stubFetch((request) => {
      const url = new URL(request.url);
      const authorization = request.headers.get("authorization");
      if (url.pathname === "/api/v1/profiles") {
        if (authorization === "Bearer zk_module_key_a") {
          callsA += 1;
          return jsonResponse({ profiles: [{ _id: "profile-a" }] });
        }
        if (authorization === "Bearer zk_module_key_b") {
          callsB += 1;
          return jsonResponse({ profiles: [{ _id: "profile-b" }] });
        }
        throw new Error(`unexpected authorization ${authorization}`);
      }
      throw new Error(`unexpected request ${request.method} ${request.url}`);
    });
    try {
      const adapterA1 = new ZernioPublisherAdapter(undefined, "zk_module_key_a");
      const adapterA2 = new ZernioPublisherAdapter(undefined, "zk_module_key_a");
      const adapterB = new ZernioPublisherAdapter(undefined, "zk_module_key_b");

      assert.equal(await adapterA1.resolveProfileId(), "profile-a");
      assert.equal(await adapterA2.resolveProfileId(), "profile-a");
      assert.equal(await adapterB.resolveProfileId(), "profile-b");
      assert.equal(await adapterA1.resolveProfileId(), "profile-a");
      assert.equal(callsA, 1);
      assert.equal(callsB, 1);
    } finally {
      fetchStub.restore();
      resetZernioCaches();
    }
  });

  it("dedupes concurrent module-scoped profile lookups for the same api key", async () => {
    resetZernioCaches();
    let profileRequests = 0;
    let resolveProfiles!: (response: Response) => void;
    const profilesResponse = new Promise<Response>((resolve) => {
      resolveProfiles = resolve;
    });
    let notifyProfilesRequested!: () => void;
    const profilesRequested = new Promise<void>((resolve) => {
      notifyProfilesRequested = resolve;
    });
    const fetchStub = stubFetch(async (request) => {
      const url = new URL(request.url);
      if (url.pathname === "/api/v1/profiles") {
        profileRequests += 1;
        notifyProfilesRequested();
        return profilesResponse;
      }
      throw new Error(`unexpected request ${request.method} ${request.url}`);
    });
    try {
      const adapterA = new ZernioPublisherAdapter(undefined, "zk_module_key_dedupe");
      const adapterB = new ZernioPublisherAdapter(undefined, "zk_module_key_dedupe");

      const first = adapterA.resolveProfileId();
      const second = adapterB.resolveProfileId();
      await profilesRequested;
      resolveProfiles(jsonResponse({ profiles: [{ _id: "profile-shared" }] }));

      assert.deepEqual(await Promise.all([first, second]), ["profile-shared", "profile-shared"]);
      assert.equal(profileRequests, 1);
    } finally {
      fetchStub.restore();
      resetZernioCaches();
    }
  });

  it("does not repopulate the module profile cache when reset during an in-flight lookup", async () => {
    resetZernioCaches();
    let profileRequests = 0;
    let releaseFirst!: (response: Response) => void;
    const firstResponse = new Promise<Response>((resolve) => {
      releaseFirst = resolve;
    });
    let notifyFirstStarted!: () => void;
    const firstStarted = new Promise<void>((resolve) => {
      notifyFirstStarted = resolve;
    });
    const fetchStub = stubFetch(async (request) => {
      const url = new URL(request.url);
      if (url.pathname === "/api/v1/profiles") {
        profileRequests += 1;
        if (profileRequests === 1) {
          notifyFirstStarted();
          return firstResponse;
        }
        return jsonResponse({ profiles: [{ _id: "profile-fresh" }] });
      }
      throw new Error(`unexpected request ${request.method} ${request.url}`);
    });
    try {
      const adapter = new ZernioPublisherAdapter(undefined, "zk_module_key_reset");

      const staleLookup = adapter.resolveProfileId();
      await firstStarted;
      resetZernioCaches();
      releaseFirst(jsonResponse({ profiles: [{ _id: "profile-stale" }] }));
      assert.equal(await staleLookup, "profile-stale");

      assert.equal(await adapter.resolveProfileId(), "profile-fresh");
      assert.equal(await adapter.resolveProfileId(), "profile-fresh");
      assert.equal(profileRequests, 2);
    } finally {
      fetchStub.restore();
      resetZernioCaches();
    }
  });

  it("trims ZERNIO_API_KEY from env for module-scoped sdk and profile cache", async () => {
    resetZernioCaches();
    const previousProfileId = process.env.ZERNIO_PROFILE_ID;
    const previousApiKey = process.env.ZERNIO_API_KEY;
    delete process.env.ZERNIO_PROFILE_ID;
    process.env.ZERNIO_API_KEY = "  zk_trimmed_env_key  ";
    let profileRequests = 0;
    const fetchStub = stubFetch((request) => {
      const url = new URL(request.url);
      if (url.pathname === "/api/v1/profiles") {
        assert.equal(request.headers.get("authorization"), "Bearer zk_trimmed_env_key");
        profileRequests += 1;
        return jsonResponse({ profiles: [{ _id: "profile-env" }] });
      }
      throw new Error(`unexpected request ${request.method} ${request.url}`);
    });
    try {
      const adapterA = new ZernioPublisherAdapter();
      const adapterB = new ZernioPublisherAdapter();

      assert.equal(await adapterA.resolveProfileId(), "profile-env");
      assert.equal(await adapterB.resolveProfileId(), "profile-env");
      assert.equal(profileRequests, 1);
    } finally {
      fetchStub.restore();
      if (previousProfileId === undefined) delete process.env.ZERNIO_PROFILE_ID;
      else process.env.ZERNIO_PROFILE_ID = previousProfileId;
      if (previousApiKey === undefined) delete process.env.ZERNIO_API_KEY;
      else process.env.ZERNIO_API_KEY = previousApiKey;
      resetZernioCaches();
    }
  });

  it("ignores ZERNIO_PROFILE_ID with an explicit api key and uses it from env", async () => {
    resetZernioCaches();
    const previousProfileId = process.env.ZERNIO_PROFILE_ID;
    const previousApiKey = process.env.ZERNIO_API_KEY;
    process.env.ZERNIO_PROFILE_ID = "env-profile";
    process.env.ZERNIO_API_KEY = "  zk_env_key  ";
    try {
      let explicitListCalls = 0;
      let explicitConnectProfileId: string | undefined;
      let explicitAccountsProfileId: string | undefined;
      const explicitAdapter = new ZernioPublisherAdapter(
        client({
          profiles: {
            listProfiles: async () => {
              explicitListCalls += 1;
              return { data: { profiles: [{ _id: "explicit-profile" }] } };
            },
            createProfile: async () => ({ data: { profile: { _id: "unused" } } }),
          },
          connect: {
            getConnectUrl: async (options) => {
              explicitConnectProfileId = options.query.profileId;
              return { data: { authUrl: "https://auth.example/explicit" } };
            },
          },
          accounts: {
            listAccounts: async (options) => {
              explicitAccountsProfileId = options?.query?.profileId;
              return { data: { accounts: [] } };
            },
            listTikTokCommercialMusic: async () => ({ data: { tracks: [] } }),
          },
        }),
        "zk_explicit_key"
      );

      assert.equal(await explicitAdapter.getTikTokConnectUrl(), "https://auth.example/explicit");
      await explicitAdapter.listConnectedAccounts();
      assert.equal(explicitListCalls, 1);
      assert.equal(explicitConnectProfileId, "explicit-profile");
      assert.equal(explicitAccountsProfileId, undefined);

      let envListCalls = 0;
      let envConnectProfileId: string | undefined;
      let envAccountsProfileId: string | undefined;
      const envAdapter = new ZernioPublisherAdapter(
        client({
          profiles: {
            listProfiles: async () => {
              envListCalls += 1;
              return { data: { profiles: [{ _id: "should-not-be-used" }] } };
            },
            createProfile: async () => ({ data: { profile: { _id: "unused" } } }),
          },
          connect: {
            getConnectUrl: async (options) => {
              envConnectProfileId = options.query.profileId;
              return { data: { authUrl: "https://auth.example/env" } };
            },
          },
          accounts: {
            listAccounts: async (options) => {
              envAccountsProfileId = options?.query?.profileId;
              return { data: { accounts: [] } };
            },
            listTikTokCommercialMusic: async () => ({ data: { tracks: [] } }),
          },
        })
      );

      assert.equal(await envAdapter.getTikTokConnectUrl(), "https://auth.example/env");
      await envAdapter.listConnectedAccounts();
      assert.equal(envListCalls, 0);
      assert.equal(envConnectProfileId, "env-profile");
      assert.equal(envAccountsProfileId, "env-profile");
    } finally {
      if (previousProfileId === undefined) delete process.env.ZERNIO_PROFILE_ID;
      else process.env.ZERNIO_PROFILE_ID = previousProfileId;
      if (previousApiKey === undefined) delete process.env.ZERNIO_API_KEY;
      else process.env.ZERNIO_API_KEY = previousApiKey;
      resetZernioCaches();
    }
  });

  it("rejects video posts", async () => {
    const adapter = new ZernioPublisherAdapter(client({}));
    await assert.rejects(
      () =>
        adapter.publishPost({
          internalPostId: "run",
          externalAccountId: "acc",
          caption: "video",
          media: { type: "video", videoUrl: "https://cdn.example/v.mp4" },
          publishMode: "immediate",
        }),
      (err: unknown) => err instanceof AppError && err.code === "validation_error"
    );
  });
});
