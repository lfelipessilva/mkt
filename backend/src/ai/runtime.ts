import { resolveProviderOrder } from "./order.js";
import { createDeepSeekAdapter } from "./providers/deepseek.js";
import { createGeminiAdapter } from "./providers/gemini.js";
import { createOpenCodeAdapter } from "./providers/opencode.js";
import { runWithFallback } from "./router.js";
import type {
  AIAdapter,
  AIGenerateJsonRequest,
  AIProvider,
} from "./types.js";

export type AIEnv = Record<string, string | undefined>;

export interface AIAdapterOverrides {
  deepseek?: { apiKey?: string; model?: string };
  gemini?: { apiKey?: string; model?: string; visionModel?: string };
  opencode?: { apiKey?: string; model?: string; visionModel?: string };
}

export interface AIPinOptions {
  provider?: AIProvider;
  model?: string;
}

export interface AITextOptions extends AIPinOptions {
  apiKey?: string;
  deepseekApiKey?: string;
  deepseekModel?: string;
  geminiApiKey?: string;
  geminiModel?: string;
  opencodeApiKey?: string;
  opencodeModel?: string;
  adapters?: AIAdapter[];
  env?: AIEnv;
}

export function resolvePinnedProvider(options?: AIPinOptions): AIProvider | null {
  if (options?.provider) return options.provider;

  const model = options?.model?.toLowerCase();
  if (model?.startsWith("opencode")) return "opencode";
  if (model?.startsWith("gemini")) return "gemini";
  if (model?.startsWith("deepseek")) return "deepseek";

  return null;
}

export function createAdapterFor(
  provider: AIProvider,
  env: AIEnv = process.env,
  overrides: AIAdapterOverrides = {}
): AIAdapter {
  if (provider === "deepseek") {
    return createDeepSeekAdapter({
      apiKey: overrides.deepseek?.apiKey ?? env.DEEPSEEK_API_KEY ?? "",
      model:
        overrides.deepseek?.model ||
        env.DEEPSEEK_MODEL ||
        "deepseek-chat",
      visionModel: env.DEEPSEEK_VISION_MODEL ?? "",
      baseURL: env.DEEPSEEK_BASE_URL || "https://api.deepseek.com",
    });
  }

  if (provider === "opencode") {
    const model =
      overrides.opencode?.model ||
      env.OPENCODE_MODEL ||
      "deepseek-v4.1-flash";
    return createOpenCodeAdapter({
      apiKey: overrides.opencode?.apiKey ?? env.OPENCODE_API_KEY ?? "",
      model,
      visionModel:
        overrides.opencode?.visionModel ||
        env.OPENCODE_VISION_MODEL ||
        model,
      baseURL:
        env.OPENCODE_BASE_URL ||
        "https://opencode.ai/inference/go/openai/v1",
    });
  }

  const model =
    overrides.gemini?.model || env.GEMINI_MODEL || "gemini-2.5-flash";
  return createGeminiAdapter({
    apiKey: overrides.gemini?.apiKey ?? env.GEMINI_API_KEY ?? "",
    model,
    visionModel:
      overrides.gemini?.visionModel || env.GEMINI_VISION_MODEL || model,
  });
}

export function createDefaultAdapters(
  env: AIEnv = process.env,
  overrides: AIAdapterOverrides = {}
): AIAdapter[] {
  return resolveProviderOrder(env).map((provider) =>
    createAdapterFor(provider, env, overrides)
  );
}

export function resolveTextAdapters(options: AITextOptions = {}): AIAdapter[] {
  const env = options.env ?? process.env;
  const pinned = resolvePinnedProvider(options);

  const overrides: AIAdapterOverrides = {};
  if (pinned === "deepseek") {
    overrides.deepseek = {
      apiKey: options.deepseekApiKey ?? options.apiKey,
      model: options.deepseekModel ?? options.model,
    };
  } else if (pinned === "gemini") {
    overrides.gemini = {
      apiKey: options.geminiApiKey ?? options.apiKey,
      model: options.geminiModel ?? options.model,
    };
  } else if (pinned === "opencode") {
    overrides.opencode = {
      apiKey: options.opencodeApiKey ?? options.apiKey,
      model: options.opencodeModel ?? options.model,
    };
  } else {
    overrides.deepseek = {
      apiKey: options.deepseekApiKey,
      model: options.deepseekModel,
    };
    overrides.gemini = {
      apiKey: options.geminiApiKey,
      model: options.geminiModel,
    };
    overrides.opencode = {
      apiKey: options.opencodeApiKey,
      model: options.opencodeModel,
    };
  }

  if (options.adapters) {
    return pinned
      ? options.adapters.filter((adapter) => adapter.name === pinned)
      : options.adapters;
  }
  if (pinned) {
    return [createAdapterFor(pinned, env, overrides)];
  }
  return createDefaultAdapters(env, overrides);
}

export async function generateAIText<T>(
  request: AIGenerateJsonRequest<T>,
  options: AITextOptions = {}
): Promise<T> {
  const adapters = resolveTextAdapters(options);
  const result = await runWithFallback({
    capability: "text",
    adapters,
    invoke: (adapter) => adapter.generateJson(request),
  });
  return result.value;
}
