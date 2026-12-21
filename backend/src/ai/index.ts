import { generateCarouselCopy } from "./copy.js";
import {
  fallbackImageSlug,
  generateImageName,
  getVisionConfiguration,
  hasConfiguredVisionProvider,
  toImageSlug,
  buildImageNamePrompt,
} from "./imageNaming.js";

/**
 * Single entry point for AI tasks. Callers ask for the task (carousel copy,
 * image naming, vision availability) and never choose providers or adapters.
 */
export const ai = {
  generateCarouselCopy,
  generateImageName,
  getVisionConfiguration,
  hasConfiguredVisionProvider,
  fallbackImageSlug,
  toImageSlug,
  buildImageNamePrompt,
} as const;

export {
  generateCarouselCopy,
  buildCopyRequest,
  createDefaultAdapters,
  resolvePinnedProvider,
  type GeneratedCarouselCopy,
  type GeneratedSlideCopy,
  type GenerateCarouselCopyOptions,
  type AIAdapterOverrides,
  type AIPinOptions,
} from "./copy.js";

export {
  generateImageName,
  getVisionConfiguration,
  hasConfiguredVisionProvider,
  fallbackImageSlug,
  toImageSlug,
  buildImageNamePrompt,
  type GeneratedImageName,
  type GenerateImageNameOptions,
  type ImageNameModel,
  type VisionConfiguration,
  type VisionConfigurationOptions,
} from "./imageNaming.js";

export type {
  AIAdapter,
  AIAttempt,
  AICapability,
  AIDescribeImageRequest,
  AIGenerateJsonRequest,
  AIProvider,
  SchemaDefinition,
} from "./types.js";

export type { AIEnv, AITextOptions } from "./runtime.js";
export * from "./order.js";
export * from "./router.js";
export {
  createDeepSeekAdapter,
  type DeepSeekAdapterOptions,
} from "./providers/deepseek.js";
export {
  createGeminiAdapter,
  parseJson,
  toGeminiSchema,
  type GeminiAdapterOptions,
} from "./providers/gemini.js";
export {
  createOpenCodeAdapter,
  type OpenCodeAdapterOptions,
} from "./providers/opencode.js";
