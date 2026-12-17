import {
  buildCopyRequest,
  generateCarouselCopy,
  resolvePinnedProvider,
  type GenerateCarouselCopyOptions,
  type GeneratedCarouselCopy,
  type GeneratedSlideCopy,
} from "../ai/copy.js";
import { resolveProviderOrder } from "../ai/order.js";
import { createGeminiAdapter } from "../ai/providers/gemini.js";
import type { AIProvider } from "../ai/types.js";

export {
  generateCarouselCopy,
  type GenerateCarouselCopyOptions,
  type GeneratedCarouselCopy,
  type GeneratedSlideCopy,
};
export { parseJson, toGeminiSchema } from "../ai/providers/gemini.js";
export type { AIProvider } from "../ai/types.js";
export type { SchemaDefinition } from "../ai/types.js";

export function resolveAIProvider(options?: {
  provider?: AIProvider;
  model?: string;
  apiKey?: string;
}): AIProvider {
  return resolvePinnedProvider(options) ?? resolveProviderOrder()[0];
}

export async function generateGeminiCopy({
  apiKey = process.env.GEMINI_API_KEY || "",
  model = process.env.GEMINI_MODEL || "gemini-2.5-flash",
  persona = "",
  arquetipoTitulo,
  baitTrigger,
  baitFamily,
  baitSeed,
  lastBaitFamily,
  slides,
}: GenerateCarouselCopyOptions): Promise<GeneratedCarouselCopy> {
  const adapter = createGeminiAdapter({ apiKey, model });

  if (adapter.configurationError()) {
    throw new Error("GEMINI_API_KEY ausente");
  }

  return adapter.generateJson(
    buildCopyRequest({
      persona,
      arquetipoTitulo,
      baitTrigger,
      baitFamily,
      baitSeed,
      lastBaitFamily,
      slides,
    })
  );
}
