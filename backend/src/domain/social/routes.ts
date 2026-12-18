import type { FastifyPluginAsync } from "fastify";
import { AppError } from "../../shared/errors.js";
import { getSocialPublisherProvider } from "./factory.js";
import { ZernioPublisherAdapter } from "./providers/zernio.js";
import {
  syncSocialAccounts,
  setCustomSocialProvider,
  getCustomSocialProvider,
} from "./accountsSync.js";
import { normalizeSocialPlatform } from "./routing.js";
import type { SocialPlatform, SocialProviderType } from "./types.js";

export { syncSocialAccounts, setCustomSocialProvider };
export type { SyncAccountsResult } from "./accountsSync.js";

interface AuthUrlCapable {
  getAuthUrl(input: {
    platform: SocialPlatform;
    externalId?: string;
    redirectUrl?: string;
    forceReauth?: boolean;
  }): Promise<string>;
}

function hasAuthUrl(provider: unknown): provider is AuthUrlCapable {
  return (
    typeof provider === "object" &&
    provider !== null &&
    typeof (provider as AuthUrlCapable).getAuthUrl === "function"
  );
}

export const socialRoutes: FastifyPluginAsync = async (app) => {
  // POST /api/v1/social/accounts/sync?provider=zernio|postforme
  app.post("/accounts/sync", async (request, reply) => {
    const query = (request.query || {}) as { provider?: string };
    const rawProvider = query.provider?.trim().toLowerCase();
    if (
      rawProvider &&
      rawProvider !== "zernio" &&
      rawProvider !== "postforme"
    ) {
      throw new AppError(
        `Unsupported social provider: ${rawProvider}`,
        400,
        "unsupported_provider"
      );
    }

    const result = await syncSocialAccounts(
      undefined,
      undefined,
      rawProvider ? { provider: rawProvider as SocialProviderType } : {}
    );
    return reply.send(result);
  });

  // GET /api/v1/social/connect/tiktok (Zernio)
  app.get("/connect/tiktok", async (_request, reply) => {
    const provider = getSocialPublisherProvider();
    if (!(provider instanceof ZernioPublisherAdapter)) {
      return reply.code(400).send({ error: "connect is only available for zernio" });
    }
    const authUrl = await provider.getTikTokConnectUrl();
    return reply.send({ authUrl });
  });

  // GET /api/v1/social/connect/postforme/:platform?accountId=&redirectUrl=
  // Generates the OAuth URL for a new Post for Me connection. When accountId
  // is given it is sent as external_id, so the connected account can be linked
  // back to the local account by the sync.
  app.get("/connect/postforme/:platform", async (request, reply) => {
    const { platform } = request.params as { platform: string };
    const normalized = normalizeSocialPlatform(platform);
    if (!normalized) {
      throw new AppError(
        `Unsupported platform: ${platform}. Use tiktok or instagram`,
        400,
        "unsupported_platform"
      );
    }

    const query = (request.query || {}) as {
      accountId?: string;
      redirectUrl?: string;
      forceReauth?: string;
    };

    const provider =
      (hasAuthUrl(getCustomSocialProvider()) && getCustomSocialProvider()) ||
      getSocialPublisherProvider("postforme");
    if (!hasAuthUrl(provider)) {
      throw new AppError(
        "Post for Me provider does not support auth URL generation",
        400,
        "unsupported_provider"
      );
    }

    const authUrl = await provider.getAuthUrl({
      platform: normalized,
      ...(query.accountId?.trim()
        ? { externalId: query.accountId.trim() }
        : {}),
      ...(query.redirectUrl?.trim() || process.env.POSTFORME_REDIRECT_URL?.trim()
        ? {
            redirectUrl:
              query.redirectUrl?.trim() ||
              process.env.POSTFORME_REDIRECT_URL?.trim(),
          }
        : {}),
      ...(query.forceReauth === "true" ? { forceReauth: true } : {}),
    });

    return reply.send({ authUrl, provider: "postforme", platform: normalized });
  });
};

export const socialWebhookRoutes: FastifyPluginAsync = async (app) => {
  // POST /api/v1/webhooks/social/postforme
  app.post("/social/postforme", async (request, reply) => {
    app.log.info({ body: request.body }, "Post for Me webhook received");
    return reply.send({ ok: true, acknowledged: true });
  });
};
