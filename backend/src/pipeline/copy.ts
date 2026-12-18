import {
  SYSTEM_INSTRUCTION,
  buildUserPrompt,
  type PromptSlideItem,
} from "./prompts.js";
import { openCodeChat } from "./opencode.js";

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
  apiKey?: string;
  baseURL?: string;
  model?: string;
  persona?: string;
  arquetipoTitulo: string;
  baitTrigger?: string | null;
  baitFamily?: string | null;
  baitSeed?: string | null;
  lastBaitFamily?: string | null;
  slides: PromptSlideItem[];
  fetchFn?: typeof fetch;
  sleepFn?: (ms: number) => Promise<void>;
  temperature?: number;
  env?: NodeJS.ProcessEnv;
}

/**
 * Extracts a JSON object from model text, tolerating markdown fences and
 * leading/trailing prose.
 */
export function parseJson<T = any>(text: string): T {
  let cleaned = text.trim();
  if (cleaned.startsWith("```json")) {
    cleaned = cleaned.replace(/^```json\s*/i, "");
  } else if (cleaned.startsWith("```")) {
    cleaned = cleaned.replace(/^```\s*/i, "");
  }
  if (cleaned.endsWith("```")) {
    cleaned = cleaned.replace(/```$/i, "");
  }
  cleaned = cleaned.trim();

  const firstBrace = cleaned.indexOf("{");
  const lastBrace = cleaned.lastIndexOf("}");
  if (firstBrace !== -1 && lastBrace !== -1 && lastBrace > firstBrace) {
    cleaned = cleaned.slice(firstBrace, lastBrace + 1);
  }
  return JSON.parse(cleaned);
}

/**
 * Generates the carousel copy (text only) through the shared OpenCode client.
 */
export async function generateCarouselCopy(
  options: GenerateCarouselCopyOptions
): Promise<GeneratedCarouselCopy> {
  const prompt = buildUserPrompt({
    persona: options.persona ?? "",
    arquetipoTitulo: options.arquetipoTitulo,
    baitTrigger: options.baitTrigger,
    baitFamily: options.baitFamily,
    baitSeed: options.baitSeed,
    lastBaitFamily: options.lastBaitFamily,
    slides: options.slides.map((s) => ({
      filename: s.filename,
      isListo: s.isListo,
    })),
  });

  const { content } = await openCodeChat({
    apiKey: options.apiKey,
    baseURL: options.baseURL,
    model: options.model,
    env: options.env,
    fetchFn: options.fetchFn,
    sleepFn: options.sleepFn,
    temperature: options.temperature ?? 0.85,
    responseFormat: "json_object",
    messages: [
      { role: "system", content: SYSTEM_INSTRUCTION },
      { role: "user", content: prompt },
    ],
  });

  const data = parseJson<GeneratedCarouselCopy>(content);

  if (
    !Array.isArray(data.slides) ||
    data.slides.length !== options.slides.length
  ) {
    throw new Error(
      `OpenCode retornou ${data.slides?.length ?? 0} slides, esperado ${options.slides.length}`
    );
  }

  data.slides = data.slides.map((slide, index) => ({
    numero: typeof slide.numero === "number" ? slide.numero : index + 1,
    imagem_ref: slide.imagem_ref || options.slides[index]?.filename || "",
    texto: slide.texto || "",
  }));

  return data;
}
