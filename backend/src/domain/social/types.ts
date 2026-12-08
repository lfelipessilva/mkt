export type SocialProviderType = "zernio" | "postforme";

export type SocialPlatform = "tiktok" | "instagram";

export interface SocialAccount {
  internalAccountId: string; // ID da conta no app (ex: 'gabriel', 'lucas')
  provider: SocialProviderType;
  externalAccountId: string;
  externalId?: string | null; // ID externo configurado no provedor (Post for Me: external_id)
  username: string; // @perfil no TikTok/Instagram
  service: SocialPlatform;
  isActive: boolean;
  metadata?: Record<string, unknown>;
}

export type SocialMediaType = "carousel" | "video";

export interface SocialMediaCarousel {
  type: "carousel";
  imageUrls: string[]; // URLs públicas HTTPS dos slides (mínimo 2, máx 35)
}

export interface SocialMediaVideo {
  type: "video";
  videoUrl: string; // URL pública HTTPS do vídeo .mp4/.mov
  thumbnailOffsetMs?: number;
}

export type SocialMediaContent = SocialMediaCarousel | SocialMediaVideo;

/**
 * One destination of a publish request. Providers that support multi-account
 * publishing (Post for Me) use the full list; single-account providers
 * (Zernio) keep using `PublishPostRequest.externalAccountId`.
 */
export interface PublishTarget {
  externalAccountId: string;
  platform?: SocialPlatform;
  caption?: string; // per-account caption override (persona)
}

export interface PublishPostRequest {
  internalPostId: string; // UUID do run/post interno
  externalAccountId: string; // ID da conta no provedor
  caption: string;
  media: SocialMediaContent;
  publishMode: "immediate" | "scheduled";
  scheduledAt?: string; // ISO-8601 (obrigatório se scheduled)
  schedulingType?: "automatic" | "notification";
  targets?: PublishTarget[];
}

export type PublishStatus = "queued" | "processing" | "published" | "failed";

export interface PublishPostResponse {
  externalPostId: string;
  status: PublishStatus;
  rawResponse: Record<string, unknown>;
  publishedAt?: string;
  postUrl?: string;
  errorMessage?: string;
}

export interface PostMetrics {
  externalPostId: string;
  views: number;
  likes: number;
  comments: number;
  shares: number;
  saves: number;
  reach?: number;
  profileVisits?: number;
  collectedAt: string; // ISO-8601
  postUrl?: string | null;
}

export interface PostMetricsContext {
  externalAccountId?: string;
  platform?: SocialPlatform;
}

export interface SocialPublisherProvider {
  readonly providerName: SocialProviderType;

  listConnectedAccounts(): Promise<SocialAccount[]>;
  publishPost(request: PublishPostRequest): Promise<PublishPostResponse>;
  getPostStatus(externalPostId: string): Promise<PublishPostResponse>;
  getPostMetrics(
    externalPostId: string,
    context?: PostMetricsContext
  ): Promise<PostMetrics | null>;
}
