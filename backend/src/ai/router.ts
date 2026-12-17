import type {
  AIAdapter,
  AIAttempt,
  AICapability,
  AIProvider,
} from "./types.js";

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export class AIProvidersExhaustedError extends Error {
  readonly capability: AICapability;
  readonly attempts: AIAttempt[];

  constructor(capability: AICapability, attempts: AIAttempt[]) {
    const details = attempts
      .map((attempt) => `${attempt.provider}: ${errorMessage(attempt.error)}`)
      .join("; ");
    const message = details
      ? `Falha em todos os provedores para ${capability}: ${details}`
      : `Nenhum provedor de IA disponível com a capacidade ${capability}`;
    super(message);
    this.name = "AIProvidersExhaustedError";
    this.capability = capability;
    this.attempts = attempts;
  }
}

export interface RunWithFallbackOptions<T> {
  capability: AICapability;
  adapters: AIAdapter[];
  invoke: (adapter: AIAdapter) => Promise<T>;
  logger?: (message: string) => void;
}

export interface RunWithFallbackResult<T> {
  value: T;
  provider: AIProvider;
}

export async function runWithFallback<T>({
  capability,
  adapters,
  invoke,
  logger = console.warn,
}: RunWithFallbackOptions<T>): Promise<RunWithFallbackResult<T>> {
  const attempts: AIAttempt[] = [];

  for (const adapter of adapters) {
    if (!adapter.capabilities.includes(capability)) {
      continue;
    }

    const configError = adapter.configurationError();
    if (configError) {
      attempts.push({ provider: adapter.name, error: new Error(configError) });
      continue;
    }

    try {
      const value = await invoke(adapter);
      return { value, provider: adapter.name };
    } catch (error) {
      attempts.push({ provider: adapter.name, error });
      logger(
        `[ai] provedor ${adapter.name} falhou (${capability}): ${errorMessage(error)}`
      );
    }
  }

  throw new AIProvidersExhaustedError(capability, attempts);
}
