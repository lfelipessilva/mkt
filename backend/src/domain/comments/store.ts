import type { Pool } from "pg";
import { getPool } from "../../shared/db/client.js";
import type { CommentInboxState, LastComment } from "./types.js";

interface CommentStateRow {
  account_id: string;
  post_id: string;
  known_comment_count: number | string;
  seen_comment_count: number | string;
  last_notified_comment_count: number | string;
  last_comment_id: string | null;
  last_comment_text: string | null;
  last_comment_author: string | null;
  last_comment_at: Date | string | null;
  last_polled_at: Date | string | null;
  last_seen_at: Date | string | null;
  last_notified_at: Date | string | null;
}

function iso(value: Date | string | null | undefined): string | null {
  if (!value) return null;
  return value instanceof Date ? value.toISOString() : String(value);
}

export function mapCommentStateRow(row: CommentStateRow): CommentInboxState {
  return {
    accountId: row.account_id,
    postId: row.post_id,
    knownCommentCount: Number(row.known_comment_count) || 0,
    seenCommentCount: Number(row.seen_comment_count) || 0,
    lastNotifiedCommentCount: Number(row.last_notified_comment_count) || 0,
    lastCommentId: row.last_comment_id,
    lastCommentText: row.last_comment_text,
    lastCommentAuthor: row.last_comment_author,
    lastCommentAt: iso(row.last_comment_at),
    lastPolledAt: iso(row.last_polled_at),
    lastSeenAt: iso(row.last_seen_at),
    lastNotifiedAt: iso(row.last_notified_at),
  };
}

export async function getCommentStates(
  filter: { accountId?: string } = {},
  poolInstance?: Pool
): Promise<CommentInboxState[]> {
  const p = poolInstance || getPool();
  const result = filter.accountId
    ? await p.query<CommentStateRow>(
        `SELECT * FROM comment_inbox_state WHERE account_id = $1 ORDER BY updated_at DESC`,
        [filter.accountId]
      )
    : await p.query<CommentStateRow>(
        `SELECT * FROM comment_inbox_state ORDER BY updated_at DESC`
      );
  return result.rows.map(mapCommentStateRow);
}

export interface PolledPostState {
  accountId: string;
  postId: string;
  commentCount: number;
}

/**
 * Records the comment count read from the API. The first time a post is seen,
 * all counters are baselined at the current count so old comments are neither
 * flagged as new nor alerted.
 */
export async function recordPolledPostCounts(
  entries: PolledPostState[],
  poolInstance?: Pool
): Promise<void> {
  if (entries.length === 0) return;
  const p = poolInstance || getPool();
  for (const entry of entries) {
    await p.query(
      `INSERT INTO comment_inbox_state
         (account_id, post_id, known_comment_count, seen_comment_count,
          last_notified_comment_count, last_polled_at, updated_at)
       VALUES ($1, $2, $3, $3, $3, NOW(), NOW())
       ON CONFLICT (account_id, post_id) DO UPDATE SET
         known_comment_count = EXCLUDED.known_comment_count,
         last_polled_at = NOW(),
         updated_at = NOW()`,
      [entry.accountId, entry.postId, entry.commentCount]
    );
  }
}

export async function saveLastComment(
  accountId: string,
  postId: string,
  comment: LastComment,
  poolInstance?: Pool
): Promise<void> {
  const p = poolInstance || getPool();
  await p.query(
    `UPDATE comment_inbox_state
        SET last_comment_id = $3,
            last_comment_text = $4,
            last_comment_author = $5,
            last_comment_at = $6,
            updated_at = NOW()
      WHERE account_id = $1 AND post_id = $2`,
    [
      accountId,
      postId,
      comment.id ?? null,
      comment.text,
      comment.author ?? null,
      comment.createdTime ? new Date(comment.createdTime) : null,
    ]
  );
}

export async function markNotified(
  accountId: string,
  postId: string,
  commentCount: number,
  poolInstance?: Pool
): Promise<void> {
  const p = poolInstance || getPool();
  await p.query(
    `UPDATE comment_inbox_state
        SET last_notified_comment_count = $3,
            last_notified_at = NOW(),
            updated_at = NOW()
      WHERE account_id = $1 AND post_id = $2`,
    [accountId, postId, commentCount]
  );
}

/**
 * Marks a thread as read by the operator. Without an explicit count the known
 * count is used, so the "new" badge clears exactly for what was already listed.
 */
export async function markThreadSeen(
  accountId: string,
  postId: string,
  commentCount?: number,
  poolInstance?: Pool
): Promise<void> {
  const p = poolInstance || getPool();
  await p.query(
    `INSERT INTO comment_inbox_state
       (account_id, post_id, known_comment_count, seen_comment_count,
        last_notified_comment_count, last_seen_at, updated_at)
     VALUES ($1, $2, COALESCE($3, 0), COALESCE($3, 0), COALESCE($3, 0), NOW(), NOW())
     ON CONFLICT (account_id, post_id) DO UPDATE SET
       seen_comment_count = GREATEST(
         comment_inbox_state.seen_comment_count,
         COALESCE($3, comment_inbox_state.known_comment_count)
       ),
       last_seen_at = NOW(),
       updated_at = NOW()`,
    [accountId, postId, commentCount ?? null]
  );
}
