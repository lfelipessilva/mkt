import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createDeepSeekAdapter } from "../../src/ai/providers/deepseek.js";
import { createGeminiAdapter } from "../../src/ai/providers/gemini.js";
import { AIProvidersExhaustedError } from "../../src/ai/router.js";
import { generateCarouselCopy } from "../../src/ai/copy.js";
import type { PromptSlideItem } from "../../src/pipeline/prompts.js";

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
