import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  OPENCODE_DEFAULT_BASE_URL,
  OPENCODE_DEFAULT_MODEL,
  OpenCodeError,
  backoffMs,
  imageContentPart,
  openCodeChat,
  resolveOpenCodeConfig,
  retryAfterMs,
  type OpenCodeMessage,
} from "../../src/pipeline/opencode.js";
import {
  generateCarouselCopy,
  parseJson,
} from "../../src/pipeline/copy.js";
import { buildImageNameMessages } from "../../src/pipeline/imageNaming.js";

const sampleSlides = [
  { filename: "capa.jpg" },
  { filename: "foto1.jpg" },
  { filename: "listo_app.jpg", isListo: true },
];

function copyPayload() {
  return {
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
}

function okResponse(content: string = JSON.stringify(copyPayload())): Response {
  return new Response(
    JSON.stringify({
      id: "cmpl-test",
      object: "chat.completion",
      model: OPENCODE_DEFAULT_MODEL,
      choices: [
        {
          index: 0,
          message: { role: "assistant", content },
          finish_reason: "stop",
        },
      ],
    }),
    { status: 200, headers: { "Content-Type": "application/json" } }
  );
}

describe("pipeline: opencode client", () => {
  it("reads defaults when nothing is configured", () => {
    assert.deepEqual(resolveOpenCodeConfig({}, {}), {
      apiKey: "",
      baseURL: OPENCODE_DEFAULT_BASE_URL,
      model: OPENCODE_DEFAULT_MODEL,
    });
  });

  it("reads env config and normalizes the base URL", () => {
    const config = resolveOpenCodeConfig(
      {},
      {
        OPENCODE_API_KEY: " env-key ",
        OPENCODE_BASE_URL: "https://example.test/inference/openai/v1///",
        OPENCODE_MODEL: "outro-modelo",
      }
    );
    assert.deepEqual(config, {
      apiKey: "env-key",
      baseURL: "https://example.test/inference/openai/v1",
      model: "outro-modelo",
    });
  });

  it("gives explicit overrides precedence over the environment", () => {
    const config = resolveOpenCodeConfig(
      { apiKey: "explicit", model: "explicit-model", baseURL: "https://x.test/v1/" },
      {
        OPENCODE_API_KEY: "env-key",
        OPENCODE_MODEL: "env-model",
        OPENCODE_BASE_URL: "https://env.test/v1",
      }
    );
    assert.deepEqual(config, {
      apiKey: "explicit",
      baseURL: "https://x.test/v1",
      model: "explicit-model",
    });
  });

  it("builds the text payload for carousel copy on the chat/completions endpoint", async () => {
    let requestUrl: string | undefined;
    let requestInit: RequestInit | undefined;

    const mockFetch: typeof fetch = async (url, init) => {
      requestUrl = String(url);
      requestInit = init;
      return okResponse();
    };

    const result = await generateCarouselCopy({
      apiKey: "sk-test-key",
      persona: "Jovem solteira",
      arquetipoTitulo: "Poupar dinheiro",
      slides: sampleSlides,
      fetchFn: mockFetch,
      sleepFn: async () => {},
      env: {},
    });

    assert.equal(
      requestUrl,
      "https://opencode.ai/inference/openai/v1/chat/completions"
    );
    assert.equal(requestInit?.method, "POST");
    const headers = requestInit?.headers as Record<string, string>;
    assert.equal(headers.Authorization, "Bearer sk-test-key");
    assert.equal(headers["Content-Type"], "application/json");

    const body = JSON.parse(String(requestInit?.body));
    assert.equal(body.model, "deepseek-v4.1-flash");
    assert.equal(body.response_format.type, "json_object");
    assert.equal(body.temperature, 0.85);
    assert.equal(body.messages[0].role, "system");
    assert.equal(body.messages[1].role, "user");
    assert.match(body.messages[1].content, /PERSONA: Jovem solteira/);

    assert.equal(result.tema_escolhido, "poupar no mercado");
    assert.equal(result.slides.length, 3);
    assert.equal(result.slides[0].texto, "como economizar no mês");
    assert.equal(result.legenda_tiktok, copyPayload().legenda_tiktok);
  });

  it("uses OPENCODE_MODEL and OPENCODE_BASE_URL from the environment", async () => {
    let requestUrl: string | undefined;
    let requestBody: any;

    const mockFetch: typeof fetch = async (url, init) => {
      requestUrl = String(url);
      requestBody = JSON.parse(String(init?.body));
      return okResponse();
    };

    await generateCarouselCopy({
      apiKey: "sk-test-key",
      arquetipoTitulo: "Poupar dinheiro",
      slides: sampleSlides,
      fetchFn: mockFetch,
      sleepFn: async () => {},
      env: {
        OPENCODE_MODEL: "modelo-configurado",
        OPENCODE_BASE_URL: "https://gateway.test/openai/v1",
      },
    });

    assert.equal(requestUrl, "https://gateway.test/openai/v1/chat/completions");
    assert.equal(requestBody.model, "modelo-configurado");
  });

  it("builds the multimodal payload with the image as a base64 data URL", () => {
    const buffer = Buffer.from("fake-image");
    const messages = buildImageNameMessages({
      buffer,
      mimeType: "image/png",
      scope: "single_man",
      category: "cover",
    });

    assert.equal(messages.length, 1);
    assert.equal(messages[0].role, "user");
    const content = messages[0].content;
    assert.ok(Array.isArray(content));
    assert.deepEqual(content[0].type, "text");
    assert.match((content[0] as { text: string }).text, /escopo=single_man/);
    assert.deepEqual(content[1], {
      type: "image_url",
      image_url: {
        url: `data:image/png;base64,${buffer.toString("base64")}`,
      },
    });
  });

  it("normalizes image/jpg to image/jpeg and rejects unsupported formats", () => {
    const part = imageContentPart(Buffer.from("x"), "image/jpg");
    assert.match(part.image_url.url, /^data:image\/jpeg;base64,/);

    assert.throws(
      () => imageContentPart(Buffer.from("x"), "image/tiff"),
      /Formato de imagem não suportado/
    );
  });

  it("sends multimodal messages through the same client", async () => {
    const messages: OpenCodeMessage[] = buildImageNameMessages({
      buffer: Buffer.from("fake-image"),
      mimeType: "image/jpeg",
      scope: "shared",
      category: "random",
    });

    let requestBody: any;
    const mockFetch: typeof fetch = async (_url, init) => {
      requestBody = JSON.parse(String(init?.body));
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: "mulher_mercado_carrinho" } }],
        }),
        { status: 200 }
      );
    };

    const result = await openCodeChat({
      apiKey: "sk-test-key",
      messages,
      fetchFn: mockFetch,
      sleepFn: async () => {},
      env: {},
    });

    assert.equal(result.content, "mulher_mercado_carrinho");
    const sentPart = requestBody.messages[0].content[1];
    assert.equal(sentPart.type, "image_url");
    assert.match(sentPart.image_url.url, /^data:image\/jpeg;base64,/);
  });

  it("throws a clear error when OPENCODE_API_KEY is missing", async () => {
    let fetchCalled = false;
    const mockFetch: typeof fetch = async () => {
      fetchCalled = true;
      return okResponse();
    };

    await assert.rejects(
      openCodeChat({
        messages: [{ role: "user", content: "oi" }],
        fetchFn: mockFetch,
        env: {},
      }),
      (err: unknown) => {
        assert.ok(err instanceof OpenCodeError);
        assert.match(err.message, /OPENCODE_API_KEY ausente/);
        return true;
      }
    );
    assert.equal(fetchCalled, false);
  });

  it("refuses the free model because it does not work through the API", async () => {
    let fetchCalled = false;
    const mockFetch: typeof fetch = async () => {
      fetchCalled = true;
      return okResponse();
    };

    await assert.rejects(
      openCodeChat({
        apiKey: "sk-test-key",
        model: "deepseek-v4.1-flash-free",
        messages: [{ role: "user", content: "oi" }],
        fetchFn: mockFetch,
        env: {},
      }),
      /free tier só roda dentro do cliente OpenCode/
    );
    assert.equal(fetchCalled, false);
  });

  it("maps HTTP errors to a clear OpenCodeError without retrying 4xx", async () => {
    let calls = 0;
    const sleeps: number[] = [];
    const mockFetch: typeof fetch = async () => {
      calls++;
      return new Response(
        JSON.stringify({ error: { message: "model not found" } }),
        { status: 400, statusText: "Bad Request" }
      );
    };

    await assert.rejects(
      openCodeChat({
        apiKey: "sk-test-key",
        messages: [{ role: "user", content: "oi" }],
        fetchFn: mockFetch,
        sleepFn: async (ms) => {
          sleeps.push(ms);
        },
        env: {},
      }),
      (err: unknown) => {
        assert.ok(err instanceof OpenCodeError);
        assert.equal(err.status, 400);
        assert.match(err.message, /400 Bad Request/);
        assert.match(err.message, /model not found/);
        assert.doesNotMatch(err.message, /sk-test-key/);
        return true;
      }
    );

    assert.equal(calls, 1);
    assert.deepEqual(sleeps, []);
  });

  it("retries 429 honoring Retry-After", async () => {
    let calls = 0;
    const sleeps: number[] = [];
    const mockFetch: typeof fetch = async () => {
      calls++;
      if (calls === 1) {
        return new Response(JSON.stringify({ error: { message: "rate" } }), {
          status: 429,
          statusText: "Too Many Requests",
          headers: { "retry-after": "2" },
        });
      }
      return okResponse(JSON.stringify({ tema_escolhido: "x", slides: [], legenda_tiktok: "y" }));
    };

    const result = await openCodeChat({
      apiKey: "sk-test-key",
      messages: [{ role: "user", content: "oi" }],
      fetchFn: mockFetch,
      sleepFn: async (ms) => {
        sleeps.push(ms);
      },
      env: {},
    });

    assert.equal(calls, 2);
    assert.deepEqual(sleeps, [2000]);
    assert.equal(result.model, OPENCODE_DEFAULT_MODEL);
  });

  it("retries 5xx with exponential backoff", async () => {
    let calls = 0;
    const sleeps: number[] = [];
    const mockFetch: typeof fetch = async () => {
      calls++;
      if (calls === 1) return new Response("boom", { status: 500 });
      if (calls === 2) return new Response("unavailable", { status: 503 });
      return okResponse();
    };

    await openCodeChat({
      apiKey: "sk-test-key",
      messages: [{ role: "user", content: "oi" }],
      fetchFn: mockFetch,
      sleepFn: async (ms) => {
        sleeps.push(ms);
      },
      env: {},
    });

    assert.equal(calls, 3);
    assert.deepEqual(sleeps, [backoffMs(0), backoffMs(1)]);
  });

  it("gives up after maxAttempts and throws the last error", async () => {
    let calls = 0;
    const sleeps: number[] = [];
    const mockFetch: typeof fetch = async () => {
      calls++;
      return new Response("boom", { status: 500, statusText: "Internal Server Error" });
    };

    await assert.rejects(
      openCodeChat({
        apiKey: "sk-test-key",
        messages: [{ role: "user", content: "oi" }],
        fetchFn: mockFetch,
        sleepFn: async (ms) => {
          sleeps.push(ms);
        },
        maxAttempts: 3,
        env: {},
      }),
      /500 Internal Server Error/
    );

    assert.equal(calls, 3);
    assert.deepEqual(sleeps, [backoffMs(0), backoffMs(1)]);
  });

  it("retries timeouts", async () => {
    let calls = 0;
    const sleeps: number[] = [];
    const mockFetch: typeof fetch = async () => {
      calls++;
      if (calls === 1) {
        throw new DOMException("The operation timed out", "TimeoutError");
      }
      return okResponse();
    };

    await openCodeChat({
      apiKey: "sk-test-key",
      messages: [{ role: "user", content: "oi" }],
      fetchFn: mockFetch,
      sleepFn: async (ms) => {
        sleeps.push(ms);
      },
      env: {},
    });

    assert.equal(calls, 2);
    assert.deepEqual(sleeps, [backoffMs(0)]);
  });

  it("rejects empty completion content", async () => {
    const mockFetch: typeof fetch = async () =>
      new Response(JSON.stringify({ choices: [{ message: { content: "" } }] }), {
        status: 200,
      });

    await assert.rejects(
      openCodeChat({
        apiKey: "sk-test-key",
        messages: [{ role: "user", content: "oi" }],
        fetchFn: mockFetch,
        sleepFn: async () => {},
        env: {},
      }),
      /resposta vazia/
    );
  });

  it("parses Retry-After in seconds and as an HTTP date", () => {
    assert.equal(retryAfterMs("3"), 3000);
    assert.equal(retryAfterMs(null), undefined);
    assert.equal(
      retryAfterMs(new Date(10_000).toUTCString(), 4000),
      6000
    );
  });

  it("parseJson handles plain, fenced and embedded JSON", () => {
    const plain = '{"tema": "economia"}';
    assert.deepEqual(parseJson(plain), { tema: "economia" });

    const fenced = '```json\n{"tema": "economia"}\n```';
    assert.deepEqual(parseJson(fenced), { tema: "economia" });

    const embedded = `Here is your JSON:
    {
      "tema_escolhido": "organização",
      "slides": [],
      "legenda_tiktok": "legend"
    }
    Hope this helps!`;
    assert.equal(parseJson(embedded).tema_escolhido, "organização");
  });
});
