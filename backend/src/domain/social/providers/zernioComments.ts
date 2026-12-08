import { Zernio } from "@zernio/node";
import { AppError } from "../../../shared/errors.js";
import {
  translateZernioCommentError,
  type ZernioCommentError,
  type ZernioCommentThreadResponse,
  type ZernioInboxPost,
} from "../../comments/mapping.js";

export interface ZernioInboxListResponse {
  data?: ZernioInboxPost[];
  pagination?: { hasMore?: boolean; nextCursor?: string | null };
  meta?: Record<string, unknown>;
}

export interface ZernioCommentWriteResponse {
  status?: string;
  success?: boolean;
  commentId?: string;
  pinned?: boolean;
  liked?: boolean;
  hidden?: boolean;
  platform?: string;
  data?: { commentId?: string; isReply?: boolean };
}

export interface ZernioInboxListQuery {
  profileId?: string;
  platform?: string;
  minComments?: number;
  since?: string;
  sortBy?: string;
  sortOrder?: string;
  limit?: number;
  view?: string;
  cursor?: string;
  accountId?: string;
}

export interface ZernioThreadQuery {
  accountId: string;
  limit?: number;
  cursor?: string;
  commentId?: string;
  view?: string;
}

/**
 * The comments slice of the Zernio SDK. Declared locally so tests can inject a
 * fake without having to implement every namespace of the real client.
 */
export interface ZernioCommentsSdk {
  comments: {
    listInboxComments(options?: { query?: ZernioInboxListQuery }): Promise<{
      data?: ZernioInboxListResponse;
      error?: ZernioCommentError;
    }>;
    getInboxPostComments(options: {
      path: { postId: string };
      query: ZernioThreadQuery;
    }): Promise<{ data?: ZernioCommentThreadResponse; error?: ZernioCommentError }>;
    replyToInboxPost(options: {
      path: { postId: string };
      body: { accountId: string; message: string; commentId?: string };
    }): Promise<{ data?: ZernioCommentWriteResponse; error?: ZernioCommentError }>;
    pinInboxComment(options: {
      path: { postId: string; commentId: string };
      body: { accountId: string };
    }): Promise<{ data?: ZernioCommentWriteResponse; error?: ZernioCommentError }>;
    unpinInboxComment(options: {
      path: { postId: string; commentId: string };
      query: { accountId: string };
    }): Promise<{ data?: ZernioCommentWriteResponse; error?: ZernioCommentError }>;
    likeInboxComment(options: {
      path: { postId: string; commentId: string };
      body: { accountId: string };
    }): Promise<{ data?: ZernioCommentWriteResponse; error?: ZernioCommentError }>;
    unlikeInboxComment(options: {
      path: { postId: string; commentId: string };
      query: { accountId: string };
    }): Promise<{ data?: ZernioCommentWriteResponse; error?: ZernioCommentError }>;
    hideInboxComment(options: {
      path: { postId: string; commentId: string };
      body: { accountId: string };
    }): Promise<{ data?: ZernioCommentWriteResponse; error?: ZernioCommentError }>;
    unhideInboxComment(options: {
      path: { postId: string; commentId: string };
      query: { accountId: string };
    }): Promise<{ data?: ZernioCommentWriteResponse; error?: ZernioCommentError }>;
  };
}

function unwrap<T>(
  result: { data?: T; error?: ZernioCommentError },
  fallback: string
): T {
  if (result.error) throw translateZernioCommentError(result.error, fallback);
  return (result.data ?? {}) as T;
}

export class ZernioCommentsClient {
  constructor(
    private readonly client?: ZernioCommentsSdk,
    readonly apiKey?: string
  ) {}

  private sdk(): ZernioCommentsSdk {
    if (this.client) return this.client;
    const apiKey = this.apiKey?.trim() || process.env.ZERNIO_API_KEY;
    if (!apiKey) {
      throw new AppError("ZERNIO_API_KEY is not configured", 400, "zernio_config");
    }
    return new Zernio({ apiKey }) as unknown as ZernioCommentsSdk;
  }

  async listPosts(
    query: ZernioInboxListQuery = {}
  ): Promise<ZernioInboxListResponse> {
    const result = await this.sdk().comments.listInboxComments({ query });
    return unwrap(result, "Falha ao listar posts com comentários no zernio");
  }

  async getThread(
    postId: string,
    query: ZernioThreadQuery
  ): Promise<ZernioCommentThreadResponse> {
    const result = await this.sdk().comments.getInboxPostComments({
      path: { postId },
      query,
    });
    return unwrap(result, "Falha ao carregar a thread de comentários no zernio");
  }

  async reply(
    postId: string,
    body: { accountId: string; message: string; commentId?: string }
  ): Promise<ZernioCommentWriteResponse> {
    const result = await this.sdk().comments.replyToInboxPost({
      path: { postId },
      body,
    });
    return unwrap(result, "Falha ao responder o comentário no zernio");
  }

  async pin(
    postId: string,
    commentId: string,
    accountId: string
  ): Promise<ZernioCommentWriteResponse> {
    const result = await this.sdk().comments.pinInboxComment({
      path: { postId, commentId },
      body: { accountId },
    });
    return unwrap(result, "Falha ao fixar o comentário no zernio");
  }

  async unpin(
    postId: string,
    commentId: string,
    accountId: string
  ): Promise<ZernioCommentWriteResponse> {
    const result = await this.sdk().comments.unpinInboxComment({
      path: { postId, commentId },
      query: { accountId },
    });
    return unwrap(result, "Falha ao desafixar o comentário no zernio");
  }

  async like(
    postId: string,
    commentId: string,
    accountId: string
  ): Promise<ZernioCommentWriteResponse> {
    const result = await this.sdk().comments.likeInboxComment({
      path: { postId, commentId },
      body: { accountId },
    });
    return unwrap(result, "Falha ao curtir o comentário no zernio");
  }

  async unlike(
    postId: string,
    commentId: string,
    accountId: string
  ): Promise<ZernioCommentWriteResponse> {
    const result = await this.sdk().comments.unlikeInboxComment({
      path: { postId, commentId },
      query: { accountId },
    });
    return unwrap(result, "Falha ao remover a curtida do comentário no zernio");
  }

  async hide(
    postId: string,
    commentId: string,
    accountId: string
  ): Promise<ZernioCommentWriteResponse> {
    const result = await this.sdk().comments.hideInboxComment({
      path: { postId, commentId },
      body: { accountId },
    });
    return unwrap(result, "Falha ao ocultar o comentário no zernio");
  }

  async unhide(
    postId: string,
    commentId: string,
    accountId: string
  ): Promise<ZernioCommentWriteResponse> {
    const result = await this.sdk().comments.unhideInboxComment({
      path: { postId, commentId },
      query: { accountId },
    });
    return unwrap(result, "Falha ao reexibir o comentário no zernio");
  }
}
