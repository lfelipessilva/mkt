import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createDeepSeekAdapter } from "../../src/ai/providers/deepseek.js";
import { createGeminiAdapter } from "../../src/ai/providers/gemini.js";
import { hasConfiguredVisionProvider } from "../../src/domain/media/aiNaming.js";
import {
  generateImageName,
  type ImageNameModel,
} from "../../src/pipeline/imageNaming.js";

function geminiWithModel(model: ImageNameModel) {
  return createGeminiAdapter({
    apiKey: "k",
    sleepFn: async () => {},
    modelClient: model,
  });
}

function geminiOk(slug: string, counter: { calls: number }) {
  return geminiWithModel({
    async generateContent() {
      counter.calls++;
      return { response: { text: () => slug } };
    },
  });
}

function geminiExplodes(counter: { calls: number }) {
  return geminiWithModel({
    async generateContent() {
      counter.calls++;
      throw new Error("gemini não deveria ser chamado");
    },
  });
}

function deepSeekVisionOk(
  slug: string,
  counter: { calls: number; models: string[] }
) {
  return createDeepSeekAdapter({
    apiKey: "k",
    visionModel: "deepseek-vl",
    sleepFn: async () => {},
    fetchFn: (async (_url: string | URL | Request, init?: RequestInit) => {
      counter.calls++;
      counter.models.push(JSON.parse(String(init?.body)).model);
      return new Response(
        JSON.stringify({ choices: [{ message: { content: slug } }] }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }) as unknown as typeof fetch,
  });
}

function deepSeekVisionFails(
  counter: { calls: number; models: string[] },
  status = 401
) {
  return createDeepSeekAdapter({
    apiKey: "k",
    visionModel: "deepseek-vl",
    sleepFn: async () => {},
    fetchFn: (async (_url: string | URL | Request, init?: RequestInit) => {
      counter.calls++;
      counter.models.push(JSON.parse(String(init?.body)).model);
      return new Response(
        JSON.stringify({ error: { message: "deepseek vision indisponível" } }),
        {
          status,
          statusText: "Error",
          headers: { "Content-Type": "application/json" },
        }
      );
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

const baseOptions = {
  buffer: Buffer.from("fake-image"),
  mimeType: "image/jpg",
  scope: "single_man",
  category: "cover",
  originalFilename: "minha foto.jpg",
};

describe("ai: nomeação de imagens com fallback", () => {
  it("rota visão ignora DeepSeek texto e usa Gemini", async () => {
    let deepseekFetchCalled = false;
    const geminiCalls = { calls: 0 };

    const result = await generateImageName({
      ...baseOptions,
      adapters: [
        createDeepSeekAdapter({
          apiKey: "k",
          sleepFn: async () => {},
          fetchFn: (async () => {
            deepseekFetchCalled = true;
            return new Response("{}", { status: 200 });
          }) as unknown as typeof fetch,
        }),
        geminiOk("Homem Selfie Elevador", geminiCalls),
      ],
    });

    assert.equal(deepseekFetchCalled, false);
    assert.equal(geminiCalls.calls, 1);
    assert.deepEqual(result, {
      slug: "homem_selfie_elevador",
      usedAI: true,
    });
  });

  it("eventual erro do Gemini devolve fallback com motivos no error", async () => {
    const result = await generateImageName({
      ...baseOptions,
      adapters: [
        geminiWithModel({
          async generateContent() {
            throw new Error("gemini offline");
          },
        }),
      ],
    });

    assert.equal(result.slug, "minha_foto");
    assert.equal(result.usedAI, false);
    assert.match(result.error ?? "", /gemini offline/);
  });

  it("sem chaves configuradas reporta as chaves ausentes de cada provedor de visão", async () => {
    let fetchCalled = false;
    const result = await withFetch(
      (async () => {
        fetchCalled = true;
        return new Response("{}", { status: 200 });
      }) as unknown as typeof fetch,
      () =>
        generateImageName({
          ...baseOptions,
          adapters: [
            createDeepSeekAdapter({ apiKey: "", visionModel: "deepseek-vl" }),
            createGeminiAdapter({ apiKey: "" }),
          ],
        })
    );

    assert.equal(result.slug, "minha_foto");
    assert.equal(result.usedAI, false);
    assert.match(result.error ?? "", /DEEPSEEK_API_KEY ausente/);
    assert.match(result.error ?? "", /GEMINI_API_KEY ausente/);
    assert.equal(fetchCalled, false);
  });

  it("DeepSeek com visão configurado é tentado primeiro", async () => {
    const deepseek = { calls: 0, models: [] as string[] };
    const geminiCalls = { calls: 0 };

    const result = await generateImageName({
      ...baseOptions,
      adapters: [
        deepSeekVisionOk("homem_academia_treino", deepseek),
        geminiExplodes(geminiCalls),
      ],
    });

    assert.deepEqual(result, {
      slug: "homem_academia_treino",
      usedAI: true,
    });
    assert.equal(deepseek.calls, 1);
    assert.deepEqual(deepseek.models, ["deepseek-vl"]);
    assert.equal(geminiCalls.calls, 0);
  });

  it("modelClient injetado não faz fallback pro DeepSeek", async () => {
    const deepseek = { calls: 0, models: [] as string[] };

    const result = await generateImageName({
      ...baseOptions,
      modelClient: {
        async generateContent() {
          throw new Error("gemini offline");
        },
      },
      adapters: [deepSeekVisionOk("nao_deveria_rodar", deepseek)],
    });

    assert.equal(result.slug, "minha_foto");
    assert.equal(result.usedAI, false);
    assert.match(result.error ?? "", /gemini offline/);
    assert.equal(deepseek.calls, 0);
  });

  it("DeepSeek vision falhando cai para Gemini", async () => {
    const deepseek = { calls: 0, models: [] as string[] };
    const geminiCalls = { calls: 0 };

    const result = await generateImageName({
      ...baseOptions,
      adapters: [
        deepSeekVisionFails(deepseek),
        geminiOk("Homem Selfie Elevador", geminiCalls),
      ],
    });

    assert.deepEqual(result, {
      slug: "homem_selfie_elevador",
      usedAI: true,
    });
    assert.equal(deepseek.calls, 2);
    assert.deepEqual(deepseek.models, ["deepseek-vl", "deepseek-vl"]);
    assert.equal(geminiCalls.calls, 1);
  });

  it("sem adapters usa ordem do env e DeepSeek com visão do env", async () => {
    const deepseek = { calls: 0, models: [] as string[] };

    const result = await withEnv(
      {
        AI_PROVIDER_ORDER: "deepseek,gemini",
        AI_PROVIDER: undefined,
        DEEPSEEK_API_KEY: "env-ds",
        DEEPSEEK_MODEL: "deepseek-text",
        DEEPSEEK_VISION_MODEL: "deepseek-vl",
        GEMINI_API_KEY: undefined,
      },
      () =>
        withFetch(
          (async (_url: string | URL | Request, init?: RequestInit) => {
            deepseek.calls++;
            deepseek.models.push(JSON.parse(String(init?.body)).model);
            return new Response(
              JSON.stringify({
                choices: [{ message: { content: "homem_selfie_elevador" } }],
              }),
              { status: 200, headers: { "Content-Type": "application/json" } }
            );
          }) as unknown as typeof fetch,
          () => generateImageName(baseOptions)
        )
    );

    assert.deepEqual(result, {
      slug: "homem_selfie_elevador",
      usedAI: true,
    });
    assert.equal(deepseek.calls, 1);
    assert.deepEqual(deepseek.models, ["deepseek-vl"]);
  });

  it("ordem deepseek-only sem DEEPSEEK_VISION_MODEL nomeia a variável faltante", async () => {
    const result = await withEnv(
      {
        AI_PROVIDER_ORDER: "deepseek",
        AI_PROVIDER: undefined,
        DEEPSEEK_API_KEY: "env-ds",
        DEEPSEEK_VISION_MODEL: undefined,
        GEMINI_API_KEY: undefined,
      },
      () => generateImageName(baseOptions)
    );

    assert.equal(result.slug, "minha_foto");
    assert.equal(result.usedAI, false);
    assert.match(result.error ?? "", /DEEPSEEK_VISION_MODEL/);
    assert.doesNotMatch(result.error ?? "", /Nenhum provedor de IA/);
  });

  it("pré-check ignora DeepSeek quando AI_PROVIDER_ORDER é somente Gemini", () => {
    const env = {
      AI_PROVIDER_ORDER: "gemini",
      GEMINI_API_KEY: undefined,
      DEEPSEEK_API_KEY: "env-ds",
      DEEPSEEK_VISION_MODEL: "deepseek-vl",
    };
    assert.equal(hasConfiguredVisionProvider("", false, env), false);
    assert.equal(
      hasConfiguredVisionProvider("gemini-key", false, env),
      true
    );
  });

  it("pré-check ignora Gemini quando AI_PROVIDER_ORDER é somente DeepSeek sem visão", () => {
    const env = {
      AI_PROVIDER_ORDER: "deepseek",
      GEMINI_API_KEY: "gemini-key",
      DEEPSEEK_API_KEY: "env-ds",
      DEEPSEEK_VISION_MODEL: undefined,
    };
    assert.equal(hasConfiguredVisionProvider("gemini-key", false, env), false);
    assert.equal(
      hasConfiguredVisionProvider("gemini-key", false, {
        ...env,
        DEEPSEEK_VISION_MODEL: "deepseek-vl",
      }),
      true
    );
  });
});
