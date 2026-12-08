import type { FastifyPluginAsync } from "fastify";
import { AppError } from "../../shared/errors.js";
import {
  getCommentThread,
  hideComment,
  likeComment,
  listCommentInbox,
  markCommentThreadSeen,
  pinComment,
  replyToComment,
  resolveCommentAccounts,
} from "./service.js";
import { authorLabel, flattenComments } from "./mapping.js";
import { generateCommentDraft, type CommentChatFn } from "./draft.js";

export interface CommentsRoutesOptions {
  chatFn?: CommentChatFn;
}

function requiredString(value: unknown, name: string): string {
  if (typeof value !== "string" || !value.trim()) {
    throw new AppError(`${name} é obrigatório`, 400, "validation_error");
  }
  return value.trim();
}

function optionalString(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  return value.trim() || undefined;
}

function parseLimit(value: unknown, fallback = 25): number {
  if (value === undefined) return fallback;
  const limit = Number(value);
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
    throw new AppError("limit deve ser um inteiro entre 1 e 100", 400, "validation_error");
  }
  return limit;
}

function bodyOf(request: { body?: unknown }): Record<string, unknown> {
  const body = request.body;
  return body && typeof body === "object" ? (body as Record<string, unknown>) : {};
}

export const commentsRoutes: FastifyPluginAsync<CommentsRoutesOptions> = async (
  app,
  options
) => {
  // GET /api/v1/comments?accountId=&enrich=
  app.get("/", async (request, reply) => {
    const query = request.query as Record<string, unknown>;
    const accountId = optionalString(query.accountId);
    const result = await listCommentInbox({
      ...(accountId ? { accountId } : {}),
      enrich: query.enrich !== "false",
    });
    return reply.send(result);
  });

  // GET /api/v1/comments/posts/:postId?accountId=&limit=&cursor=&commentId=
  app.get("/posts/:postId", async (request, reply) => {
    const { postId } = request.params as { postId: string };
    const query = request.query as Record<string, unknown>;
    const accountId = requiredString(query.accountId, "accountId");
    const thread = await getCommentThread({
      accountId,
      postId,
      limit: parseLimit(query.limit),
      ...(optionalString(query.cursor) ? { cursor: optionalString(query.cursor)! } : {}),
      ...(optionalString(query.commentId)
        ? { commentId: optionalString(query.commentId)! }
        : {}),
    });
    return reply.send(thread);
  });

  // POST /api/v1/comments/posts/:postId/seen
  app.post("/posts/:postId/seen", async (request, reply) => {
    const { postId } = request.params as { postId: string };
    const body = bodyOf(request);
    const accountId = requiredString(body.accountId, "accountId");
    const commentCount =
      body.commentCount === undefined ? undefined : Number(body.commentCount);
    if (
      commentCount !== undefined &&
      (!Number.isFinite(commentCount) || commentCount < 0)
    ) {
      throw new AppError("commentCount inválido", 400, "validation_error");
    }
    await markCommentThreadSeen({ accountId, postId, commentCount });
    return reply.send({ ok: true });
  });

  // POST /api/v1/comments/posts/:postId/reply
  app.post("/posts/:postId/reply", async (request, reply) => {
    const { postId } = request.params as { postId: string };
    const body = bodyOf(request);
    const result = await replyToComment({
      accountId: requiredString(body.accountId, "accountId"),
      postId,
      message: requiredString(body.message, "message"),
      ...(optionalString(body.commentId)
        ? { commentId: optionalString(body.commentId)! }
        : {}),
    });
    return reply.send({ ok: true, ...result });
  });

  // POST|DELETE /api/v1/comments/posts/:postId/:commentId/pin
  app.post("/posts/:postId/:commentId/pin", async (request, reply) => {
    const { postId, commentId } = request.params as {
      postId: string;
      commentId: string;
    };
    const body = bodyOf(request);
    const result = await pinComment({
      accountId: requiredString(body.accountId, "accountId"),
      postId,
      commentId,
      pinned: true,
    });
    return reply.send({ ok: true, ...result });
  });

  app.delete("/posts/:postId/:commentId/pin", async (request, reply) => {
    const { postId, commentId } = request.params as {
      postId: string;
      commentId: string;
    };
    const query = request.query as Record<string, unknown>;
    const result = await pinComment({
      accountId: requiredString(query.accountId, "accountId"),
      postId,
      commentId,
      pinned: false,
    });
    return reply.send({ ok: true, ...result });
  });

  // POST|DELETE /api/v1/comments/posts/:postId/:commentId/like
  app.post("/posts/:postId/:commentId/like", async (request, reply) => {
    const { postId, commentId } = request.params as {
      postId: string;
      commentId: string;
    };
    const body = bodyOf(request);
    const result = await likeComment({
      accountId: requiredString(body.accountId, "accountId"),
      postId,
      commentId,
      liked: true,
    });
    return reply.send({ ok: true, ...result });
  });

  app.delete("/posts/:postId/:commentId/like", async (request, reply) => {
    const { postId, commentId } = request.params as {
      postId: string;
      commentId: string;
    };
    const query = request.query as Record<string, unknown>;
    const result = await likeComment({
      accountId: requiredString(query.accountId, "accountId"),
      postId,
      commentId,
      liked: false,
    });
    return reply.send({ ok: true, ...result });
  });

  // POST|DELETE /api/v1/comments/posts/:postId/:commentId/hide
  app.post("/posts/:postId/:commentId/hide", async (request, reply) => {
    const { postId, commentId } = request.params as {
      postId: string;
      commentId: string;
    };
    const body = bodyOf(request);
    const result = await hideComment({
      accountId: requiredString(body.accountId, "accountId"),
      postId,
      commentId,
      hidden: true,
    });
    return reply.send({ ok: true, ...result });
  });

  app.delete("/posts/:postId/:commentId/hide", async (request, reply) => {
    const { postId, commentId } = request.params as {
      postId: string;
      commentId: string;
    };
    const query = request.query as Record<string, unknown>;
    const result = await hideComment({
      accountId: requiredString(query.accountId, "accountId"),
      postId,
      commentId,
      hidden: false,
    });
    return reply.send({ ok: true, ...result });
  });

  // POST /api/v1/comments/draft
  app.post("/draft", async (request, reply) => {
    const body = bodyOf(request);
    const accountId = requiredString(body.accountId, "accountId");
    const postId = requiredString(body.postId, "postId");
    const commentId = optionalString(body.commentId);
    const postContent = optionalString(body.postContent);

    const [account] = await resolveCommentAccounts(undefined, {
      accountId,
      includeDisabled: true,
    });

    const thread = await getCommentThread({ accountId, postId });
    const flat = flattenComments(thread.comments);
    const target = commentId
      ? flat.find((comment) => comment.id === commentId)
      : flat[0];

    const result = await generateCommentDraft(
      {
        accountUsername: account?.username,
        postContent:
          postContent ||
          (typeof thread.post?.text === "string"
            ? (thread.post.text as string)
            : undefined),
        comment: target
          ? { author: authorLabel(target.author), message: target.message }
          : undefined,
        thread: flat.slice(-10).map((comment) => ({
          author: authorLabel(comment.author),
          message: comment.message,
          isOwner: comment.author?.isOwner,
        })),
      },
      { chatFn: options.chatFn }
    );

    return reply.send(result);
  });
};
