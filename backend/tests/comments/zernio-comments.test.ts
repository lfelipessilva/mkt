import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { AppError } from "../../src/shared/errors.js";
import {
  ZernioCommentsClient,
  type ZernioCommentsSdk,
} from "../../src/domain/social/providers/zernioComments.js";

type CommentsNamespace = ZernioCommentsSdk["comments"];

function client(overrides: Partial<CommentsNamespace>): ZernioCommentsClient {
  return new ZernioCommentsClient({
    comments: overrides as CommentsNamespace,
  });
}

describe("ZernioCommentsClient", () => {
  it("lists commented posts for one account", async () => {
    let received: Record<string, unknown> | undefined;
    const adapter = client({
      listInboxComments: async (options) => {
        received = options?.query as Record<string, unknown>;
        return {
          data: {
            data: [{ id: "179", platform: "tiktok", accountId: "acc", commentCount: 3 }],
            pagination: { hasMore: false },
          },
        };
      },
    });

    const result = await adapter.listPosts({
      accountId: "acc",
      platform: "tiktok",
      limit: 100,
    });

    assert.deepEqual(received, {
      accountId: "acc",
      platform: "tiktok",
      limit: 100,
    });
    assert.equal(result.data?.[0].id, "179");
  });

  it("reads a thread with accountId, limit, cursor and commentId", async () => {
    let received: unknown;
    const adapter = client({
      getInboxPostComments: async (options) => {
        received = options;
        return {
          data: {
            comments: [{ id: "c1", message: "oi" }],
            pagination: { hasMore: true, cursor: "next" },
          },
        };
      },
    });

    const result = await adapter.getThread("post-1", {
      accountId: "acc",
      limit: 5,
      cursor: "cur",
      commentId: "c1",
    });

    assert.deepEqual(received, {
      path: { postId: "post-1" },
      query: { accountId: "acc", limit: 5, cursor: "cur", commentId: "c1" },
    });
    assert.equal(result.comments?.[0].id, "c1");
  });

  it("translates PLATFORM_LIMITATION into a reconnect message", async () => {
    const adapter = client({
      getInboxPostComments: async () => ({
        error: {
          error: "TikTok developer app does not support this",
          code: "PLATFORM_LIMITATION",
          platform: "tiktok",
        },
      }),
    });

    await assert.rejects(
      () => adapter.getThread("post-1", { accountId: "acc" }),
      (err: unknown) => {
        assert.ok(err instanceof AppError);
        assert.equal(err.code, "platform_limitation");
        assert.equal(err.statusCode, 400);
        assert.match(err.message, /Reconecte esta conta no zernio/);
        return true;
      }
    );
  });

  it("translates PLATFORM_LIMITATION on pin as well", async () => {
    const adapter = client({
      pinInboxComment: async () => ({
        error: { code: "PLATFORM_LIMITATION", error: "not supported" },
      }),
    });

    await assert.rejects(
      () => adapter.pin("post-1", "c1", "acc"),
      (err: unknown) => err instanceof AppError && err.code === "platform_limitation"
    );
  });

  it("keeps other Zernio errors as upstream failures", async () => {
    const adapter = client({
      listInboxComments: async () => ({
        error: { error: "boom", code: "PLATFORM_API_ERROR" },
      }),
    });

    await assert.rejects(
      () => adapter.listPosts(),
      (err: unknown) =>
        err instanceof AppError &&
        err.code === "zernio_comment_error" &&
        err.statusCode === 502 &&
        err.message === "boom"
    );
  });

  it("replies to a comment with accountId and commentId", async () => {
    let received: unknown;
    const adapter = client({
      replyToInboxPost: async (options) => {
        received = options;
        return { data: { success: true, data: { commentId: "new", isReply: true } } };
      },
    });

    const result = await adapter.reply("post-1", {
      accountId: "acc",
      message: "obrigada!",
      commentId: "c1",
    });

    assert.deepEqual(received, {
      path: { postId: "post-1" },
      body: { accountId: "acc", message: "obrigada!", commentId: "c1" },
    });
    assert.equal(result.data?.commentId, "new");
    assert.equal(result.data?.isReply, true);
  });

  it("sends accountId in the body for pin/like/hide and in the query for unpin/unlike/unhide", async () => {
    const calls: Array<{ method: string; options: unknown }> = [];
    const record =
      (method: string) =>
      async (options: unknown): Promise<{ data: Record<string, boolean> }> => {
        calls.push({ method, options });
        return { data: {} };
      };

    const adapter = client({
      pinInboxComment: record("pin"),
      unpinInboxComment: record("unpin"),
      likeInboxComment: record("like"),
      unlikeInboxComment: record("unlike"),
      hideInboxComment: record("hide"),
      unhideInboxComment: record("unhide"),
    });

    await adapter.pin("p", "c", "acc");
    await adapter.unpin("p", "c", "acc");
    await adapter.like("p", "c", "acc");
    await adapter.unlike("p", "c", "acc");
    await adapter.hide("p", "c", "acc");
    await adapter.unhide("p", "c", "acc");

    assert.deepEqual(calls[0].options, {
      path: { postId: "p", commentId: "c" },
      body: { accountId: "acc" },
    });
    assert.deepEqual(calls[1].options, {
      path: { postId: "p", commentId: "c" },
      query: { accountId: "acc" },
    });
    assert.deepEqual(calls[2].options, {
      path: { postId: "p", commentId: "c" },
      body: { accountId: "acc" },
    });
    assert.deepEqual(calls[3].options, {
      path: { postId: "p", commentId: "c" },
      query: { accountId: "acc" },
    });
  });

  it("asks for a Zernio key when none is configured", async () => {
    const previous = process.env.ZERNIO_API_KEY;
    delete process.env.ZERNIO_API_KEY;
    try {
      const adapter = new ZernioCommentsClient();
      await assert.rejects(
        () => adapter.listPosts(),
        (err: unknown) => err instanceof AppError && err.code === "zernio_config"
      );
    } finally {
      if (previous !== undefined) process.env.ZERNIO_API_KEY = previous;
    }
  });
});
