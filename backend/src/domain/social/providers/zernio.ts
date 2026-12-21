import { Zernio } from "@zernio/node";
import { AppError } from "../../../shared/errors.js";
import { logError, logInfo, logWarn } from "../../../shared/logger.js";
import {
  SocialPublisherProvider,
  SocialAccount,
  PublishPostRequest,
  PublishPostResponse,
  PostMetrics,
  PublishStatus,
} from "../types.js";

type ZernioError = { error?: string; message?: string; code?: string };

export interface ZernioSdk {
  accounts: {
    listAccounts(options?: {
      query?: { profileId?: string; platform?: string };
    }): Promise<{ data?: { accounts?: ZernioListedAccount[] }; error?: ZernioError }>;
    listTikTokCommercialMusic(options: {
      path: { accountId: string };
    }): Promise<{ data?: { tracks?: ZernioTrack[] }; error?: ZernioError }>;
  };
  posts: {
    createPost(options: { body: Record<string, unknown> }): Promise<{
      data?: {
        post?: {
          _id?: string;
          status?: string;
          platforms?: Array<Record<string, unknown>>;
        };
      };
      error?: ZernioError;
    }>;
    getPost(options: { path: { postId: string } }): Promise<{
      data?: {
        post?: {
          _id?: string;
          status?: string;
          platforms?: Array<Record<string, unknown>>;
        };
      };
      error?: ZernioError;
    }>;
  };
  analytics: {
    getAnalytics(options?: { query?: { postId?: string } }): Promise<{
      data?: ZernioAnalyticsResponse;
      error?: ZernioError;
    }>;
  };
  connect: {
    getConnectUrl(options: {
      path: { platform: "tiktok" };
      query: { profileId: string };
    }): Promise<{ data?: { authUrl?: string }; error?: ZernioError }>;
  };
  profiles: {
    listProfiles(): Promise<{ data?: { profiles?: Array<{ _id?: string }> }; error?: ZernioError }>;
    createProfile(options: { body: { name: string } }): Promise<{
      data?: { profile?: { _id?: string }; _id?: string };
      error?: ZernioError;
    }>;
  };
}

interface ZernioListedAccount {
  _id?: string;
  id?: string;
  platform?: string;
  username?: string;
  displayName?: string;
  isActive?: boolean;
  enabled?: boolean;
}

interface ZernioTrack {
  id?: string;
  clip?: { id?: string };
}

interface ZernioPostAnalytics {
  views?: number;
  likes?: number;
  comments?: number;
  shares?: number;
  saves?: number;
  lastUpdated?: string | null;
}

interface ZernioAnalyticsResponse {
  postId?: string;
  status?: string;
  syncStatus?: "synced" | "pending" | "partial" | "unavailable";
  platformPostUrl?: string | null;
  analytics?: ZernioPostAnalytics | null;
  platformAnalytics?: Array<{
    platform?: string;
    analytics?: ZernioPostAnalytics | null;
    syncStatus?: string;
    platformPostUrl?: string | null;
  }>;
}

function fail(result: { error?: ZernioError }, fallback: string): void {
  if (!result.error) return;
  const message = result.error.error || result.error.message || fallback;
  throw new AppError(message, 502, "zernio_http_error");
}

const sdkCache = new Map<string, ZernioSdk>();
const profileIdCache = new Map<string, string>();
const profileIdInFlight = new Map<string, Promise<string>>();

export function getZernioSdk(apiKey: string): ZernioSdk {
  const cached = sdkCache.get(apiKey);
  if (cached) return cached;
  const sdk = new Zernio({ apiKey }) as unknown as ZernioSdk;
  sdkCache.set(apiKey, sdk);
  return sdk;
}

export function resetZernioCaches(): void {
  sdkCache.clear();
  profileIdCache.clear();
  profileIdInFlight.clear();
}

export function musicSoundId(tracks: ZernioTrack[] | undefined): string | null {
  const first = tracks?.[0];
  if (!first) return null;
  return first.clip?.id || first.id || null;
}

function hashSeed(seed: string): number {
  let hash = 2166136261;
  for (let index = 0; index < seed.length; index++) {
    hash ^= seed.charCodeAt(index);
    hash = Math.imul(hash, 16777619) >>> 0;
  }
  return hash;
}

export function pickMusicSoundId(
  tracks: ZernioTrack[] | undefined,
  seed?: string
): string | null {
  if (!tracks?.length) return null;
  const index = seed ? hashSeed(seed) % tracks.length : 0;
  return musicSoundId([tracks[index]]);
}

function mapStatus(status: string | undefined): PublishStatus {
  if (status === "published" || status === "partial") return "published";
  if (status === "failed" || status === "cancelled") return "failed";
  return "processing";
}

function extractPlatformError(data: unknown): string | undefined {
  const post = (data as { post?: Record<string, unknown> } | undefined)?.post;
  const platforms = Array.isArray(post?.platforms)
    ? (post?.platforms as Array<Record<string, unknown>>)
    : [];
  for (const platform of platforms) {
    const platformError = platform.platformError as
      | { code?: number | string; message?: string; requestId?: string }
      | undefined;
    const errorMessage =
      typeof platform.errorMessage === "string" ? platform.errorMessage : undefined;
    const detail = errorMessage || platformError?.message;
    if (!detail) continue;
    const code = platformError?.code;
    const requestId = platformError?.requestId;
    const suffix =
      requestId && !detail.includes(requestId) ? ` (request_id ${requestId})` : "";
    if (code !== undefined && !detail.includes(String(code))) {
      return `TikTok (${code}): ${detail}${suffix}`;
    }
    return `${detail}${suffix}`;
  }
  return undefined;
}

export class ZernioPublisherAdapter implements SocialPublisherProvider {
  readonly providerName = "zernio" as const;
  private instanceProfileId?: string;
  private instanceProfileInFlight?: Promise<string>;

  constructor(
    private readonly client?: ZernioSdk,
    readonly apiKey?: string
  ) {}

  private resolvedApiKey(): string {
    const apiKey = this.apiKey?.trim() || process.env.ZERNIO_API_KEY?.trim();
    if (!apiKey) {
      throw new AppError("ZERNIO_API_KEY is not configured", 400, "zernio_config");
    }
    return apiKey;
  }

  private sdk(): ZernioSdk {
    if (this.client) return this.client;
    return getZernioSdk(this.resolvedApiKey());
  }

  private profileCacheKey(): string {
    return this.apiKey?.trim() || process.env.ZERNIO_API_KEY?.trim() || "";
  }

  private async fetchProfileId(client: ZernioSdk): Promise<string> {
    const listed = await client.profiles.listProfiles();
    fail(listed, "Zernio profiles failed");
    const existing = listed.data?.profiles?.find((profile) => profile._id)?._id;
    if (existing) return existing;
    const created = await client.profiles.createProfile({
      body: { name: process.env.ZERNIO_PROFILE_NAME?.trim() || "Sander" },
    });
    fail(created, "Zernio create profile failed");
    const id = created.data?.profile?._id || created.data?._id;
    if (!id) throw new AppError("Zernio did not return a profile id", 502, "zernio_empty_response");
    return id;
  }

  async resolveProfileId(): Promise<string> {
    const fromEnv = process.env.ZERNIO_PROFILE_ID?.trim();
    if (!this.apiKey?.trim() && fromEnv) {
      return fromEnv;
    }

    // An injected client is scoped to this adapter instance so tests and
    // callers never share module-level cache entries across clients.
    if (this.client) {
      if (this.instanceProfileId) return this.instanceProfileId;
      if (this.instanceProfileInFlight) return this.instanceProfileInFlight;
      const pending = this.fetchProfileId(this.client);
      this.instanceProfileInFlight = pending;
      try {
        const id = await pending;
        if (this.instanceProfileInFlight === pending) this.instanceProfileId = id;
        return id;
      } finally {
        if (this.instanceProfileInFlight === pending) this.instanceProfileInFlight = undefined;
      }
    }

    const key = this.profileCacheKey();
    const cached = profileIdCache.get(key);
    if (cached) return cached;
    const inFlight = profileIdInFlight.get(key);
    if (inFlight) return inFlight;

    const pending = this.fetchProfileId(this.sdk());
    profileIdInFlight.set(key, pending);
    try {
      const id = await pending;
      // A reset while this promise was pending clears the in-flight entry;
      // do not repopulate the cache in that case.
      if (profileIdInFlight.get(key) === pending) profileIdCache.set(key, id);
      return id;
    } finally {
      if (profileIdInFlight.get(key) === pending) profileIdInFlight.delete(key);
    }
  }

  async getTikTokConnectUrl(): Promise<string> {
    const profileId = await this.resolveProfileId();
    const result = await this.sdk().connect.getConnectUrl({
      path: { platform: "tiktok" },
      query: { profileId },
    });
    fail(result, "Zernio connect failed");
    if (!result.data?.authUrl) {
      throw new AppError("Zernio did not return an auth URL", 502, "zernio_empty_response");
    }
    return result.data.authUrl;
  }

  async listConnectedAccounts(): Promise<SocialAccount[]> {
    const profileId = !this.apiKey?.trim() ? process.env.ZERNIO_PROFILE_ID?.trim() : undefined;
    const result = await this.sdk().accounts.listAccounts({
      query: {
        platform: "tiktok",
        ...(profileId ? { profileId } : {}),
      },
    });
    fail(result, "Zernio list accounts failed");
    const accounts = result.data?.accounts || [];
    return accounts
      .filter((account) => account.platform === "tiktok" && account.isActive !== false && account.enabled !== false)
      .map((account) => {
        const externalAccountId = account._id || account.id || "";
        const username = (account.username || account.displayName || externalAccountId).replace(/^@/, "");
        return {
          internalAccountId: username,
          provider: "zernio" as const,
          externalAccountId,
          username,
          service: "tiktok" as const,
          isActive: true,
        };
      })
      .filter((account) => account.externalAccountId);
  }

  private async listMusicSoundIds(
    accountId: string,
    seed?: string
  ): Promise<string[]> {
    const result = await this.sdk().accounts.listTikTokCommercialMusic({
      path: { accountId },
    });
    fail(result, "Zernio commercial music failed");
    const tracks = result.data?.tracks || [];
    const ids: string[] = [];
    const add = (track: ZernioTrack | undefined) => {
      const id = musicSoundId(track ? [track] : undefined);
      if (id && !ids.includes(id)) ids.push(id);
    };

    if (!seed) {
      for (const track of tracks) add(track);
    } else if (tracks.length > 0) {
      // Preserve the deterministic primary pick, then fall back to other
      // tracks in order if TikTok rejects the chosen sound.
      const start = hashSeed(seed) % tracks.length;
      for (let index = 0; index < tracks.length; index++) {
        add(tracks[(start + index) % tracks.length]);
      }
    }

    if (ids.length === 0) {
      logWarn("zernio", "no commercial music track available", { accountId });
      throw new AppError(
        "Nenhuma faixa comercial disponível; o post não foi enviado",
        400,
        "zernio_music_required"
      );
    }
    return ids;
  }

  async publishPost(request: PublishPostRequest): Promise<PublishPostResponse> {
    if (request.media.type !== "carousel") {
      throw new AppError("Só publicamos carrossel de imagens", 400, "validation_error");
    }
    const soundIds = await this.listMusicSoundIds(
      request.externalAccountId,
      request.internalPostId
    );
    const mediaItems = request.media.imageUrls.map((url) => ({ type: "image", url }));

    const buildBody = (soundId: string): Record<string, unknown> => {
      const tiktokSettings: Record<string, unknown> = {
        privacy_level: "PUBLIC_TO_EVERYONE",
        allow_comment: true,
        allow_duet: true,
        allow_stitch: true,
        content_preview_confirmed: true,
        express_consent_given: true,
        media_type: "photo",
        photo_cover_index: 0,
        musicSoundInfo: { musicSoundId: soundId },
      };

      const body: Record<string, unknown> = {
        content: request.caption || "",
        mediaItems,
        platforms: [{ platform: "tiktok", accountId: request.externalAccountId }],
        tiktokSettings,
      };
      if (request.publishMode === "scheduled") {
        body.scheduledFor = request.scheduledAt;
      } else {
        body.publishNow = true;
      }
      return body;
    };

    const MAX_ATTEMPTS = 3;
    const attempts = soundIds.slice(0, MAX_ATTEMPTS);
    let lastResponse: PublishPostResponse | undefined;

    for (let attemptIndex = 0; attemptIndex < attempts.length; attemptIndex++) {
      const soundId = attempts[attemptIndex];

      logInfo("zernio", "creating post", {
        internalPostId: request.internalPostId,
        externalAccountId: request.externalAccountId,
        mediaCount: mediaItems.length,
        captionLength: (request.caption || "").length,
        soundId,
        attempt: attemptIndex + 1,
      });

      let result: Awaited<ReturnType<ZernioSdk["posts"]["createPost"]>>;
      try {
        result = await this.sdk().posts.createPost({
          body: buildBody(soundId),
        });
      } catch (err) {
        logError("zernio", "createPost request threw", {
          internalPostId: request.internalPostId,
          externalAccountId: request.externalAccountId,
          soundId,
          err,
        });
        throw err;
      }
      if (result.error) {
        logError("zernio", "createPost returned error", {
          internalPostId: request.internalPostId,
          externalAccountId: request.externalAccountId,
          soundId,
          err: result.error,
        });
      }
      fail(result, "Zernio create post failed");
      const post = result.data?.post;
      const externalPostId = post?._id;
      if (!externalPostId) {
        logError("zernio", "createPost returned no post id", {
          internalPostId: request.internalPostId,
          externalAccountId: request.externalAccountId,
          soundId,
        });
        throw new AppError("Zernio did not return a post id", 502, "zernio_empty_response");
      }
      const status = mapStatus(post?.status);
      const platformError = extractPlatformError(result.data);
      const errorMessage =
        status === "failed" ? platformError || "Zernio post failed" : undefined;
      lastResponse = {
        externalPostId,
        status,
        rawResponse: (result.data || {}) as Record<string, unknown>,
        publishedAt: status === "published" ? new Date().toISOString() : undefined,
        errorMessage,
      };

      if (status !== "failed") {
        logInfo("zernio", "createPost accepted", {
          internalPostId: request.internalPostId,
          externalAccountId: request.externalAccountId,
          externalPostId,
          status,
          rawStatus: post?.status,
          soundId,
          attempt: attemptIndex + 1,
        });
        return lastResponse;
      }

      // TikTok rejects some commercial-music clip ids with the generic 51065
      // "Something is wrong. Please try again later." error. Retry with another
      // track from the commercial music list before giving up.
      const retryableMusicError =
        /\(code 51065\)|51065|Something is wrong\. Please try again later\./i.test(
          errorMessage || ""
        );
      const hasNextAttempt = attemptIndex < attempts.length - 1;
      if (retryableMusicError && hasNextAttempt) {
        logWarn("zernio", "publish failed with generic TikTok error, retrying with another sound", {
          internalPostId: request.internalPostId,
          externalAccountId: request.externalAccountId,
          externalPostId,
          soundId,
          nextSoundId: attempts[attemptIndex + 1],
          errorMessage,
        });
        continue;
      }

      logError("zernio", "post failed at creation", {
        internalPostId: request.internalPostId,
        externalAccountId: request.externalAccountId,
        externalPostId,
        errorMessage,
        rawStatus: post?.status,
        soundId,
        attempt: attemptIndex + 1,
      });
      return lastResponse;
    }

    // Unreachable (listMusicSoundIds guarantees at least one attempt), but
    // keeps TypeScript happy.
    return (
      lastResponse || {
        externalPostId: "",
        status: "failed",
        rawResponse: {},
        errorMessage: "Zernio post failed",
      }
    );
  }

  async getPostStatus(externalPostId: string): Promise<PublishPostResponse> {
    const result = await this.sdk().posts.getPost({ path: { postId: externalPostId } });
    fail(result, "Zernio get post failed");
    const post = result.data?.post;
    const status = mapStatus(post?.status);
    const platformError = extractPlatformError(result.data);
    return {
      externalPostId: post?._id || externalPostId,
      status,
      rawResponse: (result.data || {}) as Record<string, unknown>,
      publishedAt: status === "published" ? new Date().toISOString() : undefined,
      errorMessage: status === "failed" ? platformError || "Zernio post failed" : undefined,
    };
  }

  async getPostMetrics(externalPostId: string): Promise<PostMetrics | null> {
    const result = await this.sdk().analytics.getAnalytics({
      query: { postId: externalPostId },
    });
    fail(result, "Zernio analytics failed");

    const data = result.data;
    if (!data) return null;
    if (data.syncStatus === "pending" || data.syncStatus === "unavailable") {
      return null;
    }

    const analytics =
      data.analytics ||
      data.platformAnalytics?.find((item) => item.platform === "tiktok")?.analytics ||
      null;
    if (!analytics) return null;

    const platform = data.platformAnalytics?.find((item) => item.platform === "tiktok");
    const postUrl = data.platformPostUrl || platform?.platformPostUrl || null;

    const metrics = {
      views: Number(analytics.views || 0),
      likes: Number(analytics.likes || 0),
      comments: Number(analytics.comments || 0),
      shares: Number(analytics.shares || 0),
      saves: Number(analytics.saves || 0),
    };

    // A zeroed payload without a sync timestamp means Zernio has not collected
    // this post yet; return null so the daily job never overwrites good data.
    if (
      !analytics.lastUpdated &&
      metrics.views === 0 &&
      metrics.likes === 0 &&
      metrics.comments === 0 &&
      metrics.shares === 0 &&
      metrics.saves === 0
    ) {
      return null;
    }

    return {
      externalPostId,
      ...metrics,
      collectedAt: analytics.lastUpdated || new Date().toISOString(),
      postUrl,
    };
  }
}
