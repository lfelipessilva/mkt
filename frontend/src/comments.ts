import type { CommentAuthor, CommentItem, CommentPostSummary } from "./types";

/** Keeps the posts of the account currently selected in the sidebar. */
export function filterCommentPostsByAccount(
  posts: CommentPostSummary[],
  selectedAccountId: string
): CommentPostSummary[] {
  if (!selectedAccountId || selectedAccountId === "all") return posts;
  return posts.filter((post) => post.accountId === selectedAccountId);
}

export function totalNewComments(posts: CommentPostSummary[]): number {
  return posts.reduce((total, post) => total + Math.max(0, post.newCommentCount), 0);
}

export function filterCommentPostsWithNew(
  posts: CommentPostSummary[],
  onlyNew: boolean
): CommentPostSummary[] {
  return onlyNew ? posts.filter((post) => post.newCommentCount > 0) : posts;
}

/** New comments first, then the most recent post. */
export function sortCommentPosts(posts: CommentPostSummary[]): CommentPostSummary[] {
  return [...posts].sort((a, b) => {
    if (b.newCommentCount !== a.newCommentCount) {
      return b.newCommentCount - a.newCommentCount;
    }
    const timeA = Date.parse(a.createdTime || "") || 0;
    const timeB = Date.parse(b.createdTime || "") || 0;
    return timeB - timeA;
  });
}

export function formatCommentAuthor(author?: CommentAuthor | null): string {
  if (!author) return "Anônimo";
  if (author.username) return `@${author.username.replace(/^@/, "")}`;
  return author.name || author.id || "Anônimo";
}

export function formatCommentExcerpt(text?: string, max = 120): string {
  const clean = (text || "").replace(/\s+/g, " ").trim();
  if (!clean) return "";
  if (clean.length <= max) return clean;
  return `${clean.slice(0, max - 1).trimEnd()}…`;
}

/** Short relative time; `now` is injectable for deterministic tests. */
export function formatCommentTime(iso?: string, now: number = Date.now()): string {
  if (!iso) return "";
  const time = Date.parse(iso);
  if (!Number.isFinite(time)) return "";
  const diff = Math.max(0, now - time);
  const minutes = Math.floor(diff / 60_000);
  if (minutes < 1) return "agora";
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} h`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days} d`;
  return new Date(time).toLocaleDateString("pt-BR", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  });
}

/** Immutably patches one comment (and its replies) of a thread tree. */
export function updateCommentInTree(
  comments: CommentItem[],
  commentId: string,
  patch: Partial<CommentItem>
): CommentItem[] {
  return comments.map((comment) => {
    if (comment.id === commentId) return { ...comment, ...patch };
    if (comment.replies?.length) {
      return {
        ...comment,
        replies: updateCommentInTree(comment.replies, commentId, patch),
      };
    }
    return comment;
  });
}

export function countComments(comments: CommentItem[]): number {
  return comments.reduce(
    (total, comment) => total + 1 + countComments(comment.replies || []),
    0
  );
}
