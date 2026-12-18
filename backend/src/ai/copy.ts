import {
  SYSTEM_INSTRUCTION,
  buildUserPrompt,
  RESPONSE_SCHEMA,
  type PromptSlideItem,
} from "../pipeline/prompts.js";
import { resolveProviderOrder } from "./order.js";
import { parseJson } from "./providers/gemini.js";
import { createDeepSeekAdapter } from "./providers/deepseek.js";
import { createGeminiAdapter } from "./providers/gemini.js";
import { runWithFallback } from "./router.js";
import type {
  AIAdapter,
  AIGenerateJsonRequest,
  AIProvider,
  SchemaDefinition,
} from "./types.js";

export interface GeneratedSlideCopy {
  numero: number;
  imagem_ref: string;
  texto: string;
}

export interface GeneratedCarouselCopy {
  tema_escolhido: string;
  slides: GeneratedSlideCopy[];
  legenda_tiktok: string;
}

export interface GenerateCarouselCopyOptions {
  provider?: AIProvider;
  apiKey?: string;
  model?: string;
  deepseekApiKey?: string;
  deepseekModel?: string;
  geminiApiKey?: string;
  geminiModel?: string;
  adapters?: AIAdapter[];
  persona?: string;
  arquetipoTitulo: string;
  baitTrigger?: string | null;
  baitFamily?: string | null;
  baitSeed?: string | null;
  lastBaitFamily?: string | null;
  slides: PromptSlideItem[];
}

export interface AIAdapterOverrides {
  deepseek?: { apiKey?: string; model?: string };
  gemini?: { apiKey?: string; model?: string };
}

export function buildCopyRequest(
  options: GenerateCarouselCopyOptions
): AIGenerateJsonRequest<GeneratedCarouselCopy> {
  return {
    system: SYSTEM_INSTRUCTION,
    prompt: buildUserPrompt({
      persona: options.persona ?? "",
      arquetipoTitulo: options.arquetipoTitulo,
      baitTrigger: options.baitTrigger,
      baitFamily: options.baitFamily,
      baitSeed: options.baitSeed,
      lastBaitFamily: options.lastBaitFamily,
      slides: options.slides.map((slide) => ({
        filename: slide.filename,
        isListo: slide.isListo,
      })),
    }),
    responseSchema: RESPONSE_SCHEMA as SchemaDefinition,
    temperature: 0.85,
    validate: (raw) => {
      const data = parseJson<GeneratedCarouselCopy>(raw);
      const receivedSlides =
        data && typeof data === "object" && Array.isArray(data.slides)
          ? data.slides
          : null;

      if (
        !receivedSlides ||
        receivedSlides.length !== options.slides.length
      ) {
        throw new Error(
          `IA retornou ${receivedSlides?.length ?? 0} slides, esperado ${options.slides.length}`
        );
      }

      data.slides = receivedSlides.map((slide, index) => ({
        numero: typeof slide?.numero === "number" ? slide.numero : index + 1,
        imagem_ref:
          slide?.imagem_ref || options.slides[index]?.filename || "",
        texto: slide?.texto || "",
      }));

      return data;
    },
  };
}

function createAdapterFor(
  provider: AIProvider,
  env: Record<string, string | undefined>,
  overrides: AIAdapterOverrides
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

  const model =
    overrides.gemini?.model || env.GEMINI_MODEL || "gemini-2.5-flash";
  return createGeminiAdapter({
    apiKey: overrides.gemini?.apiKey ?? env.GEMINI_API_KEY ?? "",
    model,
    visionModel: env.GEMINI_VISION_MODEL || model,
  });
}

export function createDefaultAdapters(
  env: Record<string, string | undefined> = process.env,
  overrides: AIAdapterOverrides = {}
): AIAdapter[] {
  return resolveProviderOrder(env).map((provider) =>
    createAdapterFor(provider, env, overrides)
  );
}

export function resolvePinnedProvider(options?: {
  provider?: AIProvider;
  model?: string;
}): AIProvider | null {
  if (options?.provider) return options.provider;

  const model = options?.model?.toLowerCase();
  if (model?.startsWith("gemini")) return "gemini";
  if (model?.startsWith("deepseek")) return "deepseek";

  return null;
}

export async function generateCarouselCopy(
  options: GenerateCarouselCopyOptions
): Promise<GeneratedCarouselCopy> {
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
  } else {
    overrides.deepseek = {
      apiKey: options.deepseekApiKey,
      model: options.deepseekModel,
    };
    overrides.gemini = {
      apiKey: options.geminiApiKey,
      model: options.geminiModel,
    };
  }

  let adapters: AIAdapter[];
  if (options.adapters) {
    adapters = pinned
      ? options.adapters.filter((adapter) => adapter.name === pinned)
      : options.adapters;
  } else if (pinned) {
    adapters = [createAdapterFor(pinned, process.env, overrides)];
  } else {
    adapters = createDefaultAdapters(process.env, overrides);
  }

  const result = await runWithFallback({
    capability: "text",
    adapters,
    invoke: (adapter) => adapter.generateJson(buildCopyRequest(options)),
  });

  return result.value;
}
