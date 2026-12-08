import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  buildCommentNotification,
  buildCommentThreadUrl,
  buildPostUrl,
  notifyNewComments,
} from "../../src/domain/comments/notify.js";

describe("comment notifications", () => {
  it("builds an encoded deep link to the thread in the panel", () => {
    assert.equal(
      buildCommentThreadUrl("https://painel.example.com/", "rebeca", "post 1"),
      "https://painel.example.com/comentarios?post=post%201&account=rebeca"
    );
    assert.equal(buildCommentThreadUrl("", "a", "p"), null);
    assert.equal(buildCommentThreadUrl(null, "a", "p"), null);
  });

  it("prefers the API permalink and falls back to a TikTok video URL", () => {
    assert.equal(
      buildPostUrl("179", "https://www.tiktok.com/@a/video/1", "a"),
      "https://www.tiktok.com/@a/video/1"
    );
    assert.equal(
      buildPostUrl("179", null, "@rebeca"),
      "https://www.tiktok.com/@rebeca/video/179"
    );
    assert.equal(buildPostUrl("zernio-id", null, "rebeca"), null);
  });

  it("renders the post, latest comment and both buttons", () => {
    const { text, keyboard } = buildCommentNotification(
      {
        accountId: "rebeca",
        accountUsername: "rebeca",
        postId: "179",
        postContent: "Look novo <no ar>",
        commentCount: 4,
        newCommentCount: 2,
        latestComment: { author: "@ana", message: "amei & quero" },
      },
      "https://painel.example.com"
    );

    assert.match(text, /Novo comentário/);
    assert.match(text, /@rebeca/);
    assert.match(text, /Look novo &lt;no ar&gt;/);
    assert.match(text, /@ana/);
    assert.match(text, /amei &amp; quero/);
    assert.match(text, /4 comentário\(s\)/);
    assert.match(text, /2 novo\(s\)/);

    const buttons = keyboard.inline_keyboard[0];
    assert.equal(buttons.length, 2);
    assert.equal(buttons[1].url, "https://painel.example.com/comentarios?post=179&account=rebeca");
  });

  it("sends through Telegram when a chat id and api are provided", async () => {
    const sent: Array<{ chatId: string | number; text: string }> = [];
    const count = await notifyNewComments(
      [
        {
          accountId: "rebeca",
          postId: "179",
          commentCount: 1,
          newCommentCount: 1,
        },
      ],
      {
        chatId: "42",
        telegramApi: {
          sendMessage: async (chatId, text) => {
            sent.push({ chatId, text });
          },
        },
      }
    );

    assert.equal(count, 1);
    assert.equal(sent.length, 1);
    assert.equal(sent[0].chatId, "42");
  });

  it("is a silent no-op without a chat id", async () => {
    const count = await notifyNewComments(
      [{ accountId: "a", postId: "p", commentCount: 1, newCommentCount: 1 }],
      { chatId: null, telegramApi: { sendMessage: async () => {} } }
    );
    assert.equal(count, 0);
  });
});
