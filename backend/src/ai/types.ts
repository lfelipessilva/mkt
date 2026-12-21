export type AIProvider = "deepseek" | "gemini" | "opencode";

export type AICapability = "text" | "vision";

export interface SchemaDefinition {
  type: string;
  properties?: Record<string, SchemaDefinition>;
  items?: SchemaDefinition;
  required?: string[];
}

export interface AIGenerateJsonRequest<T> {
  system: string;
  prompt: string;
  responseSchema?: SchemaDefinition;
  temperature?: number;
  validate: (raw: string) => T;
}

export interface AIDescribeImageRequest {
  image: { buffer: Buffer; mimeType: string };
  prompt: string;
  validate?: (raw: string) => string;
}

export interface AIAdapter {
  readonly name: AIProvider;
  readonly capabilities: readonly AICapability[];
  configurationError(): string | null;
  generateJson<T>(request: AIGenerateJsonRequest<T>): Promise<T>;
  describeImage(request: AIDescribeImageRequest): Promise<string>;
}

export interface AIAttempt {
  provider: AIProvider;
  error: unknown;
}
