import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_DRAFT_MODEL,
  buildDraftPrompt,
  generateCommentDraft,
  sanitizeDraft,
} from "../../src/domain/comments/draft.js";
import type { OpenCodeChatOptions } from "../../src/pipeline/opencode.js";

describe("comment draft", () => {
  it("builds a prompt with the account, post, thread and the 150-char limit", () => {
    const prompt = buildDraftPrompt({
      accountUsername: "rebeca",
      postContent: "Look novo no ar",
      comment: { author: "ana", message: "onde compro?" },
      thread: [
        { author: "ana", message: "onde compro?" },
        { author: "rebeca", message: "oi!", isOwner: true },
      ],
    });

    assert.match(prompt, /@rebeca/);
    assert.match(prompt, /Look novo no ar/);
    assert.match(prompt, /@ana: onde compro\?/);
    assert.match(prompt, /eu: oi!/);
    assert.match(prompt, /150 caracteres/);
    assert.match(prompt, /português brasileiro/);
  });

  it("cleans fences, labels, quotes and keeps a single line", () => {
    assert.equal(
      sanitizeDraft('```text\nResposta: "Oi! O link está na bio."\n```'),
      "Oi! O link está na bio."
    );
    assert.equal(
      sanitizeDraft("Rascunho: primeira linha\nsegunda linha"),
      "primeira linha"
    );
  });

  it("truncates long drafts at a word boundary", () => {
    const draft = sanitizeDraft("palavra ".repeat(40), 40);
    assert.ok(draft.length <= 40);
    assert.ok(draft.endsWith("…"));
    assert.ok(!draft.includes("  "));
  });

  it("uses the shared OpenCode client with the default model", async () => {
    let received: OpenCodeChatOptions | undefined;
    const result = await generateCommentDraft(
      { postContent: "post", comment: { author: "ana", message: "oi" } },
      {
        chatFn: async (options) => {
          received = options;
          return { content: "Olá! Obrigada pelo comentário.", model: "fake-model" };
        },
      }
    );

    assert.equal(DEFAULT_DRAFT_MODEL, "deepseek-v4.1-flash");
    assert.equal(result.model, "fake-model");
    assert.equal(result.draft, "Olá! Obrigada pelo comentário.");
    assert.equal(result.error, undefined);
    assert.equal(received?.messages.length, 2);
    assert.match(String(received?.messages[1].content), /oi/);
    assert.equal(received?.temperature, 0.6);
  });

  it("honors a custom model", async () => {
    let received: OpenCodeChatOptions | undefined;
    const result = await generateCommentDraft(
      { comment: { message: "oi" } },
      {
        model: "outro-modelo",
        chatFn: async (options) => {
          received = options;
          return { content: "resposta", model: "outro-modelo" };
        },
      }
    );
    assert.equal(result.model, "outro-modelo");
    assert.equal(received?.model, "outro-modelo");
  });

  it("returns an empty draft instead of throwing when the AI fails", async () => {
    const result = await generateCommentDraft(
      { comment: { message: "oi" } },
      {
        chatFn: async () => {
          throw new Error("OPENCODE_API_KEY ausente");
        },
      }
    );

    assert.equal(result.draft, "");
    assert.equal(result.model, DEFAULT_DRAFT_MODEL);
    assert.match(result.error ?? "", /OPENCODE_API_KEY ausente/);
  });

  it("returns an empty draft when the model answers nothing", async () => {
    const result = await generateCommentDraft(
      { comment: { message: "oi" } },
      { chatFn: async () => ({ content: "   ", model: "fake" }) }
    );

    assert.equal(result.draft, "");
    assert.equal(result.model, "fake");
    assert.match(result.error ?? "", /não retornou um rascunho/);
  });
});
