import type { Pool } from "pg";
import { getPool } from "../../shared/db/client.js";
import {
  diffCommentCounts,
  latestComment,
  mapCommentThread,
} from "./mapping.js";
import {
  getCommentStates,
  markNotified,
  recordPolledPostCounts,
  saveLastComment,
} from "./store.js";
import {
  defaultCommentsClientFactory,
  listCommentInbox,
  resolveCommentAccounts,
  type CommentsClientFactory,
} from "./service.js";
import {
  notifyNewComments,
  type CommentNotificationInput,
  type TelegramSendApi,
} from "./notify.js";
import type { CommentInboxFailure } from "./types.js";

export interface PollCommentInboxOptions {
  pool?: Pool;
  clientFactory?: CommentsClientFactory;
  telegramApi?: TelegramSendApi;
  chatId?: string | null;
  appBaseUrl?: string | null;
  /** Safety cap on thread reads per poll. */
  maxThreadReads?: number;
}

export interface PollCommentInboxResult {
  accountsChecked: number;
  postsSeen: number;
  newComments: number;
  notified: number;
  failures: CommentInboxFailure[];
}

/**
 * Polling worker for the comment inbox. The list endpoint is cached by Zernio
 * for up to 10 minutes, so this is meant to run every few minutes: it detects
 * count increases, reads only those threads, alerts Telegram once per new
 * comment batch and records what was already notified.
 */
export async function pollCommentInboxJob(
  options: PollCommentInboxOptions = {}
): Promise<PollCommentInboxResult> {
  const pool = options.pool || getPool();
  const failures: CommentInboxFailure[] = [];

  const accounts = await resolveCommentAccounts(pool);
  const baseUrl = options.appBaseUrl;

  const { posts, failures: listFailures } = await listCommentInbox({
    pool,
    enrich: false,
    clientFactory: options.clientFactory,
  });
  failures.push(...listFailures);

  const states = await getCommentStates({}, pool);
  const diffs = diffCommentCounts(posts, states);

  await recordPolledPostCounts(
    diffs.map((diff) => ({
      accountId: diff.post.accountId,
      postId: diff.post.id,
      commentCount: diff.post.commentCount,
    })),
    pool
  );

  let newComments = 0;
  let notified = 0;
  let threadReads = 0;
  const maxThreadReads = options.maxThreadReads ?? 25;

  for (const diff of diffs) {
    if (diff.isFirstSeen || diff.unnotified <= 0) continue;
    newComments += diff.unnotified;

    const notification: CommentNotificationInput = {
      accountId: diff.post.accountId,
      accountUsername: diff.post.accountUsername,
      postId: diff.post.id,
      postContent: diff.post.content,
      permalink: diff.post.permalink,
      commentCount: diff.post.commentCount,
      newCommentCount: diff.unnotified,
      latestComment: diff.post.lastComment
        ? {
            author: diff.post.lastComment.author,
            message: diff.post.lastComment.text,
          }
        : null,
    };

    if (threadReads < maxThreadReads) {
      threadReads++;
      const account = accounts.find((item) => item.accountId === diff.post.accountId);
      if (account) {
        try {
          const client = (options.clientFactory || defaultCommentsClientFactory)(account);
          const response = await client.getThread(diff.post.id, {
            accountId: account.externalAccountId,
            limit: 10,
          });
          const thread = mapCommentThread(response, {
            postId: diff.post.id,
            accountId: diff.post.accountId,
          });
          const latest = latestComment(thread.comments);
          if (latest) {
            await saveLastComment(diff.post.accountId, diff.post.id, latest, pool);
            notification.latestComment = {
              author: latest.author,
              message: latest.text,
            };
          }
        } catch (err: unknown) {
          failures.push({
            accountId: diff.post.accountId,
            accountUsername: diff.post.accountUsername,
            error: err instanceof Error ? err.message : String(err),
            code: (err as { code?: string })?.code,
          });
        }
      }
    }

    const sent = await notifyNewComments([notification], {
      telegramApi: options.telegramApi,
      chatId: options.chatId,
      appBaseUrl: baseUrl,
    });
    if (sent > 0) notified++;
    // Record the attempt even when Telegram is not configured: the panel still
    // shows the new comments and the poller must not re-read this thread forever.
    await markNotified(diff.post.accountId, diff.post.id, diff.post.commentCount, pool);
  }

  return {
    accountsChecked: accounts.length,
    postsSeen: posts.length,
    newComments,
    notified,
    failures,
  };
}
