import {
  SYSTEM_INSTRUCTION,
  buildUserPrompt,
  RESPONSE_SCHEMA,
  type PromptSlideItem,
} from "../pipeline/prompts.js";
import { parseJson } from "./providers/gemini.js";
import {
  createAdapterFor,
  createDefaultAdapters,
  generateAIText,
  resolvePinnedProvider,
  type AIAdapterOverrides,
  type AIPinOptions,
  type AITextOptions,
} from "./runtime.js";
import type {
  AIGenerateJsonRequest,
  SchemaDefinition,
} from "./types.js";

export { createAdapterFor, createDefaultAdapters, resolvePinnedProvider };
export type { AIAdapterOverrides, AIPinOptions };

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

export interface GenerateCarouselCopyOptions extends AITextOptions {
  persona?: string;
  arquetipoTitulo: string;
  baitTrigger?: string | null;
  baitFamily?: string | null;
  baitSeed?: string | null;
  lastBaitFamily?: string | null;
  slides: PromptSlideItem[];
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

export async function generateCarouselCopy(
  options: GenerateCarouselCopyOptions
): Promise<GeneratedCarouselCopy> {
  return generateAIText(buildCopyRequest(options), options);
}
