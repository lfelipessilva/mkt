import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  buildImageNamePrompt,
  fallbackImageSlug,
  generateImageName,
  toImageSlug,
  type OpenCodeChatFn,
} from "../../src/pipeline/imageNaming.js";
import { OPENCODE_DEFAULT_MODEL } from "../../src/pipeline/opencode.js";

function fakeChat(slug: string): OpenCodeChatFn {
  return async () => ({ content: slug, model: OPENCODE_DEFAULT_MODEL });
}

function failingChat(message = "modelo offline"): OpenCodeChatFn {
  return async () => {
    throw new Error(message);
  };
}

describe("image naming", () => {
  it("sanitizes accents, punctuation and spaces into a slug", () => {
    assert.equal(
      toImageSlug("  Homem selfie no elevador, estilo!  "),
      "homem_selfie_no_elevador_estilo"
    );
    assert.equal(
      toImageSlug("`casal_cozinha_café_manhã.jpg`"),
      "casal_cozinha_cafe_manha"
    );
    assert.equal(toImageSlug("nome: mulher no mercado"), "mulher_no_mercado");
  });

  it("caps the slug length without leaving a trailing underscore", () => {
    const slug = toImageSlug("a".repeat(80));
    assert.equal(slug.length, 64);
    assert.equal(slug.endsWith("_"), false);
  });

  it("falls back to the original filename when the slug is empty", () => {
    assert.equal(fallbackImageSlug("IMG_1234.JPG"), "img_1234");
    assert.match(fallbackImageSlug(""), /^imagem_\d+$/);
  });

  it("builds a prompt with scope and category context", () => {
    const prompt = buildImageNamePrompt("single_man", "cover");
    assert.match(prompt, /escopo=single_man/);
    assert.match(prompt, /categoria=cover/);
    assert.match(prompt, /comece com "homem"/);
  });

  it("uses the AI slug when the model responds", async () => {
    const result = await generateImageName({
      buffer: Buffer.from("fake-image"),
      mimeType: "image/jpeg",
      scope: "single_man",
      category: "cover",
      originalFilename: "foto.jpg",
      chatFn: fakeChat("Homem Selfie Elevador Estilo"),
    });

    assert.deepEqual(result, {
      slug: "homem_selfie_elevador_estilo",
      usedAI: true,
    });
  });

  it("sends the image as an image_url data URL to the shared client", async () => {
    let received: Parameters<OpenCodeChatFn>[0] | undefined;
    const chatFn: OpenCodeChatFn = async (options) => {
      received = options;
      return { content: "mulher mercado carrinho", model: OPENCODE_DEFAULT_MODEL };
    };

    await generateImageName({
      buffer: Buffer.from("fake-image"),
      mimeType: "image/webp",
      scope: "single_woman",
      category: "random",
      originalFilename: "foto.webp",
      chatFn,
    });

    const content = received?.messages[0].content;
    assert.ok(Array.isArray(content));
    assert.deepEqual(content[1], {
      type: "image_url",
      image_url: {
        url: `data:image/webp;base64,${Buffer.from("fake-image").toString("base64")}`,
      },
    });
  });

  it("falls back safely when the model fails", async () => {
    const result = await generateImageName({
      buffer: Buffer.from("fake-image"),
      mimeType: "image/jpeg",
      scope: "single_woman",
      category: "cover",
      originalFilename: "minha foto.png",
      chatFn: failingChat(),
    });

    assert.equal(result.slug, "minha_foto");
    assert.equal(result.usedAI, false);
    assert.match(result.error ?? "", /modelo offline/);
  });

  it("falls back when no API key is configured", async () => {
    const result = await generateImageName({
      buffer: Buffer.from("fake-image"),
      mimeType: "image/jpeg",
      scope: "shared",
      category: "random",
      originalFilename: "cafe.jpg",
      apiKey: "",
      env: {},
    });

    assert.equal(result.slug, "cafe");
    assert.equal(result.usedAI, false);
    assert.match(result.error ?? "", /OPENCODE_API_KEY/);
  });
});
