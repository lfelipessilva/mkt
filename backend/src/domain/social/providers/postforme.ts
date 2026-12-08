import { AppError } from "../../../shared/errors.js";
import type {
  PostMetrics,
  PostMetricsContext,
  PublishPostRequest,
  PublishPostResponse,
  PublishStatus,
  PublishTarget,
  SocialAccount,
  SocialPlatform,
  SocialPublisherProvider,
} from "../types.js";
import { normalizeSocialPlatform } from "../routing.js";

const DEFAULT_BASE_URL = "https://api.postforme.dev";

/** Per-platform carousel limits enforced by TikTok and Instagram. */
export const POSTFORME_PLATFORM_MEDIA_LIMITS: Record<SocialPlatform, number> = {
  tiktok: 35,
  instagram: 10,
};

const PLATFORM_LABELS: Record<SocialPlatform, string> = {
  tiktok: "TikTok",
  instagram: "Instagram",
};

// ---------------------------------------------------------------------------
// Post for Me API DTOs (subset of https://api.postforme.dev/docs/openapi.yaml)
// ---------------------------------------------------------------------------

export interface PostForMeSocialAccountDto {
  id: string;
  platform: string;
  username?: string | null;
  user_id?: string;
  profile_photo_url?: string | null;
  status?: "connected" | "disconnected";
  external_id?: string | null;
  metadata?: {
    verified_type?: string;
    display_name?: string;
    [key: string]: unknown;
  } | null;
}

export interface PostForMePostDto {
  id: string;
  external_id?: string | null;
  caption?: string;
  status: "draft" | "scheduled" | "processing" | "processed";
  scheduled_at?: string | null;
  platform_configurations?: Record<string, unknown> | null;
  account_configurations?: unknown[] | null;
  media?: Array<{ url: string }> | null;
  social_accounts?: PostForMeSocialAccountDto[];
  created_at?: string;
  updated_at?: string;
}

export interface PostForMePostResultDto {
  id: string;
  social_account_id: string;
  post_id: string;
  success: boolean;
  error?: unknown;
  details?: unknown;
  platform_data?: {
    id?: string;
    url?: string;
  } | null;
  media?: unknown;
}

export interface PostForMePlatformPostDto {
  platform: string;
  platform_post_id: string;
  social_post_id?: string | null;
  social_account_id: string;
  platform_url: string;
  caption?: string;
  metrics?: Record<string, unknown> | null;
}

export interface PostForMePage<T> {
  data: T[];
  meta?: {
    total?: number;
    offset?: number;
    limit?: number;
    next?: string | null;
    cursor?: string;
    has_more?: boolean;
  };
}

export interface PostForMeMediaDto {
  url: string;
  index?: number;
}

export interface PostForMeCreatePostInput {
  caption: string;
  social_accounts: string[];
  media?: PostForMeMediaDto[];
  scheduled_at?: string;
  external_id?: string;
  platform_configurations?: Record<string, unknown>;
  account_configurations?: Array<{
    social_account_id: string;
    configuration: Record<string, unknown>;
  }>;
  isDraft?: boolean;
}

export interface PostForMeCreateAuthUrlInput {
  platform: SocialPlatform;
  external_id?: string;
  redirect_url_override?: string;
  permissions?: Array<"posts" | "feeds">;
  force_reauth?: boolean;
}

export interface PostForMeClient {
  listSocialAccounts(query?: {
    offset?: number;
    limit?: number;
    platform?: string[];
    status?: string[];
  }): Promise<PostForMePage<PostForMeSocialAccountDto>>;
  getSocialAccount(id: string): Promise<PostForMeSocialAccountDto>;
  createAuthUrl(input: PostForMeCreateAuthUrlInput): Promise<{
    url: string;
    platform: string;
  }>;
  createPost(input: PostForMeCreatePostInput): Promise<PostForMePostDto>;
  getPost(id: string): Promise<PostForMePostDto>;
  listPostResults(query?: {
    post_id?: string[];
    platform?: string[];
    social_account_id?: string[];
    offset?: number;
    limit?: number;
  }): Promise<PostForMePage<PostForMePostResultDto>>;
  getAccountFeed(
    socialAccountId: string,
    query?: {
      limit?: number;
      cursor?: string;
      external_post_id?: string[];
      social_post_id?: string[];
      platform_post_id?: string[];
      expand?: Array<"metrics">;
    }
  ): Promise<PostForMePage<PostForMePlatformPostDto>>;
  createUploadUrl(): Promise<{ upload_url: string; media_url: string }>;
  uploadMedia(
    uploadUrl: string,
    bytes: Uint8Array,
    contentType: string
  ): Promise<void>;
}

// ---------------------------------------------------------------------------
// HTTP client
// ---------------------------------------------------------------------------

export interface PostForMeHttpClientOptions {
  apiKey?: string;
  baseUrl?: string;
  fetchFn?: typeof fetch;
}

function resolveApiKey(apiKey?: string): string {
  const key = apiKey?.trim() || process.env.POSTFORME_API_KEY?.trim();
  if (!key) {
    throw new AppError(
      "POSTFORME_API_KEY is not configured",
      400,
      "postforme_config"
    );
  }
  return key;
}

function errorMessageFromBody(body: unknown, fallback: string): string {
  if (!body || typeof body !== "object") {
    return typeof body === "string" && body.trim() ? body : fallback;
  }
  const record = body as Record<string, unknown>;
  const message = record.message;
  if (typeof message === "string" && message.trim()) return message;
  const error = record.error;
  if (typeof error === "string" && error.trim()) return error;
  if (Array.isArray(error)) {
    const joined = error.filter((item) => typeof item === "string").join("; ");
    if (joined) return joined;
  }
  if (error && typeof error === "object") {
    const nested = (error as Record<string, unknown>).message;
    if (typeof nested === "string" && nested.trim()) return nested;
  }
  return fallback;
}

export function createPostForMeHttpClient(
  options: PostForMeHttpClientOptions = {}
): PostForMeClient {
  const apiKey = resolveApiKey(options.apiKey);
  const baseUrl = (
    options.baseUrl ||
    process.env.POSTFORME_API_URL ||
    DEFAULT_BASE_URL
  ).replace(/\/+$/, "");
  const fetchFn = options.fetchFn || fetch;

  async function request<T>(
    method: string,
    path: string,
    body?: unknown
  ): Promise<T> {
    const response = await fetchFn(`${baseUrl}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${apiKey}`,
        ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });

    const text = await response.text();
    let parsed: unknown = null;
    if (text) {
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = text;
      }
    }

    if (!response.ok) {
      const detail = errorMessageFromBody(
        parsed,
        `${response.status} ${response.statusText}`.trim()
      );
      throw new AppError(
        `Post for Me API error (${response.status}): ${detail}`,
        502,
        "postforme_http_error"
      );
    }

    return parsed as T;
  }

  return {
    listSocialAccounts(query = {}) {
      const params = new URLSearchParams();
      if (query.offset !== undefined) params.set("offset", String(query.offset));
      if (query.limit !== undefined) params.set("limit", String(query.limit));
      for (const platform of query.platform || []) params.append("platform", platform);
      for (const status of query.status || []) params.append("status", status);
      const suffix = params.toString() ? `?${params.toString()}` : "";
      return request("GET", `/v1/social-accounts${suffix}`);
    },
    getSocialAccount(id) {
      return request("GET", `/v1/social-accounts/${encodeURIComponent(id)}`);
    },
    createAuthUrl(input) {
      return request("POST", "/v1/social-accounts/auth-url", input);
    },
    createPost(input) {
      return request("POST", "/v1/social-posts", input);
    },
    getPost(id) {
      return request("GET", `/v1/social-posts/${encodeURIComponent(id)}`);
    },
    listPostResults(query = {}) {
      const params = new URLSearchParams();
      if (query.offset !== undefined) params.set("offset", String(query.offset));
      if (query.limit !== undefined) params.set("limit", String(query.limit));
      for (const id of query.post_id || []) params.append("post_id", id);
      for (const platform of query.platform || []) params.append("platform", platform);
      for (const id of query.social_account_id || []) params.append("social_account_id", id);
      const suffix = params.toString() ? `?${params.toString()}` : "";
      return request("GET", `/v1/social-post-results${suffix}`);
    },
    getAccountFeed(socialAccountId, query = {}) {
      const params = new URLSearchParams();
      if (query.limit !== undefined) params.set("limit", String(query.limit));
      if (query.cursor) params.set("cursor", query.cursor);
      for (const id of query.social_post_id || []) params.append("social_post_id", id);
      for (const id of query.external_post_id || []) params.append("external_post_id", id);
      for (const id of query.platform_post_id || []) params.append("platform_post_id", id);
      for (const expand of query.expand || []) params.append("expand", expand);
      const suffix = params.toString() ? `?${params.toString()}` : "";
      return request(
        "GET",
        `/v1/social-account-feeds/${encodeURIComponent(socialAccountId)}${suffix}`
      );
    },
    createUploadUrl() {
      return request("POST", "/v1/media/create-upload-url");
    },
    async uploadMedia(uploadUrl, bytes, contentType) {
      // Copy into a plain ArrayBuffer: fetch's BodyInit does not accept a
      // Uint8Array backed by a SharedArrayBuffer.
      const body = new Uint8Array(bytes).buffer;
      const response = await fetchFn(uploadUrl, {
        method: "PUT",
        headers: { "Content-Type": contentType },
        body,
      });
      if (!response.ok) {
        throw new AppError(
          `Post for Me media upload failed (${response.status})`,
          502,
          "postforme_upload_error"
        );
      }
    },
  };
}

// ---------------------------------------------------------------------------
// Payload & metrics mapping (exported for unit tests)
// ---------------------------------------------------------------------------

export interface BuildPostPayloadInput {
  internalPostId: string;
  caption: string;
  mediaUrls: string[];
  targets: PublishTarget[];
  publishMode: "immediate" | "scheduled";
  scheduledAt?: string;
}

export function assertMediaWithinPlatformLimits(
  platform: SocialPlatform,
  mediaCount: number
): void {
  const max = POSTFORME_PLATFORM_MEDIA_LIMITS[platform];
  if (mediaCount > max) {
    throw new AppError(
      `${PLATFORM_LABELS[platform]} aceita no máximo ${max} imagens por carrossel; este carrossel tem ${mediaCount}`,
      400,
      "platform_media_limit"
    );
  }
}

function tiktokConfiguration(): Record<string, unknown> {
  return {
    privacy_status: "public",
    allow_comment: true,
    allow_duet: true,
    allow_stitch: true,
    auto_add_music: true,
  };
}

export function buildPostForMePayload(
  input: BuildPostPayloadInput
): PostForMeCreatePostInput {
  if (input.mediaUrls.length === 0) {
    throw new AppError(
      "Carrossel sem imagens para publicar",
      400,
      "no_media"
    );
  }

  const targets: PublishTarget[] = [];
  const seen = new Set<string>();
  for (const target of input.targets) {
    const externalAccountId = target.externalAccountId?.trim();
    if (!externalAccountId || seen.has(externalAccountId)) continue;
    seen.add(externalAccountId);
    targets.push({ ...target, externalAccountId });
  }

  if (targets.length === 0) {
    throw new AppError(
      "Nenhuma conta social informada para publicação",
      400,
      "no_social_account"
    );
  }

  const platforms = new Set<SocialPlatform>();
  for (const target of targets) {
    if (target.platform) {
      assertMediaWithinPlatformLimits(target.platform, input.mediaUrls.length);
      platforms.add(target.platform);
    }
  }

  if (input.publishMode === "scheduled" && !input.scheduledAt) {
    throw new AppError(
      "scheduledAt é obrigatório para publicação agendada",
      400,
      "validation_error"
    );
  }

  const payload: PostForMeCreatePostInput = {
    caption: input.caption || "",
    social_accounts: targets.map((target) => target.externalAccountId),
    media: input.mediaUrls.map((url) => ({ url })),
    external_id: input.internalPostId,
  };

  if (input.publishMode === "scheduled" && input.scheduledAt) {
    payload.scheduled_at = input.scheduledAt;
  }

  if (platforms.has("tiktok")) {
    payload.platform_configurations = { tiktok: tiktokConfiguration() };
  }

  const accountConfigurations = targets
    .filter(
      (target) =>
        typeof target.caption === "string" && target.caption.trim().length > 0
    )
    .map((target) => ({
      social_account_id: target.externalAccountId,
      configuration: { caption: target.caption as string },
    }));
  if (accountConfigurations.length > 0) {
    payload.account_configurations = accountConfigurations;
  }

  return payload;
}

function toNumber(value: unknown): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function optionalNumber(value: unknown): number | undefined {
  if (value === undefined || value === null) return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

/**
 * Maps a Post for Me account-feed item to the internal metrics shape.
 * TikTok exposes view/like/comment/share counters; Instagram exposes
 * likes/comments/views/shares plus saved, reach and profile visits.
 */
export function mapPostForMeMetrics(
  item: PostForMePlatformPostDto,
  platform?: SocialPlatform,
  externalPostId?: string
): PostMetrics | null {
  const metrics = item.metrics;
  if (!metrics || typeof metrics !== "object") return null;

  // The platform-specific DTOs use different key names for the same counters
  // (TikTok: view_count/like_count/...; Instagram: views/likes/...), so accept
  // both and keep the extra Instagram counters when the API sends them.
  return {
    externalPostId: externalPostId || item.social_post_id || item.platform_post_id,
    views: toNumber(metrics.view_count ?? metrics.views),
    likes: toNumber(metrics.like_count ?? metrics.likes),
    comments: toNumber(metrics.comment_count ?? metrics.comments),
    shares: toNumber(metrics.share_count ?? metrics.shares),
    saves: toNumber(metrics.saved ?? metrics.saves),
    reach: optionalNumber(metrics.reach),
    profileVisits: optionalNumber(metrics.profile_visits),
    collectedAt: new Date().toISOString(),
    postUrl: item.platform_url || null,
  };
}

function mapPostStatus(status: PostForMePostDto["status"]): PublishStatus {
  if (status === "processed") return "published";
  if (status === "processing") return "processing";
  return "queued";
}

function errorText(error: unknown): string {
  if (!error) return "";
  if (typeof error === "string") return error;
  if (typeof error === "object") {
    const record = error as Record<string, unknown>;
    const message = record.message ?? record.error ?? record.detail;
    if (typeof message === "string") return message;
    try {
      return JSON.stringify(error);
    } catch {
      return "";
    }
  }
  return String(error);
}

function mapPublishError(error: unknown): never {
  const message = error instanceof Error ? error.message : String(error);
  if (/business|creator|professional|personal/i.test(message)) {
    throw new AppError(
      `A conta do Instagram precisa ser Business ou Criadora para publicar pelo Post for Me. Reconecte a conta como profissional. Detalhe: ${message}`,
      400,
      "instagram_not_business"
    );
  }
  throw error;
}

// ---------------------------------------------------------------------------
// Adapter
// ---------------------------------------------------------------------------

export class PostForMePublisherAdapter implements SocialPublisherProvider {
  readonly providerName = "postforme" as const;

  constructor(
    private readonly client?: PostForMeClient,
    readonly apiKey?: string,
    private readonly fetchFn?: typeof fetch
  ) {}

  private api(): PostForMeClient {
    if (this.client) return this.client;
    return createPostForMeHttpClient({ apiKey: this.apiKey });
  }

  async listConnectedAccounts(): Promise<SocialAccount[]> {
    const api = this.api();
    const all: PostForMeSocialAccountDto[] = [];
    const limit = 100;

    for (let offset = 0; ; offset += limit) {
      const page = await api.listSocialAccounts({ offset, limit });
      const items = page.data || [];
      all.push(...items);
      if (!page.meta?.next || items.length === 0) break;
    }

    return all
      .filter((account) => account.status !== "disconnected")
      .map((account): SocialAccount | null => {
        const platform = normalizeSocialPlatform(account.platform);
        if (!platform) return null;
        return {
          internalAccountId: account.external_id || account.id,
          provider: "postforme" as const,
          externalAccountId: account.id,
          externalId: account.external_id ?? null,
          username: (account.username || account.user_id || account.id).replace(/^@/, ""),
          service: platform,
          isActive: account.status !== "disconnected",
          metadata: {
            ...(account.metadata || {}),
            platform,
          },
        };
      })
      .filter((account): account is SocialAccount => account !== null);
  }

  async getAuthUrl(input: {
    platform: SocialPlatform;
    externalId?: string;
    redirectUrl?: string;
    forceReauth?: boolean;
  }): Promise<string> {
    const result = await this.api().createAuthUrl({
      platform: input.platform,
      permissions: ["posts", "feeds"],
      ...(input.externalId ? { external_id: input.externalId } : {}),
      ...(input.redirectUrl
        ? { redirect_url_override: input.redirectUrl }
        : {}),
      ...(input.forceReauth ? { force_reauth: true } : {}),
    });
    if (!result?.url) {
      throw new AppError(
        "Post for Me did not return an auth URL",
        502,
        "postforme_empty_response"
      );
    }
    return result.url;
  }

  private async resolveTargets(request: PublishPostRequest): Promise<PublishTarget[]> {
    const requested: PublishTarget[] =
      request.targets && request.targets.length > 0
        ? request.targets
        : [{ externalAccountId: request.externalAccountId }];

    const resolved: PublishTarget[] = [];
    const seen = new Set<string>();
    for (const target of requested) {
      const externalAccountId = target.externalAccountId?.trim();
      if (!externalAccountId || seen.has(externalAccountId)) continue;
      seen.add(externalAccountId);

      let platform = target.platform;
      if (!platform) {
        const account = await this.api().getSocialAccount(externalAccountId);
        platform = normalizeSocialPlatform(account.platform);
      }
      if (!platform) {
        throw new AppError(
          `A conta ${externalAccountId} não é TikTok nem Instagram; não há suporte para publicar este carrossel`,
          400,
          "unsupported_platform"
        );
      }
      resolved.push({ ...target, externalAccountId, platform });
    }

    if (resolved.length === 0) {
      throw new AppError(
        "Nenhuma conta social informada para publicação",
        400,
        "no_social_account"
      );
    }
    return resolved;
  }

  private async uploadMedia(imageUrls: string[]): Promise<string[]> {
    const api = this.api();
    const fetcher = this.fetchFn || fetch;
    const mediaUrls: string[] = [];

    for (const imageUrl of imageUrls) {
      const response = await fetcher(imageUrl);
      if (!response.ok) {
        throw new AppError(
          `Falha ao baixar slide do Silo (${response.status})`,
          502,
          "media_download_failed"
        );
      }
      const bytes = new Uint8Array(await response.arrayBuffer());
      const contentType =
        response.headers.get("content-type")?.split(";")[0]?.trim() || "image/jpeg";
      const upload = await api.createUploadUrl();
      await api.uploadMedia(upload.upload_url, bytes, contentType);
      mediaUrls.push(upload.media_url);
    }

    return mediaUrls;
  }

  private async resolveOutcome(post: PostForMePostDto): Promise<{
    status: PublishStatus;
    postUrl?: string;
    errorMessage?: string;
    rawResponse: Record<string, unknown>;
  }> {
    if (post.status !== "processed") {
      return {
        status: mapPostStatus(post.status),
        rawResponse: post as unknown as Record<string, unknown>,
      };
    }

    const results = await this.api().listPostResults({
      post_id: [post.id],
      limit: 50,
    });
    const list = results.data || [];
    const successful = list.filter((result) => result.success);
    const failed = list.filter((result) => !result.success);
    const postUrl = successful.find((result) => result.platform_data?.url)
      ?.platform_data?.url;
    const rawResponse = {
      ...(post as unknown as Record<string, unknown>),
      results: list,
    };

    if (successful.length > 0) {
      return {
        status: "published",
        postUrl,
        rawResponse,
      };
    }
    if (failed.length > 0 && failed.length === list.length) {
      return {
        status: "failed",
        errorMessage:
          errorText(failed[0].error) || "Post for Me post failed",
        rawResponse,
      };
    }
    return { status: "processing", rawResponse };
  }

  async publishPost(request: PublishPostRequest): Promise<PublishPostResponse> {
    if (request.media.type !== "carousel") {
      throw new AppError(
        "Só publicamos carrossel de imagens",
        400,
        "validation_error"
      );
    }

    const targets = await this.resolveTargets(request);
    const mediaUrls = await this.uploadMedia(request.media.imageUrls);
    const payload = buildPostForMePayload({
      internalPostId: request.internalPostId,
      caption: request.caption,
      mediaUrls,
      targets,
      publishMode: request.publishMode,
      scheduledAt: request.scheduledAt,
    });

    let post: PostForMePostDto;
    try {
      post = await this.api().createPost(payload);
    } catch (error) {
      mapPublishError(error);
    }

    if (!post?.id) {
      throw new AppError(
        "Post for Me did not return a post id",
        502,
        "postforme_empty_response"
      );
    }

    const outcome = await this.resolveOutcome(post);
    return {
      externalPostId: post.id,
      status: outcome.status,
      rawResponse: outcome.rawResponse,
      ...(outcome.status === "published"
        ? { publishedAt: new Date().toISOString() }
        : {}),
      ...(outcome.postUrl ? { postUrl: outcome.postUrl } : {}),
      ...(outcome.errorMessage ? { errorMessage: outcome.errorMessage } : {}),
    };
  }

  async getPostStatus(externalPostId: string): Promise<PublishPostResponse> {
    const post = await this.api().getPost(externalPostId);
    const outcome = await this.resolveOutcome(post);
    return {
      externalPostId: post?.id || externalPostId,
      status: outcome.status,
      rawResponse: outcome.rawResponse,
      ...(outcome.status === "published"
        ? { publishedAt: new Date().toISOString() }
        : {}),
      ...(outcome.postUrl ? { postUrl: outcome.postUrl } : {}),
      ...(outcome.errorMessage ? { errorMessage: outcome.errorMessage } : {}),
    };
  }

  async getPostMetrics(
    externalPostId: string,
    context: PostMetricsContext = {}
  ): Promise<PostMetrics | null> {
    const api = this.api();
    let socialAccountId = context.externalAccountId;
    let platform = context.platform;

    if (!socialAccountId) {
      const results = await api.listPostResults({
        post_id: [externalPostId],
        limit: 50,
      });
      socialAccountId = results.data?.[0]?.social_account_id;
    }
    if (!socialAccountId) return null;

    if (!platform) {
      try {
        const account = await api.getSocialAccount(socialAccountId);
        platform = normalizeSocialPlatform(account.platform);
      } catch {
        platform = undefined;
      }
    }

    const feed = await api.getAccountFeed(socialAccountId, {
      social_post_id: [externalPostId],
      expand: ["metrics"],
      limit: 50,
    });
    const items = feed.data || [];
    if (items.length === 0) return null;

    const item =
      items.find((entry) => entry.social_post_id === externalPostId) || items[0];
    return mapPostForMeMetrics(item, platform, externalPostId);
  }
}
