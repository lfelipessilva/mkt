import type {
  PublishTarget,
  SocialPlatform,
  SocialProviderType,
} from "./types.js";

const SUPPORTED_PLATFORMS: SocialPlatform[] = ["tiktok", "instagram"];

export function normalizeSocialPlatform(
  value: unknown
): SocialPlatform | undefined {
  if (typeof value !== "string") return undefined;
  const normalized = value.trim().toLowerCase().replace(/^@/, "");
  return SUPPORTED_PLATFORMS.find((platform) => platform === normalized);
}

/**
 * Provider used for an account. `accounts.social_provider` is the source of
 * truth: Post for Me is only selected when the account explicitly says so,
 * otherwise Zernio keeps the historical default.
 */
export function resolveProviderForAccount(account: {
  social_provider?: string | null;
}): SocialProviderType {
  const provider = account.social_provider?.trim().toLowerCase();
  if (provider === "postforme") return "postforme";
  return "zernio";
}

/**
 * Provider for a stored post row: the post's own provider wins (it was chosen
 * at dispatch time), then the account's `social_provider`.
 */
export function resolveProviderForPost(
  postProvider?: string | null,
  accountProvider?: string | null
): SocialProviderType {
  const fromPost = postProvider?.trim().toLowerCase();
  if (fromPost === "postforme" || fromPost === "zernio") return fromPost;
  return resolveProviderForAccount({ social_provider: accountProvider });
}

export function platformFromAccountMetadata(
  metadata: unknown
): SocialPlatform | undefined {
  if (!metadata || typeof metadata !== "object") return undefined;
  const record = metadata as Record<string, unknown>;
  return (
    normalizeSocialPlatform(record.platform) ||
    normalizeSocialPlatform(record.service) ||
    normalizeSocialPlatform(record.channel_platform)
  );
}

export function buildPublishTargets(account: {
  external_account_id?: string | null;
  social_account_metadata?: unknown;
  persona?: string | null;
}): PublishTarget[] {
  const externalAccountId = account.external_account_id?.trim();
  if (!externalAccountId) return [];
  return [
    {
      externalAccountId,
      platform: platformFromAccountMetadata(account.social_account_metadata),
    },
  ];
}
