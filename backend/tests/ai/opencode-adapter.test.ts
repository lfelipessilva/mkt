import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createOpenCodeAdapter } from "../../src/ai/providers/opencode.js";

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function completionResponse(content: string): Response {
  return jsonResponse({ choices: [{ message: { content } }] });
}

describe("ai: OpenCodeAdapter", () => {
  it("reporta OPENCODE_API_KEY ausente quando sem chave", () => {
    assert.equal(
      createOpenCodeAdapter({ apiKey: "" }).configurationError(),
      "OPENCODE_API_KEY ausente"
    );
    assert.equal(
      createOpenCodeAdapter({ apiKey: "chave" }).configurationError(),
      null
    );
  });

  it("declara text e vision por padrão herdando o modelo de texto", () => {
    assert.deepEqual(createOpenCodeAdapter({ apiKey: "k" }).capabilities, [
      "text",
      "vision",
    ]);
    assert.deepEqual(
      createOpenCodeAdapter({
        apiKey: "k",
        visionModel: "glm-5.3-flash",
      }).capabilities,
      ["text", "vision"]
    );
    assert.deepEqual(
      createOpenCodeAdapter({ apiKey: "k", visionModel: "" }).capabilities,
      ["text"]
    );
  });

  it("gera JSON válido e chama validate no endpoint OpenAI-compatible do Go", async () => {
    let capturedUrl: string | undefined;
    let capturedInit: RequestInit | undefined;
    let validatedRaw = "";
    const fetchFn = (async (url: string | URL | Request, init?: RequestInit) => {
      capturedUrl = String(url);
      capturedInit = init;
      return completionResponse('{"ok":true}');
    }) as unknown as typeof fetch;

    const adapter = createOpenCodeAdapter({
      apiKey: "oc_sk_test",
      baseURL: "https://opencode.ai/inference/go/openai/v1/",
      sessionId: "session-123",
      fetchFn,
    });

    const result = await adapter.generateJson<{ ok: boolean }>({
      system: "sistema",
      prompt: "usuario",
      validate: (raw) => {
        validatedRaw = raw;
        const parsed = JSON.parse(raw);
        if (parsed.ok !== true) throw new Error("inválido");
        return parsed as { ok: boolean };
      },
    });

    assert.deepEqual(result, { ok: true });
    assert.equal(validatedRaw, '{"ok":true}');
    assert.equal(
      capturedUrl,
      "https://opencode.ai/inference/go/openai/v1/chat/completions"
    );

    const headers = capturedInit?.headers as Record<string, string>;
    assert.equal(headers["Content-Type"], "application/json");
    assert.equal(headers.Authorization, "Bearer oc_sk_test");
    assert.equal(headers["x-opencode-session"], "session-123");
    assert.match(headers["User-Agent"], /^[\w.-]+\/[\w.-]+$/);

    const body = JSON.parse(String(capturedInit?.body));
    assert.equal(body.model, "deepseek-v4.1-flash");
    assert.equal(body.response_format.type, "json_object");
    assert.deepEqual(body.messages, [
      { role: "system", content: "sistema" },
      { role: "user", content: "usuario" },
    ]);
  });

  it("retenta 429 usando sleepFn e sucede na 2ª", async () => {
    const sleepCalls: number[] = [];
    let callCount = 0;
    const fetchFn = (async () => {
      callCount++;
      if (callCount === 1) {
        return jsonResponse({ error: { message: "rate limit" } }, 429);
      }
      return completionResponse('{"ok":true}');
    }) as unknown as typeof fetch;

    const adapter = createOpenCodeAdapter({
      apiKey: "oc_sk_test",
      fetchFn,
      sleepFn: async (ms) => {
        sleepCalls.push(ms);
      },
    });

    const result = await adapter.generateJson<{ ok: boolean }>({
      system: "s",
      prompt: "p",
      validate: (raw) => JSON.parse(raw),
    });

    assert.deepEqual(result, { ok: true });
    assert.equal(callCount, 2);
    assert.deepEqual(sleepCalls, [2000]);
  });

  it("erro não-retriável faz 2 tentativas e lança com status", async () => {
    const sleepCalls: number[] = [];
    let callCount = 0;
    const fetchFn = (async () => {
      callCount++;
      return jsonResponse(
        { error: { type: "EntitlementError", message: "Go required" } },
        403
      );
    }) as unknown as typeof fetch;

    const adapter = createOpenCodeAdapter({
      apiKey: "oc_sk_test",
      fetchFn,
      sleepFn: async (ms) => {
        sleepCalls.push(ms);
      },
    });

    let caught: any;
    await assert.rejects(
      adapter.generateJson({
        system: "s",
        prompt: "p",
        validate: (raw) => raw,
      }),
      (error: any) => {
        caught = error;
        return /OpenCode Error/.test(error.message) && /Go required/.test(error.message);
      }
    );

    assert.equal(caught.status, 403);
    assert.equal(callCount, 2);
    assert.deepEqual(sleepCalls, [500]);
  });

  it("resposta inválida (validate lança) retenta uma vez e lança", async () => {
    const sleepCalls: number[] = [];
    let callCount = 0;
    const fetchFn = (async () => {
      callCount++;
      return completionResponse("não é json");
    }) as unknown as typeof fetch;

    const adapter = createOpenCodeAdapter({
      apiKey: "oc_sk_test",
      fetchFn,
      sleepFn: async (ms) => {
        sleepCalls.push(ms);
      },
    });

    const validationError = new Error("schema inválido");
    await assert.rejects(
      adapter.generateJson({
        system: "s",
        prompt: "p",
        validate: () => {
          throw validationError;
        },
      }),
      (error) => error === validationError
    );

    assert.equal(callCount, 2);
    assert.deepEqual(sleepCalls, [500]);
  });

  it("describeImage usa o modelo de texto por padrão e envia data URL", async () => {
    let capturedUrl: string | undefined;
    let body: any;
    const fetchFn = (async (url: string | URL | Request, init?: RequestInit) => {
      capturedUrl = String(url);
      body = JSON.parse(String(init?.body));
      return completionResponse("  Homem_Selfie_Elevador  ");
    }) as unknown as typeof fetch;

    const adapter = createOpenCodeAdapter({
      apiKey: "oc_sk_test",
      model: "deepseek-v4.1-flash",
      baseURL: "https://api.example.com/v1",
      fetchFn,
    });

    const result = await adapter.describeImage({
      image: { buffer: Buffer.from("abc"), mimeType: "image/jpg" },
      prompt: "descreva a imagem",
      validate: (raw) => raw.trim().toLowerCase(),
    });

    assert.equal(result, "homem_selfie_elevador");
    assert.equal(capturedUrl, "https://api.example.com/v1/chat/completions");
    assert.equal(body.model, "deepseek-v4.1-flash");
    assert.equal(body.response_format, undefined);
    assert.equal(body.messages.length, 1);
    assert.equal(body.messages[0].role, "user");
    const content = body.messages[0].content;
    assert.deepEqual(content[0], { type: "text", text: "descreva a imagem" });
    assert.deepEqual(content[1], {
      type: "image_url",
      image_url: {
        url: `data:image/jpeg;base64,${Buffer.from("abc").toString("base64")}`,
      },
    });
  });

  it("describeImage usa visionModel explícito quando definido", async () => {
    let body: any;
    const fetchFn = (async (_url: string | URL | Request, init?: RequestInit) => {
      body = JSON.parse(String(init?.body));
      return completionResponse("slug");
    }) as unknown as typeof fetch;

    const adapter = createOpenCodeAdapter({
      apiKey: "oc_sk_test",
      model: "deepseek-v4.1-flash",
      visionModel: "glm-5.3-flash",
      fetchFn,
    });

    const result = await adapter.describeImage({
      image: { buffer: Buffer.from("abc"), mimeType: "image/png" },
      prompt: "descreva",
    });

    assert.equal(result, "slug");
    assert.equal(body.model, "glm-5.3-flash");
  });

  it("describeImage com vision desabilitada lança erro de visão não configurada", async () => {
    let called = false;
    const fetchFn = (async () => {
      called = true;
      return completionResponse("slug");
    }) as unknown as typeof fetch;

    const adapter = createOpenCodeAdapter({
      apiKey: "oc_sk_test",
      visionModel: "",
      fetchFn,
    });

    await assert.rejects(
      adapter.describeImage({
        image: { buffer: Buffer.from("abc"), mimeType: "image/jpeg" },
        prompt: "descreva",
      }),
      /vision/i
    );
    assert.equal(called, false);
  });
});
