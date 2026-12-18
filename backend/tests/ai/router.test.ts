import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  AIProvidersExhaustedError,
  runWithFallback,
} from "../../src/ai/router.js";
import { resolveProviderOrder } from "../../src/ai/order.js";
import type {
  AIAdapter,
  AICapability,
  AIDescribeImageRequest,
  AIGenerateJsonRequest,
  AIProvider,
} from "../../src/ai/types.js";

interface FakeAdapterOptions {
  name: AIProvider;
  capabilities?: readonly AICapability[];
  configError?: string | null;
  generate?: () => Promise<any>;
  describe?: () => Promise<string>;
}

function fakeAdapter({
  name,
  capabilities = ["text", "vision"],
  configError = null,
  generate = async () => "ok",
  describe = async () => "slug",
}: FakeAdapterOptions): AIAdapter & { calls: { generateJson: number; describeImage: number } } {
  const calls = { generateJson: 0, describeImage: 0 };
  return {
    name,
    capabilities,
    calls,
    configurationError() {
      return configError;
    },
    async generateJson<T>(_request: AIGenerateJsonRequest<T>): Promise<T> {
      calls.generateJson++;
      return generate();
    },
    async describeImage(_request: AIDescribeImageRequest): Promise<string> {
      calls.describeImage++;
      return describe();
    },
  };
}

const invokeText = (adapter: AIAdapter) =>
  adapter.generateJson<string>({
    system: "s",
    prompt: "p",
    validate: (raw) => raw,
  });

describe("ai: runWithFallback", () => {
  it("executa na ordem e retorna o primeiro sucesso com provedor", async () => {
    const a = fakeAdapter({ name: "deepseek", generate: async () => "a" });
    const b = fakeAdapter({ name: "gemini", generate: async () => "b" });

    const result = await runWithFallback({
      capability: "text",
      adapters: [a, b],
      invoke: invokeText,
    });

    assert.deepEqual(result, { value: "a", provider: "deepseek" });
    assert.equal(a.calls.generateJson, 1);
    assert.equal(b.calls.generateJson, 0);
  });

  it("pula adaptador sem a capacidade pedida sem invocar", async () => {
    const a = fakeAdapter({ name: "deepseek", capabilities: ["text"] });
    const b = fakeAdapter({ name: "gemini", capabilities: ["vision"] });
    const seen: AIProvider[] = [];

    const result = await runWithFallback({
      capability: "vision",
      adapters: [a, b],
      invoke: async (adapter) => {
        seen.push(adapter.name);
        return adapter.describeImage({
          image: { buffer: Buffer.from("x"), mimeType: "image/jpeg" },
          prompt: "p",
        });
      },
    });

    assert.deepEqual(seen, ["gemini"]);
    assert.deepEqual(result, { value: "slug", provider: "gemini" });
    assert.equal(a.calls.describeImage, 0);
    assert.equal(b.calls.describeImage, 1);
  });

  it("registra provedor sem chave e tenta o próximo", async () => {
    const a = fakeAdapter({
      name: "deepseek",
      configError: "DEEPSEEK_API_KEY ausente",
    });
    const b = fakeAdapter({ name: "gemini", generate: async () => "b" });

    const result = await runWithFallback({
      capability: "text",
      adapters: [a, b],
      invoke: invokeText,
    });

    assert.deepEqual(result, { value: "b", provider: "gemini" });
    assert.equal(a.calls.generateJson, 0);
    assert.equal(b.calls.generateJson, 1);
  });

  it("cai pro próximo quando invoke falha e loga via logger", async () => {
    const logged: string[] = [];
    const a = fakeAdapter({
      name: "deepseek",
      generate: async () => {
        throw new Error("boom");
      },
    });
    const b = fakeAdapter({ name: "gemini", generate: async () => "b" });

    const result = await runWithFallback({
      capability: "text",
      adapters: [a, b],
      invoke: invokeText,
      logger: (message) => logged.push(message),
    });

    assert.deepEqual(result, { value: "b", provider: "gemini" });
    assert.equal(logged.length, 1);
    assert.match(logged[0], /deepseek/);
    assert.match(logged[0], /boom/);
  });

  it("lança AIProvidersExhaustedError com todos os motivos", async () => {
    const logged: string[] = [];
    const a = fakeAdapter({
      name: "deepseek",
      generate: async () => {
        throw new Error("boom");
      },
    });
    const b = fakeAdapter({
      name: "gemini",
      generate: async () => {
        throw new Error("down");
      },
    });

    let err: unknown;
    try {
      await runWithFallback({
        capability: "text",
        adapters: [a, b],
        invoke: invokeText,
        logger: (message) => logged.push(message),
      });
    } catch (e) {
      err = e;
    }

    assert.ok(err instanceof AIProvidersExhaustedError);
    assert.equal(err.capability, "text");
    assert.equal(err.attempts.length, 2);
    assert.match(err.message, /deepseek: boom/);
    assert.match(err.message, /gemini: down/);
    assert.match(err.message, /text/);
  });

  it("erro claro quando nenhum adaptador tem a capacidade", async () => {
    const a = fakeAdapter({ name: "deepseek", capabilities: ["text"] });
    const b = fakeAdapter({ name: "gemini", capabilities: ["text"] });

    let err: unknown;
    try {
      await runWithFallback({
        capability: "vision",
        adapters: [a, b],
        invoke: async (adapter) =>
          adapter.describeImage({
            image: { buffer: Buffer.from("x"), mimeType: "image/jpeg" },
            prompt: "p",
          }),
      });
    } catch (e) {
      err = e;
    }

    assert.ok(err instanceof AIProvidersExhaustedError);
    assert.equal(err.capability, "vision");
    assert.equal(err.attempts.length, 0);
    assert.match(err.message, /vision/);
  });
});

describe("ai: resolveProviderOrder", () => {
  it("usa o padrão deepseek,gemini sem env", () => {
    assert.deepEqual(resolveProviderOrder({}), ["deepseek", "gemini"]);
  });

  it("respeita AI_PROVIDER_ORDER", () => {
    assert.deepEqual(
      resolveProviderOrder({ AI_PROVIDER_ORDER: "gemini,deepseek" }),
      ["gemini", "deepseek"]
    );
  });

  it("normaliza espaços, maiúsculas, itens inválidos e duplicados", () => {
    assert.deepEqual(
      resolveProviderOrder({ AI_PROVIDER_ORDER: " GEMINI, foo ,gemini,deepseek " }),
      ["gemini", "deepseek"]
    );
  });

  it("cai pro legado AI_PROVIDER quando AI_PROVIDER_ORDER está ausente", () => {
    assert.deepEqual(resolveProviderOrder({ AI_PROVIDER: "gemini" }), [
      "gemini",
      "deepseek",
    ]);
  });

  it("AI_PROVIDER_ORDER tem precedência sobre AI_PROVIDER", () => {
    assert.deepEqual(
      resolveProviderOrder({
        AI_PROVIDER: "deepseek",
        AI_PROVIDER_ORDER: "gemini,deepseek",
      }),
      ["gemini", "deepseek"]
    );
  });

  it("cai pro padrão quando AI_PROVIDER_ORDER não sobra válido", () => {
    assert.deepEqual(resolveProviderOrder({ AI_PROVIDER_ORDER: "foo" }), [
      "deepseek",
      "gemini",
    ]);
  });
});
