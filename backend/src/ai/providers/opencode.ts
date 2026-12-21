import { randomUUID } from "node:crypto";
import type {
  AIAdapter,
  AICapability,
  AIDescribeImageRequest,
  AIGenerateJsonRequest,
} from "../types.js";

export interface OpenCodeAdapterOptions {
  apiKey?: string;
  model?: string;
  visionModel?: string;
  baseURL?: string;
  sessionId?: string;
  userAgent?: string;
  fetchFn?: typeof fetch;
  sleepFn?: (ms: number) => Promise<void>;
}

const DEFAULT_BASE_URL = "https://opencode.ai/inference/go/openai/v1";
const DEFAULT_MODEL = "deepseek-v4.1-flash";
const DEFAULT_USER_AGENT = "listo-marketing/1.0";
const MAX_ATTEMPTS = 5;

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function normalizeMimeType(mimeType: string): string {
  return mimeType === "image/jpg" ? "image/jpeg" : mimeType;
}

function isRetriableError(error: any): boolean {
  const status = error?.status;
  return (
    status === 429 ||
    status === 500 ||
    status === 502 ||
    status === 503 ||
    status === 504 ||
    error?.name === "TimeoutError" ||
    error?.name === "AbortError"
  );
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
        const waitMs = retriable ? 2000 * (attempt + 1) : 500;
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

export function createOpenCodeAdapter(
  options: OpenCodeAdapterOptions = {}
): AIAdapter {
  const apiKey = (
    options.apiKey !== undefined
      ? options.apiKey
      : process.env.OPENCODE_API_KEY ?? ""
  ).trim();
  const model =
    options.model || process.env.OPENCODE_MODEL || DEFAULT_MODEL;
  const visionModel =
    options.visionModel !== undefined
      ? options.visionModel.trim() || undefined
      : (process.env.OPENCODE_VISION_MODEL ?? "").trim() || model;
  const baseURL =
    options.baseURL || process.env.OPENCODE_BASE_URL || DEFAULT_BASE_URL;
  const sessionId = options.sessionId || randomUUID();
  const userAgent = options.userAgent || DEFAULT_USER_AGENT;
  const fetchFn = options.fetchFn ?? globalThis.fetch;
  const sleepFn = options.sleepFn ?? defaultSleep;

  const capabilities: readonly AICapability[] = visionModel
    ? ["text", "vision"]
    : ["text"];

  function requireApiKey(): void {
    if (!apiKey) {
      throw new Error("OPENCODE_API_KEY ausente");
    }
  }

  async function postCompletion(body: Record<string, unknown>): Promise<string> {
    const endpoint = `${baseURL.replace(/\/+$/, "")}/chat/completions`;

    const response = await fetchFn(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
        "User-Agent": userAgent,
        "x-opencode-session": sessionId,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(60000),
    });

    if (!response.ok) {
      const errorText = await response.text();
      let errorMessage = errorText;
      try {
        const parsed = JSON.parse(errorText);
        errorMessage = parsed?.error?.message || errorText;
      } catch {
        // keep errorText
      }

      const err: any = new Error(
        `[OpenCode Error]: Error fetching from ${endpoint}: [${response.status} ${response.statusText}] ${errorMessage}`
      );
      err.status = response.status;
      throw err;
    }

    const json: any = await response.json();
    const content = json?.choices?.[0]?.message?.content;
    if (!content || typeof content !== "string") {
      throw new Error(
        "OpenCode retornou resposta vazia ou sem choices[0].message.content"
      );
    }
    return content;
  }

  return {
    name: "opencode",
    capabilities,

    configurationError() {
      return apiKey ? null : "OPENCODE_API_KEY ausente";
    },

    async generateJson<T>(request: AIGenerateJsonRequest<T>): Promise<T> {
      requireApiKey();

      const body = {
        model,
        messages: [
          { role: "system", content: request.system },
          { role: "user", content: request.prompt },
        ],
        response_format: { type: "json_object" },
        temperature: request.temperature ?? 0.85,
      };

      return withRetries(async () => {
        const content = await postCompletion(body);
        return request.validate(content);
      }, sleepFn);
    },

    async describeImage(request: AIDescribeImageRequest): Promise<string> {
      requireApiKey();

      if (!visionModel) {
        throw new Error(
          "OpenCode vision não configurado: defina OPENCODE_VISION_MODEL"
        );
      }

      const mimeType = normalizeMimeType(request.image.mimeType);
      const body = {
        model: visionModel,
        messages: [
          {
            role: "user",
            content: [
              { type: "text", text: request.prompt },
              {
                type: "image_url",
                image_url: {
                  url: `data:${mimeType};base64,${request.image.buffer.toString("base64")}`,
                },
              },
            ],
          },
        ],
      };

      return withRetries(async () => {
        const text = await postCompletion(body);
        return request.validate ? request.validate(text) : text;
      }, sleepFn);
    },
  };
}
