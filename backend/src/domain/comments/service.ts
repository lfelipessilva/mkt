import type { Pool } from "pg";
import { getPool } from "../../shared/db/client.js";
import { getAccount, listAccounts } from "../accounts/store.js";
import type { Account } from "../accounts/schemas.js";
import { AppError } from "../../shared/errors.js";
import { ZernioCommentsClient } from "../social/providers/zernioComments.js";
import {
  latestComment,
  mapCommentThread,
  mapInboxPost,
  mergeCommentStates,
} from "./mapping.js";
import {
  getCommentStates,
  markThreadSeen,
  saveLastComment,
} from "./store.js";
import type {
  CommentInboxFailure,
  CommentInboxList,
  CommentThread,
  CommentedPost,
} from "./types.js";

export interface CommentAccountRef {
  accountId: string;
  externalAccountId: string;
  username: string;
  apiKey?: string;
  enabled: boolean;
}

export type CommentsClientFactory = (
  account: CommentAccountRef
) => ZernioCommentsClient;

export function defaultCommentsClientFactory(
  account: CommentAccountRef
): ZernioCommentsClient {
  return new ZernioCommentsClient(undefined, account.apiKey);
}

function channelUsername(account: Account): string {
  const meta = account.social_account_metadata;
  if (meta && typeof meta === "object" && typeof meta.channel_username === "string") {
    return meta.channel_username.replace(/^@/, "");
  }
  return account.id;
}

export function toCommentAccountRef(account: Account): CommentAccountRef | null {
  const externalAccountId = account.external_account_id?.trim();
  if (!externalAccountId) return null;
  const apiKey = account.zernio_api_key?.trim();
  return {
    accountId: account.id,
    externalAccountId,
    username: channelUsername(account),
    ...(apiKey ? { apiKey } : {}),
    enabled: account.enabled,
  };
}

export async function resolveCommentAccounts(
  poolInstance?: Pool,
  options: { accountId?: string; includeDisabled?: boolean } = {}
): Promise<CommentAccountRef[]> {
  const p = poolInstance || getPool();
  const accounts = options.accountId
    ? [await getAccount(options.accountId, p)].filter(
        (account): account is Account => account !== null
      )
    : await listAccounts(p);

  return accounts
    .filter((account) => options.includeDisabled || account.enabled)
    .map((account) => toCommentAccountRef(account))
    .filter((ref): ref is CommentAccountRef => ref !== null);
}

export interface ListCommentInboxOptions {
  pool?: Pool;
  accountId?: string;
  /** Fetch the newest comment for rows that do not have one stored yet. */
  enrich?: boolean;
  maxEnrich?: number;
  clientFactory?: CommentsClientFactory;
}

/**
 * Lists every commented post across the selected accounts. Account failures
 * are returned per account instead of aborting the whole list.
 */
export async function listCommentInbox(
  options: ListCommentInboxOptions = {}
): Promise<CommentInboxList> {
  const p = options.pool || getPool();
  const factory = options.clientFactory || defaultCommentsClientFactory;
  const accounts = await resolveCommentAccounts(p, { accountId: options.accountId });

  const posts: CommentedPost[] = [];
  const failures: CommentInboxFailure[] = [];
  const seen = new Set<string>();

  for (const account of accounts) {
    try {
      const client = factory(account);
      const response = await client.listPosts({
        accountId: account.externalAccountId,
        platform: "tiktok",
        limit: 100,
        sortBy: "date",
        sortOrder: "desc",
      });
      for (const raw of response.data || []) {
        const post = mapInboxPost(raw, account);
        if (!post) continue;
        const key = `${post.accountId}:${post.id}`;
        if (seen.has(key)) continue;
        seen.add(key);
        posts.push(post);
      }
    } catch (err: unknown) {
      failures.push({
        accountId: account.accountId,
        accountUsername: account.username,
        error: err instanceof Error ? err.message : String(err),
        code: (err as { code?: string })?.code,
      });
    }
  }

  const states = await getCommentStates(
    options.accountId ? { accountId: options.accountId } : {},
    p
  );
  let merged = mergeCommentStates(posts, states);

  merged.sort((a, b) => {
    const timeA = Date.parse(a.createdTime || "") || 0;
    const timeB = Date.parse(b.createdTime || "") || 0;
    if (timeB !== timeA) return timeB - timeA;
    return b.commentCount - a.commentCount;
  });

  if (options.enrich !== false) {
    const limit = options.maxEnrich ?? 10;
    let enriched = 0;
    for (const post of merged) {
      if (enriched >= limit) break;
      if (post.lastComment || post.commentCount === 0) continue;
      const account = accounts.find((item) => item.accountId === post.accountId);
      if (!account) continue;
      enriched++;
      try {
        const client = factory(account);
        const threadResponse = await client.getThread(post.id, {
          accountId: account.externalAccountId,
          limit: 5,
        });
        const latest = latestComment(
          mapCommentThread(threadResponse, {
            postId: post.id,
            accountId: post.accountId,
          }).comments
        );
        if (latest) {
          await saveLastComment(post.accountId, post.id, latest, p);
          post.lastComment = latest;
        }
      } catch {
        // Enrichment is best effort: the list still renders without it.
      }
    }
  }

  return { posts: merged, failures };
}

export interface GetCommentThreadOptions {
  pool?: Pool;
  accountId: string;
  postId: string;
  limit?: number;
  cursor?: string;
  commentId?: string;
  clientFactory?: CommentsClientFactory;
}

export async function getCommentThread(
  options: GetCommentThreadOptions
): Promise<CommentThread> {
  const p = options.pool || getPool();
  const account = await requireCommentAccount(p, options.accountId);
  const client = (options.clientFactory || defaultCommentsClientFactory)(account);

  const response = await client.getThread(options.postId, {
    accountId: account.externalAccountId,
    limit: options.limit ?? 25,
    ...(options.cursor ? { cursor: options.cursor } : {}),
    ...(options.commentId ? { commentId: options.commentId } : {}),
  });

  const thread = mapCommentThread(response, {
    postId: options.postId,
    accountId: options.accountId,
  });

  const latest = latestComment(thread.comments);
  if (latest) {
    await saveLastComment(options.accountId, options.postId, latest, p);
  }

  return thread;
}

async function requireCommentAccount(
  pool: Pool,
  accountId: string
): Promise<CommentAccountRef> {
  const account = await getAccount(accountId, pool);
  if (!account) {
    throw new AppError(`Conta '${accountId}' não encontrada`, 404, "not_found");
  }
  const ref = toCommentAccountRef(account);
  if (!ref) {
    throw new AppError(
      `A conta '${accountId}' não está vinculada a uma conta do zernio. Sincronize as contas em Integrações.`,
      400,
      "account_not_linked"
    );
  }
  return ref;
}

async function withCommentClient<T>(
  accountId: string,
  pool: Pool,
  clientFactory: CommentsClientFactory | undefined,
  action: (account: CommentAccountRef, client: ZernioCommentsClient) => Promise<T>
): Promise<T> {
  const account = await requireCommentAccount(pool, accountId);
  const client = (clientFactory || defaultCommentsClientFactory)(account);
  return action(account, client);
}

export interface CommentWriteOptions {
  pool?: Pool;
  accountId: string;
  postId: string;
  commentId?: string;
  clientFactory?: CommentsClientFactory;
}

export async function replyToComment(
  options: CommentWriteOptions & { message: string }
): Promise<{ commentId?: string; isReply?: boolean }> {
  const message = options.message.trim();
  if (!message) {
    throw new AppError("A resposta não pode ser vazia", 400, "validation_error");
  }
  return withCommentClient(
    options.accountId,
    options.pool || getPool(),
    options.clientFactory,
    async (account, client) => {
      const response = await client.reply(options.postId, {
        accountId: account.externalAccountId,
        message,
        ...(options.commentId ? { commentId: options.commentId } : {}),
      });
      return {
        commentId: response.data?.commentId ?? response.commentId,
        isReply: response.data?.isReply,
      };
    }
  );
}

export async function pinComment(
  options: CommentWriteOptions & { pinned: boolean }
): Promise<{ pinned: boolean }> {
  if (!options.commentId) {
    throw new AppError("commentId é obrigatório", 400, "validation_error");
  }
  return withCommentClient(
    options.accountId,
    options.pool || getPool(),
    options.clientFactory,
    async (account, client) => {
      const response = options.pinned
        ? await client.pin(options.postId, options.commentId!, account.externalAccountId)
        : await client.unpin(options.postId, options.commentId!, account.externalAccountId);
      return { pinned: response.pinned ?? options.pinned };
    }
  );
}

export async function likeComment(
  options: CommentWriteOptions & { liked: boolean }
): Promise<{ liked: boolean }> {
  if (!options.commentId) {
    throw new AppError("commentId é obrigatório", 400, "validation_error");
  }
  return withCommentClient(
    options.accountId,
    options.pool || getPool(),
    options.clientFactory,
    async (account, client) => {
      const response = options.liked
        ? await client.like(options.postId, options.commentId!, account.externalAccountId)
        : await client.unlike(options.postId, options.commentId!, account.externalAccountId);
      return { liked: response.liked ?? options.liked };
    }
  );
}

export async function hideComment(
  options: CommentWriteOptions & { hidden: boolean }
): Promise<{ hidden: boolean }> {
  if (!options.commentId) {
    throw new AppError("commentId é obrigatório", 400, "validation_error");
  }
  return withCommentClient(
    options.accountId,
    options.pool || getPool(),
    options.clientFactory,
    async (account, client) => {
      const response = options.hidden
        ? await client.hide(options.postId, options.commentId!, account.externalAccountId)
        : await client.unhide(options.postId, options.commentId!, account.externalAccountId);
      return { hidden: response.hidden ?? options.hidden };
    }
  );
}

export async function markCommentThreadSeen(options: {
  pool?: Pool;
  accountId: string;
  postId: string;
  commentCount?: number;
}): Promise<void> {
  await markThreadSeen(
    options.accountId,
    options.postId,
    options.commentCount,
    options.pool || getPool()
  );
}
