import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createDeepSeekAdapter } from "../../src/ai/providers/deepseek.js";
import { createGeminiAdapter } from "../../src/ai/providers/gemini.js";
import { AIProvidersExhaustedError } from "../../src/ai/router.js";
import {
  buildCopyRequest,
  createDefaultAdapters,
  generateCarouselCopy,
} from "../../src/ai/copy.js";
import {
  generateGeminiCopy,
  resolveAIProvider,
} from "../../src/pipeline/gemini.js";
import {
  SYSTEM_INSTRUCTION,
  type PromptSlideItem,
} from "../../src/pipeline/prompts.js";

const slides: PromptSlideItem[] = [
  { filename: "capa.jpg" },
  { filename: "foto1.jpg" },
  { filename: "listo_app.jpg", isListo: true },
];

const validPayload = {
  tema_escolhido: "poupar no mercado",
  slides: [
    { numero: 1, imagem_ref: "capa.jpg", texto: "como economizar no mês" },
    { numero: 2, imagem_ref: "foto1.jpg", texto: "1 - compre itens da estação" },
    {
      numero: 3,
      imagem_ref: "listo_app.jpg",
      texto: "2 - anote tudo em um app de lista",
    },
  ],
  legenda_tiktok: "dicas práticas pro dia a dia #economia #dicas #compras",
};

function deepSeekResponse(content: string, status = 200): Response {
  return new Response(
    JSON.stringify({ choices: [{ message: { content } }] }),
    { status, headers: { "Content-Type": "application/json" } }
  );
}

function geminiOk(payload: unknown, counter: { calls: number }) {
  return createGeminiAdapter({
    apiKey: "k",
    sleepFn: async () => {},
    modelClient: {
      async generateContent() {
        counter.calls++;
        return { response: { text: () => JSON.stringify(payload) } };
      },
    },
  });
}

function deepSeekFails(
  status: number,
  counter: { calls: number },
  message = "unauthorized"
) {
  return createDeepSeekAdapter({
    apiKey: "k",
    sleepFn: async () => {},
    fetchFn: (async () => {
      counter.calls++;
      return new Response(JSON.stringify({ error: { message } }), {
        status,
        statusText: "Error",
      });
    }) as unknown as typeof fetch,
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

describe("ai: copy com fallback", () => {
  it("DeepSeek 401 esgota retry e Gemini assume", async () => {
    const deepseekCalls = { calls: 0 };
    const geminiCalls = { calls: 0 };

    const result = await generateCarouselCopy({
      arquetipoTitulo: "Poupar dinheiro",
      slides,
      adapters: [
        deepSeekFails(401, deepseekCalls),
        geminiOk(validPayload, geminiCalls),
      ],
    });

    assert.equal(deepseekCalls.calls, 2);
    assert.equal(geminiCalls.calls, 1);
    assert.deepEqual(result, validPayload);
  });

  it("DeepSeek com JSON inválido/slides errados cai pro Gemini após retry", async () => {
    const deepseekCalls = { calls: 0 };
    const geminiCalls = { calls: 0 };
    const wrongSlides = {
      ...validPayload,
      slides: validPayload.slides.slice(0, 2),
    };

    const result = await generateCarouselCopy({
      arquetipoTitulo: "Poupar dinheiro",
      slides,
      adapters: [
        createDeepSeekAdapter({
          apiKey: "k",
          sleepFn: async () => {},
          fetchFn: (async () => {
            deepseekCalls.calls++;
            return deepSeekResponse(JSON.stringify(wrongSlides));
          }) as unknown as typeof fetch,
        }),
        geminiOk(validPayload, geminiCalls),
      ],
    });

    assert.equal(deepseekCalls.calls, 2);
    assert.equal(geminiCalls.calls, 1);
    assert.deepEqual(result, validPayload);
  });

  it("pin explícito provider=deepseek não faz fallback", async () => {
    const deepseekCalls = { calls: 0 };
    const geminiCalls = { calls: 0 };

    await assert.rejects(
      () =>
        generateCarouselCopy({
          provider: "deepseek",
          arquetipoTitulo: "Poupar dinheiro",
          slides,
          adapters: [
            deepSeekFails(401, deepseekCalls),
            geminiOk(validPayload, geminiCalls),
          ],
        }),
      /401|unauthorized/
    );

    assert.equal(geminiCalls.calls, 0);
  });

  it("pin por model gemini usa só Gemini", async () => {
    const deepseekCalls = { calls: 0 };
    const geminiCalls = { calls: 0 };

    const result = await generateCarouselCopy({
      model: "gemini-2.5-flash",
      arquetipoTitulo: "Poupar dinheiro",
      slides,
      adapters: [
        deepSeekFails(500, deepseekCalls),
        geminiOk(validPayload, geminiCalls),
      ],
    });

    assert.equal(deepseekCalls.calls, 0);
    assert.equal(geminiCalls.calls, 1);
    assert.deepEqual(result, validPayload);
  });

  it("sem chave DeepSeek pula direto pro Gemini", async () => {
    const geminiCalls = { calls: 0 };
    let deepseekFetchCalled = false;

    const result = await generateCarouselCopy({
      arquetipoTitulo: "Poupar dinheiro",
      slides,
      adapters: [
        createDeepSeekAdapter({
          apiKey: "",
          sleepFn: async () => {},
          fetchFn: (async () => {
            deepseekFetchCalled = true;
            return deepSeekResponse(JSON.stringify(validPayload));
          }) as unknown as typeof fetch,
        }),
        geminiOk(validPayload, geminiCalls),
      ],
    });

    assert.equal(deepseekFetchCalled, false);
    assert.equal(geminiCalls.calls, 1);
    assert.deepEqual(result, validPayload);
  });

  it("todos falham propaga AIProvidersExhaustedError", async () => {
    const deepseekCalls = { calls: 0 };

    await assert.rejects(
      () =>
        generateCarouselCopy({
          arquetipoTitulo: "Poupar dinheiro",
          slides,
          adapters: [
            deepSeekFails(401, deepseekCalls),
            createGeminiAdapter({
              apiKey: "k",
              sleepFn: async () => {},
              modelClient: {
                async generateContent() {
                  throw new Error("gemini offline");
                },
              },
            }),
          ],
        }),
      (error: unknown) => {
        assert.ok(error instanceof AIProvidersExhaustedError);
        assert.match(error.message, /deepseek/);
        assert.match(error.message, /gemini offline/);
        return true;
      }
    );
  });
});

describe("ai: copy com pin fora da ordem configurada", () => {
  it("provider=deepseek instancia DeepSeek mesmo com AI_PROVIDER_ORDER=gemini", async () => {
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
      return deepSeekResponse(JSON.stringify(validPayload));
    }) as unknown as typeof fetch;

    const result = await withEnv(
      {
        AI_PROVIDER_ORDER: "gemini",
        DEEPSEEK_API_KEY: undefined,
        DEEPSEEK_MODEL: undefined,
        DEEPSEEK_BASE_URL: undefined,
        DEEPSEEK_VISION_MODEL: undefined,
      },
      () =>
        withFetch(fetchFn, () =>
          generateCarouselCopy({
            provider: "deepseek",
            deepseekApiKey: "pin-key",
            deepseekModel: "pin-model",
            arquetipoTitulo: "Poupar dinheiro",
            slides,
          })
        )
    );

    assert.deepEqual(result, validPayload);
    assert.equal(captured?.url, "https://api.deepseek.com/chat/completions");
    assert.equal(captured?.auth, "Bearer pin-key");
    assert.equal(captured?.model, "pin-model");
  });

  it("model deepseek instancia DeepSeek mesmo com AI_PROVIDER_ORDER=gemini", async () => {
    let calls = 0;
    let model: string | undefined;

    const fetchFn = (async (
      _url: string | URL | Request,
      init?: RequestInit
    ) => {
      calls++;
      model = JSON.parse(String(init?.body)).model;
      return deepSeekResponse(JSON.stringify(validPayload));
    }) as unknown as typeof fetch;

    const result = await withEnv(
      {
        AI_PROVIDER_ORDER: "gemini",
        DEEPSEEK_API_KEY: undefined,
        DEEPSEEK_MODEL: undefined,
        DEEPSEEK_BASE_URL: undefined,
      },
      () =>
        withFetch(fetchFn, () =>
          generateCarouselCopy({
            model: "deepseek-chat",
            deepseekApiKey: "pin-key",
            arquetipoTitulo: "Poupar dinheiro",
            slides,
          })
        )
    );

    assert.deepEqual(result, validPayload);
    assert.equal(calls, 1);
    assert.equal(model, "deepseek-chat");
  });

  it("pin por provider ou model Gemini fora da ordem não tenta DeepSeek", async () => {
    let fetchCalls = 0;
    const fetchFn = (async () => {
      fetchCalls++;
      return deepSeekResponse(JSON.stringify(validPayload));
    }) as unknown as typeof fetch;

    await withEnv(
      {
        AI_PROVIDER_ORDER: "deepseek",
        DEEPSEEK_API_KEY: "deepseek-key",
        GEMINI_API_KEY: "gemini-key",
      },
      () =>
        withFetch(fetchFn, async () => {
          for (const pin of [
            { provider: "gemini" as const },
            { model: "gemini-2.5-flash" },
          ]) {
            await assert.rejects(
              () =>
                generateCarouselCopy({
                  ...pin,
                  geminiApiKey: "",
                  arquetipoTitulo: "Poupar dinheiro",
                  slides,
                }),
              (error: unknown) => {
                assert.ok(error instanceof AIProvidersExhaustedError);
                assert.equal(error.attempts.length, 1);
                assert.equal(error.attempts[0].provider, "gemini");
                assert.match(error.message, /GEMINI_API_KEY ausente/);
                return true;
              }
            );
          }
        })
    );

    assert.equal(fetchCalls, 0);
  });
});

describe("ai: createDefaultAdapters", () => {
  it("é hermético ao env passado e não vaza process.env", () => {
    return withEnv(
      {
        AI_PROVIDER_ORDER: "gemini,deepseek",
        AI_PROVIDER: "gemini",
        DEEPSEEK_API_KEY: "leak-ds",
        DEEPSEEK_MODEL: "leak-ds-model",
        DEEPSEEK_VISION_MODEL: "leak-ds-vision",
        DEEPSEEK_BASE_URL: "https://leak.example",
        GEMINI_API_KEY: "leak-g",
        GEMINI_MODEL: "leak-g-model",
        GEMINI_VISION_MODEL: "leak-g-vision",
      },
      () => {
        const adapters = createDefaultAdapters({});
        assert.deepEqual(
          adapters.map((adapter) => adapter.name),
          ["deepseek", "gemini"]
        );
        assert.equal(
          adapters[0].configurationError(),
          "DEEPSEEK_API_KEY ausente"
        );
        assert.equal(
          adapters[1].configurationError(),
          "GEMINI_API_KEY ausente"
        );
        assert.deepEqual(adapters[0].capabilities, ["text"]);
      }
    );
  });

  it("encaminha chaves, modelos, visionModel e baseURL do env passado", async () => {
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
      return deepSeekResponse(JSON.stringify(validPayload));
    }) as unknown as typeof fetch;

    await withEnv(
      {
        AI_PROVIDER_ORDER: "gemini,deepseek",
        DEEPSEEK_API_KEY: "leak-ds",
        DEEPSEEK_MODEL: "leak-ds-model",
        DEEPSEEK_VISION_MODEL: "leak-ds-vision",
        DEEPSEEK_BASE_URL: "https://leak.example",
      },
      () =>
        withFetch(fetchFn, async () => {
          const adapters = createDefaultAdapters({
            AI_PROVIDER_ORDER: "deepseek",
            DEEPSEEK_API_KEY: "env-key",
            DEEPSEEK_MODEL: "env-model",
            DEEPSEEK_VISION_MODEL: "env-vision",
            DEEPSEEK_BASE_URL: "https://env.example/",
          });

          assert.equal(adapters.length, 1);
          assert.equal(adapters[0].name, "deepseek");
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
        })
    );

    assert.equal(requests.length, 2);
    assert.equal(
      requests[0].url,
      "https://env.example/chat/completions"
    );
    assert.equal(requests[0].auth, "Bearer env-key");
    assert.equal(requests[0].body.model, "env-model");
    assert.equal(requests[1].url, "https://env.example/chat/completions");
    assert.equal(requests[1].auth, "Bearer env-key");
    assert.equal(requests[1].body.model, "env-vision");
  });

  it("aplica overrides sobre env e permite limpar chaves", async () => {
    const captured: Array<{ auth?: string; body: any }> = [];
    const fetchFn = (async (
      _url: string | URL | Request,
      init?: RequestInit
    ) => {
      captured.push({
        auth: (init?.headers as Record<string, string>).Authorization,
        body: JSON.parse(String(init?.body)),
      });
      return deepSeekResponse(JSON.stringify(validPayload));
    }) as unknown as typeof fetch;

    await withFetch(fetchFn, async () => {
      const adapters = createDefaultAdapters(
        {
          AI_PROVIDER_ORDER: "deepseek,gemini",
          DEEPSEEK_API_KEY: "env-ds",
          DEEPSEEK_MODEL: "env-ds-model",
          GEMINI_API_KEY: "env-g",
          GEMINI_MODEL: "env-g-model",
        },
        {
          deepseek: { apiKey: "override-ds", model: "override-ds-model" },
          gemini: { apiKey: "override-g", model: "override-g-model" },
        }
      );

      assert.deepEqual(
        adapters.map((adapter) => adapter.name),
        ["deepseek", "gemini"]
      );
      assert.equal(adapters[0].configurationError(), null);
      assert.equal(adapters[1].configurationError(), null);

      await adapters[0].generateJson<unknown>({
        system: "s",
        prompt: "p",
        validate: (raw) => JSON.parse(raw),
      });

      const overridesOnly = createDefaultAdapters(
        {},
        {
          deepseek: { apiKey: "override-ds" },
          gemini: { apiKey: "override-g" },
        }
      );
      assert.equal(overridesOnly[0].configurationError(), null);
      assert.equal(overridesOnly[1].configurationError(), null);

      const cleared = createDefaultAdapters(
        {
          AI_PROVIDER_ORDER: "deepseek,gemini",
          DEEPSEEK_API_KEY: "env-ds",
          GEMINI_API_KEY: "env-g",
        },
        { deepseek: { apiKey: "" }, gemini: { apiKey: "" } }
      );
      assert.equal(
        cleared[0].configurationError(),
        "DEEPSEEK_API_KEY ausente"
      );
      assert.equal(
        cleared[1].configurationError(),
        "GEMINI_API_KEY ausente"
      );
    });

    assert.equal(captured.length, 1);
    assert.equal(captured[0].auth, "Bearer override-ds");
    assert.equal(captured[0].body.model, "override-ds-model");
  });
});

describe("ai: buildCopyRequest", () => {
  it("normaliza numero, imagem_ref e texto dos slides", () => {
    const request = buildCopyRequest({
      persona: "Jovem",
      arquetipoTitulo: "Poupar dinheiro",
      slides,
    });

    assert.equal(request.system, SYSTEM_INSTRUCTION);
    assert.match(request.prompt, /PERSONA: Jovem/);
    assert.equal(request.temperature, 0.85);
    assert.equal(request.responseSchema?.type, "object");

    const normalized = request.validate(
      JSON.stringify({
        tema_escolhido: "tema",
        slides: [
          { texto: "sem numero nem ref" },
          { numero: 7, imagem_ref: "custom.jpg", texto: "" },
          { numero: 0, imagem_ref: "", texto: undefined },
        ],
        legenda_tiktok: "legenda",
      })
    );

    assert.deepEqual(normalized.slides, [
      { numero: 1, imagem_ref: "capa.jpg", texto: "sem numero nem ref" },
      { numero: 7, imagem_ref: "custom.jpg", texto: "" },
      { numero: 0, imagem_ref: "listo_app.jpg", texto: "" },
    ]);
    assert.equal(normalized.tema_escolhido, "tema");
    assert.equal(normalized.legenda_tiktok, "legenda");
  });

  it("rejeita quando a quantidade de slides diverge", () => {
    const request = buildCopyRequest({
      arquetipoTitulo: "Poupar dinheiro",
      slides,
    });

    assert.throws(
      () =>
        request.validate(
          JSON.stringify({
            ...validPayload,
            slides: validPayload.slides.slice(0, 2),
          })
        ),
      /IA retornou 2 slides, esperado 3/
    );
  });

  it("rejeita resposta sem slides ou com slides não-array", () => {
    const request = buildCopyRequest({
      arquetipoTitulo: "Poupar dinheiro",
      slides,
    });

    assert.throws(
      () =>
        request.validate(
          JSON.stringify({
            tema_escolhido: "tema",
            legenda_tiktok: "legenda",
          })
        ),
      /IA retornou 0 slides, esperado 3/
    );
    assert.throws(
      () =>
        request.validate(
          JSON.stringify({
            tema_escolhido: "tema",
            slides: "não é array",
            legenda_tiktok: "legenda",
          })
        ),
      /IA retornou 0 slides, esperado 3/
    );
    assert.throws(
      () => request.validate("null"),
      /IA retornou 0 slides, esperado 3/
    );
  });

  it("aceita JSON entre cercas markdown", () => {
    const request = buildCopyRequest({
      arquetipoTitulo: "Poupar dinheiro",
      slides,
    });

    const parsed = request.validate(
      "```json\n" + JSON.stringify(validPayload) + "\n```"
    );
    assert.deepEqual(parsed, validPayload);
  });
});

describe("pipeline: compatibility helpers", () => {
  it("generateGeminiCopy sem chave lança GEMINI_API_KEY ausente", async () => {
    await withEnv({ GEMINI_API_KEY: undefined }, async () => {
      for (const options of [
        { apiKey: "", arquetipoTitulo: "Poupar dinheiro", slides },
        { arquetipoTitulo: "Poupar dinheiro", slides },
      ]) {
        await assert.rejects(
          () => generateGeminiCopy(options),
          (error: unknown) => {
            assert.ok(error instanceof Error);
            assert.equal(error.message, "GEMINI_API_KEY ausente");
            return true;
          }
        );
      }
    });
  });

  it("resolveAIProvider respeita pin fora da ordem e cai na ordem sem pin", async () => {
    await withEnv(
      { AI_PROVIDER_ORDER: "gemini,deepseek", AI_PROVIDER: undefined },
      () => {
        assert.equal(
          resolveAIProvider({ provider: "deepseek", apiKey: "k" }),
          "deepseek"
        );
        assert.equal(
          resolveAIProvider({ model: "deepseek-chat" }),
          "deepseek"
        );
        assert.equal(
          resolveAIProvider({ provider: "gemini" }),
          "gemini"
        );
        assert.equal(
          resolveAIProvider({ model: "gemini-2.5-flash" }),
          "gemini"
        );
        assert.equal(resolveAIProvider(), "gemini");
      }
    );

    await withEnv(
      { AI_PROVIDER_ORDER: undefined, AI_PROVIDER: undefined },
      () => {
        assert.equal(resolveAIProvider(), "deepseek");
      }
    );
  });
});
