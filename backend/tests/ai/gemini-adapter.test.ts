import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  createGeminiAdapter,
  parseJson,
  toGeminiSchema,
  type ImageNameModel,
} from "../../src/ai/providers/gemini.js";

function fakeModel(
  handler: (parts: unknown[] | string) => Promise<string> | string
): ImageNameModel & { calls: Array<unknown[] | string> } {
  const calls: Array<unknown[] | string> = [];
  return {
    calls,
    async generateContent(parts: unknown[] | string) {
      calls.push(parts);
      const text = await handler(parts);
      return { response: { text: () => text } };
    },
  };
}

describe("ai: GeminiAdapter", () => {
  it("reporta GEMINI_API_KEY ausente sem chave e sem modelClient", () => {
    assert.equal(
      createGeminiAdapter({ apiKey: "" }).configurationError(),
      "GEMINI_API_KEY ausente"
    );
    assert.equal(
      createGeminiAdapter({ apiKey: "chave" }).configurationError(),
      null
    );
    assert.equal(
      createGeminiAdapter({
        apiKey: "",
        modelClient: fakeModel(() => "ok"),
      }).configurationError(),
      null
    );
  });

  it("declara text e vision", () => {
    assert.deepEqual(createGeminiAdapter({ apiKey: "k" }).capabilities, [
      "text",
      "vision",
    ]);
  });

  it("generateJson usa modelClient, valida e retorna", async () => {
    const model = fakeModel(() => '{"ok":true}');
    const adapter = createGeminiAdapter({ apiKey: "k", modelClient: model });

    let validatedRaw = "";
    const result = await adapter.generateJson<{ ok: boolean }>({
      system: "sistema",
      prompt: "usuario",
      validate: (raw) => {
        validatedRaw = raw;
        const parsed = JSON.parse(raw);
        assert.equal(parsed.ok, true);
        return parsed as { ok: boolean };
      },
    });

    assert.deepEqual(result, { ok: true });
    assert.equal(validatedRaw, '{"ok":true}');
    assert.equal(model.calls.length, 1);
    assert.equal(model.calls[0], "usuario");
  });

  it("resposta inválida retenta uma vez e lança", async () => {
    const sleepCalls: number[] = [];
    const model = fakeModel(() => '{"ok":true}');
    const adapter = createGeminiAdapter({
      apiKey: "k",
      modelClient: model,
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

    assert.equal(model.calls.length, 2);
    assert.deepEqual(sleepCalls, [500]);
  });

  it("erro não-retriável faz 2 tentativas e lança", async () => {
    const sleepCalls: number[] = [];
    const model = fakeModel(() => {
      throw new Error("erro comum");
    });
    const adapter = createGeminiAdapter({
      apiKey: "k",
      modelClient: model,
      sleepFn: async (ms) => {
        sleepCalls.push(ms);
      },
    });

    await assert.rejects(
      adapter.generateJson({
        system: "s",
        prompt: "p",
        validate: (raw) => raw,
      }),
      /erro comum/
    );

    assert.equal(model.calls.length, 2);
    assert.deepEqual(sleepCalls, [500]);
  });

  it("erro comum sucede na segunda tentativa após retry único", async () => {
    const sleepCalls: number[] = [];
    let calls = 0;
    const model = fakeModel(() => {
      calls++;
      if (calls === 1) throw new Error("transitório comum");
      return '{"ok":true}';
    });
    const adapter = createGeminiAdapter({
      apiKey: "k",
      modelClient: model,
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
    assert.equal(model.calls.length, 2);
    assert.deepEqual(sleepCalls, [500]);
  });

  it("erro 503 retenta usando sleepFn", async () => {
    const sleepCalls: number[] = [];
    let calls = 0;
    const model = fakeModel(() => {
      calls++;
      if (calls === 1) {
        const err: any = new Error("service unavailable");
        err.status = 503;
        throw err;
      }
      return '{"ok":true}';
    });
    const adapter = createGeminiAdapter({
      apiKey: "k",
      modelClient: model,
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
    assert.equal(model.calls.length, 2);
    assert.deepEqual(sleepCalls, [3000]);
  });

  it("describeImage envia inlineData e prompt e retorna slug validado", async () => {
    const model = fakeModel(() => "  Homem_Selfie_Elevador  ");
    const adapter = createGeminiAdapter({
      apiKey: "k",
      modelClient: model,
      sleepFn: async () => {},
    });

    const buffer = Buffer.from("abc");
    const result = await adapter.describeImage({
      image: { buffer, mimeType: "image/jpg" },
      prompt: "descreva a imagem",
      validate: (raw) => raw.trim().toLowerCase(),
    });

    assert.equal(result, "homem_selfie_elevador");
    assert.equal(model.calls.length, 1);
    const parts = model.calls[0] as any[];
    assert.ok(Array.isArray(parts));
    assert.deepEqual(parts[0], {
      inlineData: {
        data: buffer.toString("base64"),
        mimeType: "image/jpeg",
      },
    });
    assert.match(parts[1].text, /descreva a imagem/);
  });

  it("describeImage retenta 503 usando sleepFn", async () => {
    const sleepCalls: number[] = [];
    let calls = 0;
    const model = fakeModel(() => {
      calls++;
      if (calls === 1) {
        const err: any = new Error("overloaded");
        err.status = 503;
        throw err;
      }
      return "slug_valido";
    });
    const adapter = createGeminiAdapter({
      apiKey: "k",
      modelClient: model,
      sleepFn: async (ms) => {
        sleepCalls.push(ms);
      },
    });

    const result = await adapter.describeImage({
      image: { buffer: Buffer.from("abc"), mimeType: "image/png" },
      prompt: "descreva",
      validate: (raw) => raw.trim(),
    });

    assert.equal(result, "slug_valido");
    assert.equal(model.calls.length, 2);
    assert.deepEqual(sleepCalls, [3000]);
  });

  it("parseJson e toGeminiSchema continuam funcionando", () => {
    const parsed = parseJson<{ slides: unknown[] }>(
      '```json\n{"slides":[1,2]}\n```'
    );
    assert.deepEqual(parsed, { slides: [1, 2] });

    const schema = toGeminiSchema({
      type: "object",
      properties: {
        nome: { type: "string" },
        total: { type: "integer" },
      },
      required: ["nome"],
    });
    assert.equal(schema.type, "object" as any);
    assert.ok(schema.properties?.nome);
    assert.ok(schema.properties?.total);
  });
});
