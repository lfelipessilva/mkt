import { AppError } from "../../shared/errors.js";
import type {
  CommentAuthor,
  CommentAttachment,
  CommentInboxState,
  CommentItem,
  CommentedPost,
  CommentThread,
  LastComment,
} from "./types.js";

/** Error payload returned by the Zernio SDK (`error` field of the result). */
export interface ZernioCommentError {
  error?: string;
  message?: string;
  code?: string;
  type?: string;
  platform?: string;
  param?: string;
}

export interface ZernioInboxPost {
  id?: string;
  platform?: string;
  accountId?: string;
  accountUsername?: string;
  content?: string;
  picture?: string | null;
  permalink?: string | null;
  createdTime?: string;
  commentCount?: number;
  likeCount?: number;
}

export interface ZernioCommentAuthor {
  id?: string;
  name?: string;
  username?: string;
  picture?: string | null;
  isOwner?: boolean;
}

export interface ZernioComment {
  id?: string;
  message?: string;
  createdTime?: string;
  from?: ZernioCommentAuthor;
  likeCount?: number;
  replyCount?: number;
  platform?: string;
  url?: string | null;
  replies?: ZernioComment[];
  canReply?: boolean;
  canDelete?: boolean;
  canHide?: boolean;
  canLike?: boolean;
  isHidden?: boolean;
  isLiked?: boolean;
  attachment?: {
    type?: string;
    imageUrl?: string | null;
    url?: string | null;
  } | null;
  parentId?: string | null;
}

export interface ZernioCommentThreadResponse {
  status?: string;
  comments?: ZernioComment[];
  post?: Record<string, unknown> | null;
  comment?: ZernioComment | null;
  pagination?: { hasMore?: boolean; cursor?: string | null };
  meta?: Record<string, unknown>;
}

function cleanString(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function cleanCount(value: unknown): number {
  const count = Number(value);
  return Number.isFinite(count) && count > 0 ? Math.floor(count) : 0;
}

/**
 * Turns a Zernio comments error into an AppError. Developer-app TikTok
 * connections answer `PLATFORM_LIMITATION`; that is translated into the
 * actionable "reconnect in zernio" message instead of the raw platform code.
 */
export function translateZernioCommentError(
  error: ZernioCommentError | undefined,
  fallback = "Falha ao consultar comentários no zernio"
): AppError {
  const rawMessage = cleanString(error?.error) || cleanString(error?.message) || fallback;
  const code = cleanString(error?.code);

  if (code === "PLATFORM_LIMITATION") {
    return new AppError(
      "Reconecte esta conta no zernio para liberar comentários.",
      400,
      "platform_limitation",
      { cause: error }
    );
  }

  if (code === "account_read_only") {
    return new AppError(
      "Esta conta está conectada ao zernio somente para leitura. Reconecte-a com permissão de comentários.",
      403,
      "account_read_only",
      { cause: error }
    );
  }

  if (error?.type === "rate_limit_error" || code === "RATE_LIMITED") {
    return new AppError(rawMessage, 429, "zernio_rate_limited", { cause: error });
  }

  return new AppError(rawMessage, 502, "zernio_comment_error", { cause: error });
}

export function mapInboxPost(
  raw: ZernioInboxPost,
  account: { accountId: string; externalAccountId: string }
): CommentedPost | null {
  const id = cleanString(raw.id);
  if (!id) return null;

  const username = cleanString(raw.accountUsername).replace(/^@/, "");
  return {
    id,
    platform: cleanString(raw.platform) || "tiktok",
    accountId: account.accountId,
    externalAccountId: cleanString(raw.accountId) || account.externalAccountId,
    accountUsername: username || undefined,
    content: cleanString(raw.content) || undefined,
    picture: raw.picture ?? null,
    permalink: raw.permalink ?? null,
    createdTime: cleanString(raw.createdTime) || undefined,
    commentCount: cleanCount(raw.commentCount),
    likeCount: cleanCount(raw.likeCount),
    newCommentCount: 0,
    lastComment: null,
  };
}

function mapAuthor(raw: ZernioCommentAuthor | undefined): CommentAuthor | undefined {
  if (!raw) return undefined;
  const id = cleanString(raw.id);
  const name = cleanString(raw.name);
  const username = cleanString(raw.username);
  if (!id && !name && !username) return undefined;
  return {
    ...(id ? { id } : {}),
    ...(name ? { name } : {}),
    ...(username ? { username } : {}),
    picture: raw.picture ?? null,
    ...(raw.isOwner !== undefined ? { isOwner: raw.isOwner } : {}),
  };
}

function mapAttachment(
  raw: ZernioComment["attachment"]
): CommentAttachment | null {
  if (!raw) return null;
  const type = cleanString(raw.type);
  const imageUrl = cleanString(raw.imageUrl);
  const url = cleanString(raw.url);
  if (!type && !imageUrl && !url) return null;
  return {
    ...(type ? { type } : {}),
    imageUrl: imageUrl || null,
    url: url || null,
  };
}

export function mapComment(raw: ZernioComment): CommentItem | null {
  const id = cleanString(raw.id);
  if (!id) return null;

  const replies = (raw.replies || [])
    .map((reply) => mapComment(reply))
    .filter((reply): reply is CommentItem => reply !== null);

  return {
    id,
    message: cleanString(raw.message),
    createdTime: cleanString(raw.createdTime) || undefined,
    author: mapAuthor(raw.from),
    likeCount: cleanCount(raw.likeCount),
    replyCount: cleanCount(raw.replyCount),
    replies,
    platform: cleanString(raw.platform) || undefined,
    url: raw.url ?? null,
    ...(raw.canReply !== undefined ? { canReply: raw.canReply } : {}),
    ...(raw.canDelete !== undefined ? { canDelete: raw.canDelete } : {}),
    ...(raw.canHide !== undefined ? { canHide: raw.canHide } : {}),
    ...(raw.canLike !== undefined ? { canLike: raw.canLike } : {}),
    ...(raw.isHidden !== undefined ? { isHidden: raw.isHidden } : {}),
    ...(raw.isLiked !== undefined ? { isLiked: raw.isLiked } : {}),
    attachment: mapAttachment(raw.attachment),
    parentId: raw.parentId ?? null,
  };
}

export function mapCommentThread(
  data: ZernioCommentThreadResponse,
  target: { postId: string; accountId: string }
): CommentThread {
  const comments = (data.comments || [])
    .map((comment) => mapComment(comment))
    .filter((comment): comment is CommentItem => comment !== null);

  // When `commentId` is passed, Facebook/Instagram return the requested comment
  // in `comment` and its replies in `comments`.
  const meta = data.meta || {};
  const requested = data.comment ? mapComment(data.comment) : null;
  if (requested) {
    return {
      postId: target.postId,
      accountId: target.accountId,
      platform: typeof meta.platform === "string" ? meta.platform : undefined,
      comments: [
        {
          ...requested,
          replies: comments.length ? comments : requested.replies,
        },
      ],
      post: data.post ?? null,
      hasMore: Boolean(data.pagination?.hasMore),
      cursor: data.pagination?.cursor ?? null,
      meta,
    };
  }

  return {
    postId: target.postId,
    accountId: target.accountId,
    platform: typeof meta.platform === "string" ? meta.platform : undefined,
    comments,
    post: data.post ?? null,
    hasMore: Boolean(data.pagination?.hasMore),
    cursor: data.pagination?.cursor ?? null,
    meta,
  };
}

/** Depth-first flattening of a comment tree. */
export function flattenComments(comments: CommentItem[]): CommentItem[] {
  const flat: CommentItem[] = [];
  const walk = (items: CommentItem[]) => {
    for (const item of items) {
      flat.push(item);
      if (item.replies?.length) walk(item.replies);
    }
  };
  walk(comments);
  return flat;
}

export function authorLabel(author: CommentAuthor | undefined): string | undefined {
  if (!author) return undefined;
  if (author.username) return `@${author.username.replace(/^@/, "")}`;
  return author.name || author.id || undefined;
}

/** Newest comment of a thread, replies included, by `createdTime`. */
export function latestComment(comments: CommentItem[]): LastComment | null {
  const flat = flattenComments(comments);
  if (flat.length === 0) return null;

  const withTime = flat
    .map((comment) => ({ comment, time: Date.parse(comment.createdTime || "") }))
    .filter((entry) => Number.isFinite(entry.time));

  const picked =
    withTime.length > 0
      ? withTime.sort((a, b) => b.time - a.time)[0].comment
      : flat[0];

  return {
    id: picked.id,
    text: picked.message,
    author: authorLabel(picked.author),
    createdTime: picked.createdTime,
  };
}

export function stateKey(accountId: string, postId: string): string {
  return `${accountId}:${postId}`;
}

export function indexCommentStates(
  states: CommentInboxState[]
): Map<string, CommentInboxState> {
  const map = new Map<string, CommentInboxState>();
  for (const state of states) map.set(stateKey(state.accountId, state.postId), state);
  return map;
}

/**
 * Adds the new-comment counter (known minus seen) and the last remembered
 * comment to each post. Never mutates the input.
 */
export function mergeCommentStates(
  posts: CommentedPost[],
  states: CommentInboxState[]
): CommentedPost[] {
  const byKey = indexCommentStates(states);
  return posts.map((post) => {
    const state = byKey.get(stateKey(post.accountId, post.id));
    if (!state) return { ...post, newCommentCount: 0 };
    return {
      ...post,
      newCommentCount: Math.max(0, post.commentCount - state.seenCommentCount),
      lastComment:
        state.lastCommentText
          ? {
              id: state.lastCommentId ?? undefined,
              text: state.lastCommentText,
              author: state.lastCommentAuthor ?? undefined,
              createdTime: state.lastCommentAt ?? undefined,
            }
          : post.lastComment ?? null,
    };
  });
}

/** Posts that received at least one comment since the thread was last opened. */
export function filterPostsWithNewComments(posts: CommentedPost[]): CommentedPost[] {
  return posts.filter((post) => post.newCommentCount > 0);
}

export interface CommentCountDiff {
  post: CommentedPost;
  previousKnown: number;
  /** True the first time this post is polled: recorded as baseline, not alerted. */
  isFirstSeen: boolean;
  /** Comments beyond what was already notified. */
  unnotified: number;
}

/**
 * Compares the current comment count of each post with the persisted state.
 * A post seen for the first time only establishes a baseline, so deploying the
 * poller never floods Telegram with old comments.
 */
export function diffCommentCounts(
  posts: CommentedPost[],
  states: CommentInboxState[]
): CommentCountDiff[] {
  const byKey = indexCommentStates(states);
  return posts.map((post) => {
    const state = byKey.get(stateKey(post.accountId, post.id));
    if (!state) {
      return { post, previousKnown: post.commentCount, isFirstSeen: true, unnotified: 0 };
    }
    return {
      post,
      previousKnown: state.knownCommentCount,
      isFirstSeen: false,
      unnotified: Math.max(0, post.commentCount - state.lastNotifiedCommentCount),
    };
  });
}
