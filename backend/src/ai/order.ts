import type { AIProvider } from "./types.js";

export const DEFAULT_PROVIDER_ORDER: readonly AIProvider[] = [
  "deepseek",
  "gemini",
];

function isProvider(value: string): value is AIProvider {
  return value === "deepseek" || value === "gemini" || value === "opencode";
}

export function resolveProviderOrder(
  env: Record<string, string | undefined> = process.env
): AIProvider[] {
  const rawOrder = env.AI_PROVIDER_ORDER;
  if (rawOrder !== undefined) {
    const order: AIProvider[] = [];
    for (const item of rawOrder.split(",")) {
      const normalized = item.trim().toLowerCase();
      if (isProvider(normalized) && !order.includes(normalized)) {
        order.push(normalized);
      }
    }
    if (order.length > 0) {
      return order;
    }
  }

  const legacy = (env.AI_PROVIDER || "").trim().toLowerCase();
  if (legacy === "opencode") return ["opencode", "deepseek", "gemini"];
  if (legacy === "gemini") return ["gemini", "deepseek"];
  if (legacy === "deepseek") return ["deepseek", "gemini"];

  return [...DEFAULT_PROVIDER_ORDER];
}
