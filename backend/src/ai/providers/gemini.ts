import {
  GoogleGenerativeAI,
  SchemaType,
  type ResponseSchema,
} from "@google/generative-ai";
import type {
  AIAdapter,
  AICapability,
  AIDescribeImageRequest,
  AIGenerateJsonRequest,
  SchemaDefinition,
} from "../types.js";

export interface ImageNameModel {
  generateContent(
    parts: unknown[] | string
  ): Promise<{ response: { text(): string } }>;
}

export interface GeminiAdapterOptions {
  apiKey?: string;
  model?: string;
  visionModel?: string;
  modelClient?: ImageNameModel;
  sleepFn?: (ms: number) => Promise<void>;
}

const DEFAULT_MODEL = "gemini-2.5-flash";
const MAX_ATTEMPTS = 6;

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function normalizeMimeType(mimeType: string): string {
  return mimeType === "image/jpg" ? "image/jpeg" : mimeType;
}

function isRetriableError(error: any): boolean {
  const status = error?.status;
  return status === 500 || status === 503 || status === 429;
}

export function toGeminiSchema(schema: SchemaDefinition): ResponseSchema {
  if (schema.type === "object") {
    const properties: Record<string, ResponseSchema> = {};
    for (const [k, v] of Object.entries(schema.properties || {})) {
      properties[k] = toGeminiSchema(v);
    }
    return {
      type: SchemaType.OBJECT,
      properties,
      required: schema.required,
    };
  }
  if (schema.type === "array") {
    return {
      type: SchemaType.ARRAY,
      items: schema.items
        ? toGeminiSchema(schema.items)
        : { type: SchemaType.STRING },
    };
  }
  if (schema.type === "integer") return { type: SchemaType.INTEGER };
  return { type: SchemaType.STRING };
}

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

async function withRetries<T>(
  operation: () => Promise<T>,
  sleepFn: (ms: number) => Promise<void>
): Promise<T> {
  let lastError: unknown;

  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    try {
      return await operation();
    } catch (error: any) {
      lastError = error;
      const retriable = isRetriableError(error);

      if (attempt < MAX_ATTEMPTS - 1 && (retriable || attempt === 0)) {
        const waitMs = retriable ? 3000 * (attempt + 1) : 500;
        await sleepFn(waitMs);
        continue;
      }

      if (!retriable && attempt > 0) {
        throw lastError;
      }
    }
  }

  throw lastError;
}

export function createGeminiAdapter(
  options: GeminiAdapterOptions = {}
): AIAdapter {
  const apiKey = (
    options.apiKey !== undefined
      ? options.apiKey
      : process.env.GEMINI_API_KEY ?? ""
  ).trim();
  const model = options.model || process.env.GEMINI_MODEL || DEFAULT_MODEL;
  const visionModel =
    options.visionModel ||
    process.env.GEMINI_VISION_MODEL ||
    options.model ||
    process.env.GEMINI_MODEL ||
    DEFAULT_MODEL;
  const modelClient = options.modelClient;
  const sleepFn = options.sleepFn ?? defaultSleep;

  const capabilities: readonly AICapability[] = ["text", "vision"];

  function requireApiKey(): void {
    if (!apiKey && !modelClient) {
      throw new Error("GEMINI_API_KEY ausente");
    }
  }

  return {
    name: "gemini",
    capabilities,

    configurationError() {
      return modelClient || apiKey ? null : "GEMINI_API_KEY ausente";
    },

    async generateJson<T>(request: AIGenerateJsonRequest<T>): Promise<T> {
      requireApiKey();

      const generativeModel = modelClient
        ? modelClient
        : new GoogleGenerativeAI(apiKey).getGenerativeModel({
            model,
            systemInstruction: request.system,
            generationConfig: {
              responseMimeType: "application/json",
              responseSchema: request.responseSchema
                ? toGeminiSchema(request.responseSchema)
                : undefined,
              temperature: request.temperature ?? 0.85,
            },
          });

      return withRetries(async () => {
        const result = await generativeModel.generateContent(request.prompt);
        const text = result.response.text();
        return request.validate(text);
      }, sleepFn);
    },

    async describeImage(request: AIDescribeImageRequest): Promise<string> {
      requireApiKey();

      const visionClient = modelClient
        ? modelClient
        : new GoogleGenerativeAI(apiKey).getGenerativeModel({ model: visionModel });

      const mimeType = normalizeMimeType(request.image.mimeType);
      const parts = [
        {
          inlineData: {
            data: request.image.buffer.toString("base64"),
            mimeType,
          },
        },
        { text: request.prompt },
      ];

      return withRetries(async () => {
        const result = await visionClient.generateContent(parts);
        const text = result.response.text();
        return request.validate ? request.validate(text) : text;
      }, sleepFn);
    },
  };
}
