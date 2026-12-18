import path from "node:path";
import {
  imageContentPart,
  openCodeChat,
  type OpenCodeChatOptions,
  type OpenCodeChatResult,
  type OpenCodeMessage,
} from "./opencode.js";

const MAX_SLUG_LENGTH = 64;

export type OpenCodeChatFn = (
  options: OpenCodeChatOptions
) => Promise<OpenCodeChatResult>;

export interface GenerateImageNameOptions {
  buffer: Buffer;
  mimeType: string;
  scope: string;
  category: string;
  originalFilename: string;
  apiKey?: string;
  model?: string;
  baseURL?: string;
  fetchFn?: typeof fetch;
  sleepFn?: (ms: number) => Promise<void>;
  env?: NodeJS.ProcessEnv;
  chatFn?: OpenCodeChatFn;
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
 * Builds the multimodal payload: the naming instruction plus the image as an
 * OpenAI-compatible `image_url` data URL (base64).
 */
export function buildImageNameMessages(options: {
  buffer: Buffer;
  mimeType: string;
  scope: string;
  category: string;
}): OpenCodeMessage[] {
  return [
    {
      role: "user",
      content: [
        {
          type: "text",
          text: buildImageNamePrompt(options.scope, options.category),
        },
        imageContentPart(options.buffer, options.mimeType),
      ],
    },
  ];
}

/**
 * Asks the OpenCode model for a descriptive filename slug. Never throws: on
 * any failure it returns a safe slug derived from the original filename so the
 * upload can continue and the queue can record the error.
 */
export async function generateImageName(
  options: GenerateImageNameOptions
): Promise<GeneratedImageName> {
  const fallback = fallbackImageSlug(options.originalFilename);

  try {
    const chatFn = options.chatFn ?? openCodeChat;
    const { content } = await chatFn({
      messages: buildImageNameMessages(options),
      apiKey: options.apiKey,
      model: options.model,
      baseURL: options.baseURL,
      fetchFn: options.fetchFn,
      sleepFn: options.sleepFn,
      env: options.env,
      temperature: 0.2,
    });

    const slug = toImageSlug(content);
    if (!slug) {
      throw new Error("IA retornou um nome vazio");
    }

    return { slug, usedAI: true };
  } catch (err) {
    return {
      slug: fallback,
      usedAI: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
