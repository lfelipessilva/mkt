import { buildCopyRequest, type GeneratedCarouselCopy } from "../ai/copy.js";
import { createDeepSeekAdapter } from "../ai/providers/deepseek.js";
import type { PromptSlideItem } from "./prompts.js";

export type { GeneratedCarouselCopy } from "../ai/copy.js";

export interface GenerateDeepSeekCopyOptions {
  apiKey?: string;
  model?: string;
  baseURL?: string;
  persona?: string;
  arquetipoTitulo: string;
  baitTrigger?: string | null;
  baitFamily?: string | null;
  baitSeed?: string | null;
  lastBaitFamily?: string | null;
  slides: PromptSlideItem[];
  fetchFn?: typeof fetch;
  temperature?: number;
}

export async function generateDeepSeekCopy({
  apiKey = process.env.DEEPSEEK_API_KEY || "",
  model = process.env.DEEPSEEK_MODEL || "deepseek-chat",
  baseURL = process.env.DEEPSEEK_BASE_URL || "https://api.deepseek.com",
  persona = "",
  arquetipoTitulo,
  baitTrigger,
  baitFamily,
  baitSeed,
  lastBaitFamily,
  slides,
  fetchFn = globalThis.fetch,
  temperature = 0.85,
}: GenerateDeepSeekCopyOptions): Promise<GeneratedCarouselCopy> {
  const adapter = createDeepSeekAdapter({
    apiKey,
    model,
    baseURL,
    fetchFn,
  });

  if (adapter.configurationError()) {
    throw new Error(
      "DEEPSEEK_API_KEY ausente. Adicione DEEPSEEK_API_KEY ao .env ou passe como parâmetro."
    );
  }

  const request = buildCopyRequest({
    persona,
    arquetipoTitulo,
    baitTrigger,
    baitFamily,
    baitSeed,
    lastBaitFamily,
    slides,
  });

  return adapter.generateJson({ ...request, temperature });
}
