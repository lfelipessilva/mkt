import path from "node:path";
import { resolveProviderOrder } from "../ai/order.js";
import { createDeepSeekAdapter } from "../ai/providers/deepseek.js";
import { createGeminiAdapter } from "../ai/providers/gemini.js";
import { runWithFallback } from "../ai/router.js";
import type { AIAdapter } from "../ai/types.js";

const MAX_SLUG_LENGTH = 64;

export interface ImageNameModel {
  generateContent(parts: unknown[]): Promise<{ response: { text(): string } }>;
}

export interface GenerateImageNameOptions {
  buffer: Buffer;
  mimeType: string;
  scope: string;
  category: string;
  originalFilename: string;
  apiKey?: string;
  model?: string;
  modelClient?: ImageNameModel;
  adapters?: AIAdapter[];
}

export interface GeneratedImageName {
  slug: string;
  usedAI: boolean;
  error?: string;
}

/**
 * Converts arbitrary AI text into a safe filename slug:
 * lowercase, no accents, words separated by underscores, no extension.
 */
export function toImageSlug(raw: string): string {
  let value = String(raw ?? "").trim();

  // Remove common wrappers the model may add.
  value = value.replace(/^```[a-z]*\s*/i, "").replace(/```$/i, "");
  value = value.replace(/^["'`]+|["'`]+$/g, "");
  value = value.replace(/^nome\s*[:=-]\s*/i, "");
  value = value.replace(/\.[a-z0-9]{2,5}$/i, "");

  value = value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .replace(/_+/g, "_");

  if (value.length > MAX_SLUG_LENGTH) {
    value = value.slice(0, MAX_SLUG_LENGTH).replace(/_+$/g, "");
  }

  return value;
}

export function fallbackImageSlug(originalFilename: string): string {
  const base = path.basename(
    String(originalFilename || ""),
    path.extname(String(originalFilename || ""))
  );
  return toImageSlug(base) || `imagem_${Date.now()}`;
}

export function buildImageNamePrompt(scope: string, category: string): string {
  const subjectHint =
    scope === "single_man"
      ? 'Se houver um homem, comece com "homem".'
      : scope === "single_woman"
        ? 'Se houver uma mulher, comece com "mulher".'
        : scope === "couple_women" || scope === "couple_men"
          ? 'Se houver um casal, comece com "casal".'
          : scope === "listo"
            ? 'Se for uma tela ou produto do app, use "app_lista_compras_celular" ou equivalente.'
            : "Descreva o sujeito, a cena e o contexto principal.";

  return `Você nomeia imagens para um banco de mídias de carrosséis de TikTok.
Analise a imagem e responda SOMENTE com um slug em português, minúsculo, sem acentos, com 3 a 5 palavras separadas por underscore.
Ordem: sujeito principal_cena_contexto.
Exemplos: homem_selfie_elevador_estilo, casal_cozinha_cafe_manha, mulher_mercado_carrinho_compras, academia_musculacao_treino.
Contexto: escopo=${scope}; categoria=${category}. ${subjectHint}
Não use extensão, pontuação, números, emojis, aspas ou explicações.`;
}

interface DefaultVisionAdapters {
  adapters: AIAdapter[];
  missingConfig: string[];
}

function createDefaultVisionAdapters(
  env: Record<string, string | undefined>,
  apiKey?: string,
  model?: string
): DefaultVisionAdapters {
  const adapters: AIAdapter[] = [];
  const missingConfig: string[] = [];

  for (const provider of resolveProviderOrder(env)) {
    if (provider === "deepseek") {
      if (!env.DEEPSEEK_VISION_MODEL?.trim()) {
        missingConfig.push(
          "DeepSeek vision não configurado: defina DEEPSEEK_VISION_MODEL"
        );
        continue;
      }

      adapters.push(
        createDeepSeekAdapter({
          apiKey: env.DEEPSEEK_API_KEY ?? "",
          model: env.DEEPSEEK_MODEL || "deepseek-chat",
          visionModel: env.DEEPSEEK_VISION_MODEL ?? "",
          baseURL: env.DEEPSEEK_BASE_URL || "https://api.deepseek.com",
        })
      );
      continue;
    }

    adapters.push(
      createGeminiAdapter({
        apiKey: apiKey !== undefined ? apiKey : env.GEMINI_API_KEY ?? "",
        model: model || env.GEMINI_MODEL || "gemini-2.5-flash",
        visionModel: model || env.GEMINI_VISION_MODEL,
      })
    );
  }

  return { adapters, missingConfig };
}

/**
 * Asks the configured vision provider for a descriptive filename slug, with
 * fallback across providers. Never throws: on any failure it returns a safe
 * slug derived from the original filename so the upload can continue.
 */
export async function generateImageName(
  options: GenerateImageNameOptions
): Promise<GeneratedImageName> {
  const fallback = fallbackImageSlug(options.originalFilename);
  const mimeType =
    options.mimeType === "image/jpg" ? "image/jpeg" : options.mimeType;

  let adapters: AIAdapter[];
  let missingConfig: string[] = [];
  if (options.modelClient) {
    adapters = [
      createGeminiAdapter({
        apiKey: options.apiKey,
        model: options.model,
        modelClient: options.modelClient,
      }),
    ];
  } else if (options.adapters) {
    adapters = options.adapters;
  } else {
    const resolved = createDefaultVisionAdapters(
      process.env,
      options.apiKey,
      options.model
    );
    adapters = resolved.adapters;
    missingConfig = resolved.missingConfig;
  }

  try {
    if (adapters.length === 0) {
      throw new Error(
        missingConfig.join("; ") || "Nenhum provedor de visão disponível"
      );
    }

    const result = await runWithFallback({
      capability: "vision",
      adapters,
      invoke: (adapter) =>
        adapter.describeImage({
          image: { buffer: options.buffer, mimeType },
          prompt: buildImageNamePrompt(options.scope, options.category),
          validate: (raw) => {
            const slug = toImageSlug(raw);
            if (!slug) {
              throw new Error("IA retornou um nome vazio");
            }
            return slug;
          },
        }),
    });

    return { slug: result.value, usedAI: true };
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    const extra = missingConfig.filter((item) => !reason.includes(item));
    return {
      slug: fallback,
      usedAI: false,
      error: [reason, ...extra].join("; "),
    };
  }
}
