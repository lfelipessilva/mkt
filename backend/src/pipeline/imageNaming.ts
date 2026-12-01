import path from "node:path";
import { GoogleGenerativeAI } from "@google/generative-ai";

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

/**
 * Asks Gemini Vision for a descriptive filename slug. Never throws: on any
 * failure it returns a safe slug derived from the original filename so the
 * upload can continue.
 */
export async function generateImageName(
  options: GenerateImageNameOptions
): Promise<GeneratedImageName> {
  const fallback = fallbackImageSlug(options.originalFilename);
  const apiKey = (options.apiKey ?? process.env.GEMINI_API_KEY ?? "").trim();

  if (!apiKey && !options.modelClient) {
    return {
      slug: fallback,
      usedAI: false,
      error: "GEMINI_API_KEY ausente",
    };
  }

  const model =
    options.modelClient ??
    new GoogleGenerativeAI(apiKey).getGenerativeModel({
      model:
        options.model ??
        process.env.GEMINI_VISION_MODEL ??
        process.env.GEMINI_MODEL ??
        "gemini-2.5-flash",
    });

  const mimeType =
    options.mimeType === "image/jpg" ? "image/jpeg" : options.mimeType;
  const maxAttempts = 3;
  let lastError: unknown;

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    try {
      const result = await model.generateContent([
        {
          inlineData: {
            data: options.buffer.toString("base64"),
            mimeType,
          },
        },
        { text: buildImageNamePrompt(options.scope, options.category) },
      ]);

      const slug = toImageSlug(result.response.text());
      if (!slug) {
        throw new Error("IA retornou um nome vazio");
      }

      return { slug, usedAI: true };
    } catch (err) {
      lastError = err;
      const status = (err as { status?: number })?.status;
      const retriable = status === 429 || status === 500 || status === 503;
      if (retriable && attempt < maxAttempts - 1) {
        await new Promise((resolve) =>
          setTimeout(resolve, 2000 * (attempt + 1))
        );
        continue;
      }
      break;
    }
  }

  return {
    slug: fallback,
    usedAI: false,
    error:
      lastError instanceof Error ? lastError.message : String(lastError),
  };
}
