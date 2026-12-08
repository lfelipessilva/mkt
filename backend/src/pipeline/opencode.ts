/**
 * Single OpenCode Console client used by every AI path in the app.
 *
 * The Console exposes an OpenAI-compatible Chat Completions API, so the same
 * client serves both text (carousel copy) and multimodal (media naming) calls.
 * Never point this at a "-free" model: free-tier models only work inside the
 * OpenCode client, not through the API.
 */

export const OPENCODE_DEFAULT_BASE_URL =
  "https://opencode.ai/inference/openai/v1";
export const OPENCODE_DEFAULT_MODEL = "deepseek-v4.1-flash";
export const OPENCODE_FREE_MODEL = "deepseek-v4.1-flash-free";

export const OPENCODE_DEFAULT_TIMEOUT_MS = 60_000;
export const OPENCODE_DEFAULT_MAX_ATTEMPTS = 5;

const MAX_BACKOFF_MS = 30_000;

export interface OpenCodeConfig {
  apiKey: string;
  baseURL: string;
  model: string;
}

export interface OpenCodeConfigOverrides {
  apiKey?: string;
  baseURL?: string;
  model?: string;
}

export interface OpenCodeTextPart {
  type: "text";
  text: string;
}

export interface OpenCodeImagePart {
  type: "image_url";
  image_url: { url: string };
}

export type OpenCodeContentPart = OpenCodeTextPart | OpenCodeImagePart;

export interface OpenCodeMessage {
  role: "system" | "user" | "assistant";
  content: string | OpenCodeContentPart[];
}

export interface OpenCodeChatOptions {
  messages: OpenCodeMessage[];
  apiKey?: string;
  baseURL?: string;
  model?: string;
  temperature?: number;
  responseFormat?: "json_object";
  timeoutMs?: number;
  maxAttempts?: number;
  fetchFn?: typeof fetch;
  sleepFn?: (ms: number) => Promise<void>;
  env?: NodeJS.ProcessEnv;
}

export interface OpenCodeChatResult {
  content: string;
  model: string;
}

export class OpenCodeError extends Error {
  readonly status?: number;
  readonly retriable: boolean;

  constructor(
    message: string,
    options: { status?: number; retriable?: boolean; cause?: unknown } = {}
  ) {
    super(
      message,
      options.cause === undefined ? undefined : { cause: options.cause }
    );
    this.name = "OpenCodeError";
    this.status = options.status;
    this.retriable = options.retriable ?? false;
  }
}

function firstNonEmpty(
  ...values: Array<string | undefined | null>
): string | undefined {
  for (const value of values) {
    const trimmed = (value ?? "").trim();
    if (trimmed) return trimmed;
  }
  return undefined;
}

function normalizeBaseURL(value: string | undefined): string {
  const base = (value ?? "").trim() || OPENCODE_DEFAULT_BASE_URL;
  return base.replace(/\/+$/, "");
}

/**
 * Reads the OpenCode configuration, giving explicit overrides precedence over
 * the environment. OPENCODE_MODEL and OPENCODE_BASE_URL are optional.
 */
export function resolveOpenCodeConfig(
  overrides: OpenCodeConfigOverrides = {},
  env: NodeJS.ProcessEnv = process.env
): OpenCodeConfig {
  return {
    apiKey: firstNonEmpty(overrides.apiKey, env.OPENCODE_API_KEY) ?? "",
    baseURL: normalizeBaseURL(
      firstNonEmpty(overrides.baseURL, env.OPENCODE_BASE_URL)
    ),
    model:
      firstNonEmpty(overrides.model, env.OPENCODE_MODEL) ??
      OPENCODE_DEFAULT_MODEL,
  };
}

export function assertPaidModel(model: string): void {
  if (model.trim().toLowerCase() === OPENCODE_FREE_MODEL) {
    throw new OpenCodeError(
      `O modelo '${OPENCODE_FREE_MODEL}' não funciona por API: o free tier só roda dentro do cliente OpenCode. Use '${OPENCODE_DEFAULT_MODEL}' (pago) ou outro modelo pago.`,
      { retriable: false }
    );
  }
}

export function normalizeImageMimeType(mimeType: string): string {
  const normalized = (mimeType || "").trim().toLowerCase();
  return normalized === "image/jpg" ? "image/jpeg" : normalized;
}

export const SUPPORTED_IMAGE_MIME_TYPES = [
  "image/jpeg",
  "image/png",
  "image/gif",
  "image/webp",
] as const;

/**
 * Builds an OpenAI-compatible image part with a base64 data URL.
 */
export function imageContentPart(
  buffer: Buffer,
  mimeType: string
): OpenCodeImagePart {
  const mime = normalizeImageMimeType(mimeType);
  if (!(SUPPORTED_IMAGE_MIME_TYPES as readonly string[]).includes(mime)) {
    throw new Error(
      `Formato de imagem não suportado: ${mime || "desconhecido"}. Use JPEG, PNG, GIF ou WebP.`
    );
  }
  return {
    type: "image_url",
    image_url: {
      url: `data:${mime};base64,${buffer.toString("base64")}`,
    },
  };
}

export function backoffMs(attempt: number): number {
  return Math.min(1000 * 2 ** attempt, MAX_BACKOFF_MS);
}

/**
 * Parses a Retry-After header (seconds or HTTP date) into milliseconds.
 */
export function retryAfterMs(
  value: string | null,
  now: number = Date.now()
): number | undefined {
  if (!value) return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;

  const seconds = Number(trimmed);
  if (Number.isFinite(seconds)) {
    return Math.max(0, Math.round(seconds * 1000));
  }

  const date = Date.parse(trimmed);
  if (!Number.isNaN(date)) {
    return Math.max(0, date - now);
  }
  return undefined;
}

function apiErrorMessage(body: string): string {
  const text = body.trim();
  if (!text) return "";
  try {
    const parsed = JSON.parse(text);
    const message = parsed?.error?.message ?? parsed?.message;
    if (typeof message === "string" && message.trim()) return message.trim();
  } catch {
    // Keep the raw body.
  }
  return text.slice(0, 500);
}

async function httpError(
  response: Response,
  endpoint: string,
  body: string
): Promise<OpenCodeError> {
  const status = response.status;
  const retriable = status === 429 || status >= 500;
  const detail = apiErrorMessage(body) || "sem detalhes";
  const hint =
    status === 401
      ? " Verifique OPENCODE_API_KEY."
      : status === 403
        ? " Verifique a permissão da key e se o modelo não é free tier."
        : "";
  return new OpenCodeError(
    `[OpenCode] ${status} ${response.statusText || "HTTP error"} em ${endpoint}: ${detail}.${hint}`,
    { status, retriable }
  );
}

function normalizeError(err: unknown, endpoint: string): OpenCodeError {
  if (err instanceof OpenCodeError) return err;

  const name = (err as { name?: string } | null)?.name;
  if (name === "TimeoutError" || name === "AbortError") {
    return new OpenCodeError(
      `[OpenCode] tempo esgotado ao chamar ${endpoint}`,
      { retriable: true, cause: err }
    );
  }

  const message = err instanceof Error ? err.message : String(err);
  return new OpenCodeError(
    `[OpenCode] falha de rede ao chamar ${endpoint}: ${message}`,
    { retriable: true, cause: err }
  );
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Calls the OpenCode Chat Completions endpoint with a timeout and retries on
 * 429/5xx (honoring Retry-After) plus network timeouts, using exponential
 * backoff. The API key is never included in errors or logs.
 */
export async function openCodeChat(
  options: OpenCodeChatOptions
): Promise<OpenCodeChatResult> {
  const config = resolveOpenCodeConfig(
    {
      apiKey: options.apiKey,
      baseURL: options.baseURL,
      model: options.model,
    },
    options.env
  );

  if (!config.apiKey) {
    throw new OpenCodeError(
      "OPENCODE_API_KEY ausente. Crie uma API key no OpenCode Console (Account → Personal API keys) e configure OPENCODE_API_KEY no .env.",
      { retriable: false }
    );
  }
  assertPaidModel(config.model);

  const endpoint = `${config.baseURL}/chat/completions`;
  const body: Record<string, unknown> = {
    model: config.model,
    messages: options.messages,
  };
  if (options.temperature !== undefined) body.temperature = options.temperature;
  if (options.responseFormat) {
    body.response_format = { type: options.responseFormat };
  }

  const timeoutMs = options.timeoutMs ?? OPENCODE_DEFAULT_TIMEOUT_MS;
  const maxAttempts = Math.max(
    1,
    options.maxAttempts ?? OPENCODE_DEFAULT_MAX_ATTEMPTS
  );
  const fetchFn = options.fetchFn ?? globalThis.fetch;
  const sleep = options.sleepFn ?? defaultSleep;

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    try {
      const response = await fetchFn(endpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${config.apiKey}`,
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      });

      if (!response.ok) {
        const errorBody = await response.text().catch(() => "");
        const error = await httpError(response, endpoint, errorBody);
        if (!error.retriable || attempt === maxAttempts - 1) throw error;

        const waitMs =
          retryAfterMs(response.headers.get("retry-after")) ??
          backoffMs(attempt);
        await sleep(waitMs);
        continue;
      }

      const json = (await response.json()) as {
        model?: string;
        choices?: Array<{ message?: { content?: unknown } }>;
      };
      const content = json?.choices?.[0]?.message?.content;
      if (typeof content !== "string" || !content.trim()) {
        throw new OpenCodeError(
          "OpenCode retornou resposta vazia ou sem choices[0].message.content",
          { retriable: false }
        );
      }

      return { content, model: json.model ?? config.model };
    } catch (err) {
      const error = normalizeError(err, endpoint);
      if (!error.retriable || attempt === maxAttempts - 1) throw error;
      await sleep(backoffMs(attempt));
    }
  }

  throw new OpenCodeError("[OpenCode] request failed", { retriable: false });
}
