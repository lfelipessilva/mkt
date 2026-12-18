import type { Pool } from "pg";
import { getPool } from "../../shared/db/client.js";
import { getSocialPublisherProvider } from "./factory.js";
import { listAccounts, upsertAccount } from "../accounts/store.js";
import { platformFromAccountMetadata } from "./routing.js";
import type {
  SocialAccount,
  SocialProviderType,
  SocialPublisherProvider,
} from "./types.js";

let customProvider: SocialPublisherProvider | null = null;

export function setCustomSocialProvider(
  provider: SocialPublisherProvider | null
): void {
  customProvider = provider;
}

export function getCustomSocialProvider(): SocialPublisherProvider | null {
  return customProvider;
}

export interface SyncAccountsResult {
  synced: number;
  matched: number;
  created: number;
  accounts: Array<{
    id: string;
    persona: string;
    external_account_id: string | null;
    social_provider: string | null;
    username?: string;
  }>;
  errors?: string[];
}

export interface SyncSocialAccountsOptions {
  provider?: SocialProviderType;
}

const PROVIDER_LABELS: Record<SocialProviderType, string> = {
  zernio: "Zernio",
  postforme: "Post for Me",
};

function maskKey(key: string): string {
  if (key.length <= 4) return "****";
  return `****${key.slice(-4)}`;
}

/**
 * Collects channels from every configured Zernio API key. Each account may
 * carry its own `zernio_api_key`, so pulling account information must query all
 * of them (plus the global `ZERNIO_API_KEY` fallback), not just one.
 */
async function listAllProvisionedChannels(
  existingAccounts: Array<{ zernio_api_key?: string | null }>
): Promise<{
  channels: SocialAccount[];
  keyByExternalId: Map<string, string>;
  errors: string[];
}> {
  const channelMap = new Map<string, SocialAccount>();
  const keyByExternalId = new Map<string, string>();
  const errors: string[] = [];

  const collect = async (provider: SocialPublisherProvider, persistKey?: string) => {
    const list = await provider.listConnectedAccounts();
    for (const channel of list) {
      if (!channel.externalAccountId || channelMap.has(channel.externalAccountId)) continue;
      channelMap.set(channel.externalAccountId, channel);
      if (persistKey) keyByExternalId.set(channel.externalAccountId, persistKey);
    }
  };

  const accountKeys = new Set<string>();
  for (const acc of existingAccounts) {
    const key = acc.zernio_api_key?.trim();
    if (key) accountKeys.add(key);
  }
  const envKey = process.env.ZERNIO_API_KEY?.trim();

  const keysToQuery = new Set<string>(accountKeys);
  if (envKey) keysToQuery.add(envKey);

  if (keysToQuery.size === 0) {
    // No per-account key and no global key: let the default provider report
    // the missing configuration as before.
    await collect(getSocialPublisherProvider());
    return { channels: [...channelMap.values()], keyByExternalId, errors };
  }

  for (const key of keysToQuery) {
    try {
      await collect(
        getSocialPublisherProvider("zernio", { apiKey: key }),
        accountKeys.has(key) ? key : undefined
      );
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      errors.push(`Chave ${maskKey(key)}: ${message}`);
    }
  }

  return { channels: [...channelMap.values()], keyByExternalId, errors };
}

function cleanHandle(value: string | null | undefined): string {
  return (value || "").replace(/^@/, "").toLowerCase().trim();
}

/**
 * Syncs connected channels from the social provider (Zernio or Post for Me)
 * into local `accounts` rows. Matches by external id, provider external_id,
 * handle/persona and imports unmatched channels.
 */
export async function syncSocialAccounts(
  poolInstance?: Pool,
  providerInstance?: SocialPublisherProvider,
  options: SyncSocialAccountsOptions = {}
): Promise<SyncAccountsResult> {
  const p = poolInstance || getPool();
  const existingAccounts = await listAccounts(p);

  const explicitProvider = options.provider;
  const providerKind: SocialProviderType =
    explicitProvider ??
    (providerInstance?.providerName === "postforme" ||
    customProvider?.providerName === "postforme"
      ? "postforme"
      : "zernio");

  let channels: SocialAccount[];
  let keyByExternalId = new Map<string, string>();
  let syncErrors: string[] = [];

  if (providerInstance) {
    channels = await providerInstance.listConnectedAccounts();
  } else if (customProvider) {
    channels = await customProvider.listConnectedAccounts();
  } else if (providerKind === "postforme") {
    channels = await getSocialPublisherProvider("postforme").listConnectedAccounts();
  } else {
    const collected = await listAllProvisionedChannels(existingAccounts);
    channels = collected.channels;
    keyByExternalId = collected.keyByExternalId;
    syncErrors = collected.errors;
  }

  const matchedAccounts: SyncAccountsResult["accounts"] = [];
  let matchedCount = 0;
  let createdCount = 0;
  const claimedChannelIds = new Set<string>();
  const matchedAccountIds = new Set<string>();
  const knownAccountIds = new Set(existingAccounts.map((account) => account.id));

  for (const acc of existingAccounts) {
    // One accounts row maps to one social account: when both TikTok and
    // Instagram use the same handle, the first is linked and the second is
    // imported as its own row instead of overwriting the first.
    if (matchedAccountIds.has(acc.id)) {
      matchedAccounts.push({
        id: acc.id,
        persona: acc.persona,
        external_account_id: acc.external_account_id ?? null,
        social_provider: acc.social_provider ?? null,
      });
      continue;
    }

    const accPlatform = platformFromAccountMetadata(acc.social_account_metadata);
    const byExternalId = acc.external_account_id
      ? channels.find(
          (channel) =>
            channel.externalAccountId === acc.external_account_id &&
            !claimedChannelIds.has(channel.externalAccountId)
        )
      : undefined;

    const cleanId = acc.id.toLowerCase().trim();
    const cleanPersona = (acc.persona || "").toLowerCase().trim();
    const cleanDisplay = (acc.display_name || "").toLowerCase().trim();

    const matchedChannel =
      byExternalId ||
      channels.find((channel) => {
        if (claimedChannelIds.has(channel.externalAccountId)) return false;

        // Post for Me can carry our own account id as external_id during OAuth.
        if (channel.externalId && channel.externalId === acc.id) return true;

        const cleanUsername = cleanHandle(channel.username);
        if (!cleanUsername) return false;

        // A persona can have one account per platform (TikTok + Instagram);
        // never overwrite the TikTok link when the Instagram one is synced.
        if (accPlatform && channel.service && accPlatform !== channel.service) {
          return false;
        }

        return (
          cleanId === cleanUsername ||
          cleanPersona.includes(cleanUsername) ||
          cleanUsername.includes(cleanId) ||
          (cleanDisplay && cleanDisplay.includes(cleanUsername))
        );
      });

    if (matchedChannel) {
      claimedChannelIds.add(matchedChannel.externalAccountId);
      matchedAccountIds.add(acc.id);
      const channelKey = keyByExternalId.get(matchedChannel.externalAccountId);
      await p.query(
        `UPDATE accounts
         SET external_account_id = $1,
             social_provider = $2,
             social_account_metadata = jsonb_set(
               COALESCE(social_account_metadata, '{}'::jsonb),
               '{channel_username}',
               $3::jsonb
             ) || $6::jsonb,
             zernio_api_key = COALESCE(zernio_api_key, $5),
             updated_at = NOW()
         WHERE id = $4`,
        [
          matchedChannel.externalAccountId,
          matchedChannel.provider,
          JSON.stringify(matchedChannel.username),
          acc.id,
          channelKey ?? null,
          JSON.stringify({ platform: matchedChannel.service }),
        ]
      );

      matchedAccounts.push({
        id: acc.id,
        persona: acc.persona,
        external_account_id: matchedChannel.externalAccountId,
        social_provider: matchedChannel.provider,
        username: matchedChannel.username,
      });
      matchedCount++;
    } else {
      matchedAccounts.push({
        id: acc.id,
        persona: acc.persona,
        external_account_id: acc.external_account_id ?? null,
        social_provider: acc.social_provider ?? null,
      });
    }
  }

  // Auto-import channels not matched with any existing account
  for (const ch of channels) {
    if (claimedChannelIds.has(ch.externalAccountId)) continue;

    const channelName = (ch as { name?: string }).name || ch.username;
    const baseId =
      cleanHandle(ch.username || channelName)
        .replace(/[^a-z0-9_.-]/g, "_")
        .replace(/^_+|_+$/g, "") || `conta_${ch.service}`;

    let cleanId = baseId;
    if (knownAccountIds.has(cleanId)) {
      cleanId = `${baseId}_${ch.service}`;
    }
    let suffix = 2;
    while (knownAccountIds.has(cleanId)) {
      cleanId = `${baseId}_${ch.service}_${suffix++}`;
    }
    knownAccountIds.add(cleanId);

    const channelKey = keyByExternalId.get(ch.externalAccountId);

    await upsertAccount(
      {
        id: cleanId,
        display_name: channelName || cleanId,
        role: "single_woman",
        persona: `Conta importada via ${PROVIDER_LABELS[providerKind]} (${ch.username || channelName})`,
        enabled: true,
        social_provider: ch.provider,
        external_account_id: ch.externalAccountId,
        social_account_metadata: {
          channel_username: ch.username,
          platform: ch.service,
        },
        zernio_api_key: providerKind === "zernio" ? channelKey ?? null : null,
      },
      p
    );

    matchedAccounts.push({
      id: cleanId,
      persona: `Conta importada via ${PROVIDER_LABELS[providerKind]} (${ch.username || channelName})`,
      external_account_id: ch.externalAccountId,
      social_provider: ch.provider,
      username: ch.username,
    });
    createdCount++;
  }

  return {
    synced: channels.length,
    matched: matchedCount,
    created: createdCount,
    accounts: matchedAccounts,
    ...(syncErrors.length > 0 ? { errors: syncErrors } : {}),
  };
}
