import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createOpenCodeAdapter } from "../../src/ai/providers/opencode.js";
import { createDefaultAdapters } from "../../src/ai/copy.js";
import { resolveProviderOrder } from "../../src/ai/order.js";
import {
  generateImageName,
  getVisionConfiguration,
  hasConfiguredVisionProvider,
} from "../../src/ai/imageNaming.js";
import { generateCarouselCopy } from "../../src/ai/copy.js";
import type { PromptSlideItem } from "../../src/pipeline/prompts.js";

const slides: PromptSlideItem[] = [
  { filename: "capa.jpg" },
  { filename: "foto1.jpg" },
];

const validPayload = {
  tema_escolhido: "poupar no mercado",
  slides: [
    { numero: 1, imagem_ref: "capa.jpg", texto: "como economizar no mês" },
    { numero: 2, imagem_ref: "foto1.jpg", texto: "1 - compre itens da estação" },
  ],
  legenda_tiktok: "dicas práticas pro dia a dia #economia #dicas #compras",
};

function completionResponse(content: string, status = 200): Response {
  return new Response(JSON.stringify({ choices: [{ message: { content } }] }), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

async function withEnv<T>(
  patch: Record<string, string | undefined>,
  fn: () => Promise<T> | T
): Promise<T> {
  const previous = new Map<string, string | undefined>();
  for (const key of Object.keys(patch)) {
    previous.set(key, process.env[key]);
    const value = patch[key];
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }

  try {
    return await fn();
  } finally {
    for (const [key, value] of previous) {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
  }
}

async function withFetch<T>(
  fetchFn: typeof fetch,
  fn: () => Promise<T> | T
): Promise<T> {
  const original = globalThis.fetch;
  globalThis.fetch = fetchFn;
  try {
    return await fn();
  } finally {
    globalThis.fetch = original;
  }
}

const baseImageOptions = {
  buffer: Buffer.from("fake-image"),
  mimeType: "image/jpg",
  scope: "single_man",
  category: "cover",
  originalFilename: "minha foto.jpg",
};

describe("ai: OpenCode Go provider", () => {
  it("resolveProviderOrder aceita opencode na lista e no legado AI_PROVIDER", () => {
    assert.deepEqual(
      resolveProviderOrder({ AI_PROVIDER_ORDER: "opencode,gemini" }),
      ["opencode", "gemini"]
    );
    assert.deepEqual(resolveProviderOrder({ AI_PROVIDER: "opencode" }), [
      "opencode",
      "deepseek",
      "gemini",
    ]);
  });

  it("createDefaultAdapters monta adaptador opencode com env e visão no modelo de texto", async () => {
    const requests: Array<{ url: string; auth?: string; body: any }> = [];
    const fetchFn = (async (
      url: string | URL | Request,
      init?: RequestInit
    ) => {
      requests.push({
        url: String(url),
        auth: (init?.headers as Record<string, string>).Authorization,
        body: JSON.parse(String(init?.body)),
      });
      return completionResponse(JSON.stringify(validPayload));
    }) as unknown as typeof fetch;

    await withFetch(fetchFn, async () => {
      const adapters = createDefaultAdapters({
        AI_PROVIDER_ORDER: "opencode",
        OPENCODE_API_KEY: "oc_sk_env",
        OPENCODE_MODEL: "glm-5.3-flash",
      });

      assert.equal(adapters.length, 1);
      assert.equal(adapters[0].name, "opencode");
      assert.equal(adapters[0].configurationError(), null);
      assert.deepEqual(adapters[0].capabilities, ["text", "vision"]);

      const generated = await adapters[0].generateJson<unknown>({
        system: "s",
        prompt: "p",
        validate: (raw) => JSON.parse(raw),
      });
      assert.deepEqual(generated, validPayload);

      await adapters[0].describeImage({
        image: { buffer: Buffer.from("x"), mimeType: "image/png" },
        prompt: "descreva",
      });
    });

    assert.equal(requests.length, 2);
    assert.equal(
      requests[0].url,
      "https://opencode.ai/inference/go/openai/v1/chat/completions"
    );
    assert.equal(requests[0].auth, "Bearer oc_sk_env");
    assert.equal(requests[0].body.model, "glm-5.3-flash");
    assert.equal(requests[1].url, requests[0].url);
    assert.equal(requests[1].body.model, "glm-5.3-flash");
  });

  it("createDefaultAdapters respeita OPENCODE_BASE_URL e OPENCODE_VISION_MODEL", async () => {
    const requests: Array<{ url: string; body: any }> = [];
    const fetchFn = (async (
      url: string | URL | Request,
      init?: RequestInit
    ) => {
      requests.push({
        url: String(url),
        body: JSON.parse(String(init?.body)),
      });
      return completionResponse(JSON.stringify(validPayload));
    }) as unknown as typeof fetch;

    await withFetch(fetchFn, async () => {
      const adapters = createDefaultAdapters({
        AI_PROVIDER_ORDER: "opencode",
        OPENCODE_API_KEY: "oc_sk_env",
        OPENCODE_MODEL: "deepseek-v4.1-flash",
        OPENCODE_VISION_MODEL: "kimi-k3",
        OPENCODE_BASE_URL: "https://env.example/v1/",
      });

      await adapters[0].describeImage({
        image: { buffer: Buffer.from("x"), mimeType: "image/png" },
        prompt: "descreva",
      });
    });

    assert.equal(requests.length, 1);
    assert.equal(requests[0].url, "https://env.example/v1/chat/completions");
    assert.equal(requests[0].body.model, "kimi-k3");
  });

  it("pin provider=opencode instancia adaptador mesmo com AI_PROVIDER_ORDER=gemini", async () => {
    let captured:
      | { url?: string; auth?: string; model?: string }
      | undefined;

    const fetchFn = (async (
      url: string | URL | Request,
      init?: RequestInit
    ) => {
      captured = {
        url: String(url),
        auth: (init?.headers as Record<string, string>).Authorization,
        model: JSON.parse(String(init?.body)).model,
      };
      return completionResponse(JSON.stringify(validPayload));
    }) as unknown as typeof fetch;

    const result = await withEnv(
      {
        AI_PROVIDER_ORDER: "gemini",
        OPENCODE_API_KEY: undefined,
        OPENCODE_MODEL: undefined,
        OPENCODE_BASE_URL: undefined,
      },
      () =>
        withFetch(fetchFn, () =>
          generateCarouselCopy({
            provider: "opencode",
            opencodeApiKey: "pin-key",
            opencodeModel: "glm-5.3-flash",
            arquetipoTitulo: "Poupar dinheiro",
            slides,
          })
        )
    );

    assert.deepEqual(result, validPayload);
    assert.equal(
      captured?.url,
      "https://opencode.ai/inference/go/openai/v1/chat/completions"
    );
    assert.equal(captured?.auth, "Bearer pin-key");
    assert.equal(captured?.model, "glm-5.3-flash");
  });

  it("ordem opencode,gemini usa OpenCode para copy e cai pro Gemini se o OpenCode falhar", async () => {
    let opencodeCalls = 0;
    const fetchFn = (async () => {
      opencodeCalls++;
      return completionResponse(
        JSON.stringify({ error: { message: "unauthorized" } }),
        401
      );
    }) as unknown as typeof fetch;

    const result = await withEnv(
      {
        AI_PROVIDER_ORDER: "opencode,gemini",
        AI_PROVIDER: undefined,
        OPENCODE_API_KEY: "oc_sk_env",
        OPENCODE_MODEL: "deepseek-v4.1-flash",
        GEMINI_API_KEY: "gemini-key",
      },
      () =>
        withFetch(fetchFn, async () => {
          const { createGeminiAdapter } = await import(
            "../../src/ai/providers/gemini.js"
          );
          const result = await generateCarouselCopy({
            arquetipoTitulo: "Poupar dinheiro",
            slides,
            adapters: [
              createOpenCodeAdapter({
                apiKey: "oc_sk_env",
                sleepFn: async () => {},
                fetchFn,
              }),
              createGeminiAdapter({
                apiKey: "gemini-key",
                sleepFn: async () => {},
                modelClient: {
                  async generateContent() {
                    return {
                      response: {
                        text: () => JSON.stringify(validPayload),
                      },
                    };
                  },
                },
              }),
            ],
          });
          return result;
        })
    );

    assert.equal(opencodeCalls, 2);
    assert.deepEqual(result, validPayload);
  });

  it("generateImageName usa visão do OpenCode quando configurado no env", async () => {
    let body: any;
    const fetchFn = (async (
      _url: string | URL | Request,
      init?: RequestInit
    ) => {
      body = JSON.parse(String(init?.body));
      return completionResponse("homem_selfie_elevador");
    }) as unknown as typeof fetch;

    const result = await withEnv(
      {
        AI_PROVIDER_ORDER: "opencode",
        AI_PROVIDER: undefined,
        OPENCODE_API_KEY: "oc_sk_env",
        OPENCODE_MODEL: "deepseek-v4.1-flash",
        GEMINI_API_KEY: undefined,
        DEEPSEEK_API_KEY: undefined,
        DEEPSEEK_VISION_MODEL: undefined,
      },
      () =>
        withFetch(fetchFn, () => generateImageName(baseImageOptions))
    );

    assert.deepEqual(result, {
      slug: "homem_selfie_elevador",
      usedAI: true,
    });
    assert.equal(body.model, "deepseek-v4.1-flash");
    assert.equal(body.messages[0].content[1].type, "image_url");
  });

  it("pré-check de visão considera OpenCode e nomeia OPENCODE_API_KEY quando ausente", () => {
    const withoutKey = {
      AI_PROVIDER_ORDER: "opencode",
      OPENCODE_API_KEY: undefined,
    };
    const config = getVisionConfiguration({ env: withoutKey });
    assert.equal(config.available, false);
    assert.deepEqual(config.missing, ["OPENCODE_API_KEY"]);
    assert.equal(hasConfiguredVisionProvider("", false, withoutKey), false);
    assert.equal(
      hasConfiguredVisionProvider("", false, {
        AI_PROVIDER_ORDER: "opencode",
        OPENCODE_API_KEY: "oc_sk_env",
      }),
      true
    );
  });
});
