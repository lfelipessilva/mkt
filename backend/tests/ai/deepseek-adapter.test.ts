import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createDeepSeekAdapter } from "../../src/ai/providers/deepseek.js";

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function completionResponse(content: string): Response {
  return jsonResponse({ choices: [{ message: { content } }] });
}

describe("ai: DeepSeekAdapter", () => {
  it("reporta DEEPSEEK_API_KEY ausente quando sem chave", () => {
    assert.equal(
      createDeepSeekAdapter({ apiKey: "" }).configurationError(),
      "DEEPSEEK_API_KEY ausente"
    );
    assert.equal(
      createDeepSeekAdapter({ apiKey: "chave" }).configurationError(),
      null
    );
  });

  it("declara text e adiciona vision só com visionModel", () => {
    assert.deepEqual(createDeepSeekAdapter({ apiKey: "k" }).capabilities, [
      "text",
    ]);
    assert.deepEqual(
      createDeepSeekAdapter({ apiKey: "k", visionModel: "deepseek-vl" })
        .capabilities,
      ["text", "vision"]
    );
  });

  it("gera JSON válido e chama validate", async () => {
    let capturedUrl: string | undefined;
    let capturedInit: RequestInit | undefined;
    let validatedRaw = "";
    const fetchFn = (async (url: string | URL | Request, init?: RequestInit) => {
      capturedUrl = String(url);
      capturedInit = init;
      return completionResponse('{"ok":true}');
    }) as unknown as typeof fetch;

    const adapter = createDeepSeekAdapter({
      apiKey: "test-key",
      baseURL: "https://api.example.com/",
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
    assert.equal(capturedUrl, "https://api.example.com/chat/completions");

    const headers = capturedInit?.headers as Record<string, string>;
    assert.equal(headers["Content-Type"], "application/json");
    assert.equal(headers.Authorization, "Bearer test-key");

    const body = JSON.parse(String(capturedInit?.body));
    assert.equal(body.model, "deepseek-chat");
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

    const adapter = createDeepSeekAdapter({
      apiKey: "test-key",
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

  it("erro não-retriável faz 2 tentativas e lança", async () => {
    const sleepCalls: number[] = [];
    let callCount = 0;
    const fetchFn = (async () => {
      callCount++;
      return jsonResponse({ error: { message: "não autorizado" } }, 401);
    }) as unknown as typeof fetch;

    const adapter = createDeepSeekAdapter({
      apiKey: "test-key",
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
        return /não autorizado/.test(error.message);
      }
    );

    assert.equal(caught.status, 401);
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

    const adapter = createDeepSeekAdapter({
      apiKey: "test-key",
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

  it("describeImage envia data URL e retorna slug validado quando visionModel existe", async () => {
    let capturedUrl: string | undefined;
    let body: any;
    const fetchFn = (async (url: string | URL | Request, init?: RequestInit) => {
      capturedUrl = String(url);
      body = JSON.parse(String(init?.body));
      return completionResponse("  Homem_Selfie_Elevador  ");
    }) as unknown as typeof fetch;

    const adapter = createDeepSeekAdapter({
      apiKey: "test-key",
      visionModel: "deepseek-vision",
      baseURL: "https://api.example.com",
      fetchFn,
    });

    const result = await adapter.describeImage({
      image: { buffer: Buffer.from("abc"), mimeType: "image/jpg" },
      prompt: "descreva a imagem",
      validate: (raw) => raw.trim().toLowerCase(),
    });

    assert.equal(result, "homem_selfie_elevador");
    assert.equal(capturedUrl, "https://api.example.com/chat/completions");
    assert.equal(body.model, "deepseek-vision");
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

  it("describeImage sem visionModel lança erro de visão não configurada", async () => {
    let called = false;
    const fetchFn = (async () => {
      called = true;
      return completionResponse("slug");
    }) as unknown as typeof fetch;

    const adapter = createDeepSeekAdapter({ apiKey: "test-key", fetchFn });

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
