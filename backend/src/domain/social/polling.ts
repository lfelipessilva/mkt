import type { Pool } from "pg";
import { getPool } from "../../shared/db/client.js";
import { mapWithConcurrency } from "../../shared/concurrency.js";
import { getSocialPublisherProvider } from "./factory.js";
import { resolveCarouselSlidePublicUrls } from "./urls.js";
import { getCarouselRun } from "../runs/store.js";
import type { SocialPublisherProvider, PublishPostResponse } from "./types.js";
import {
  notifyAutomation,
  type AutomationNotifyEvent,
  type NotifyAutomationOptions,
  type NotifyPayload,
  type TelegramApiLike,
} from "../automation/notifications.js";
import type { NotifyAutomationFn } from "../automation/ticker.js";
import { logError, logInfo, logWarn } from "../../shared/logger.js";

export type { NotifyAutomationFn };

const EXTERNAL_API_CONCURRENCY = 4;

export interface PollPendingPostsOptions {
  notifyFn?: NotifyAutomationFn;
  telegramApi?: TelegramApiLike;
  chatId?: string | null;
  appBaseUrl?: string | null;
}

export interface PollPendingPostsResult {
  checkedCount: number;
  updatedCount: number;
  internalPendingReleased: number;
  errors: Array<{ runId: string; error: string }>;
}

/**
 * Polling Worker:
 * 1. Checks posts in 'queued' or 'processing' status created/updated recently and queries provider for latest status.
 *    Transitions to 'published' or 'failed' and updates both tiktok_posts and carousel_runs.
 * 2. Checks posts in 'internal_pending' status where scheduled_at <= now() and publishes them via publishPost('immediate').
 */
export async function pollPendingPostsJob(
  poolInstance?: Pool,
  providerInstance?: SocialPublisherProvider,
  options: PollPendingPostsOptions = {}
): Promise<PollPendingPostsResult> {
  const p = poolInstance || getPool();

  const providerByKey = new Map<string, SocialPublisherProvider>();
  const resolvePostProvider = (apiKey?: string | null): SocialPublisherProvider => {
    if (providerInstance) {
      return providerInstance;
    }
    const key = apiKey?.trim() || "";
    let provider = providerByKey.get(key);
    if (!provider) {
      provider = getSocialPublisherProvider("zernio", {
        apiKey: key || undefined,
      });
      providerByKey.set(key, provider);
    }
    return provider;
  };

  const notifyFn: NotifyAutomationFn =
    options.notifyFn ||
    (async (event, payload, opts) => notifyAutomation(event, payload, opts));

  const notifyOpts: NotifyAutomationOptions = {
    telegramApi: options.telegramApi,
    appBaseUrl: options.appBaseUrl,
    chatId: options.chatId,
  };

  let checkedCount = 0;
  let updatedCount = 0;
  let internalPendingReleased = 0;
  const errors: Array<{ runId: string; error: string }> = [];

  // Reconcile runs whose post was already confirmed as published, including
  // posts created before the dispatch started marking runs as published.
  try {
    await p.query(
      `UPDATE carousel_runs cr
       SET status = 'published', updated_at = NOW()
       FROM tiktok_posts tp
       WHERE tp.run_id = cr.id
         AND tp.publish_status = 'published'
         AND cr.status <> 'published'`
    );
  } catch (err: any) {
    const message = err?.message || String(err);
    errors.push({ runId: "published_reconcile", error: message });
    logError("polling", "published reconcile failed", { err });
  }

  // 1. Process 'queued' and 'processing' posts
  try {
    const pendingPostsRes = await p.query(
      `SELECT tp.id, tp.run_id, tp.external_post_id, tp.publish_status, tp.notified_at,
              cr.legenda,
              EXISTS (SELECT 1 FROM routine_slots rs WHERE rs.run_id = cr.id) AS from_auto_schedule,
              cr.account_id, cr.archetype_title,
              acc.zernio_api_key
       FROM tiktok_posts tp
       JOIN carousel_runs cr ON cr.id = tp.run_id
       LEFT JOIN accounts acc ON acc.id = cr.account_id
       WHERE tp.publish_status IN ('queued', 'processing')
         AND tp.external_post_id IS NOT NULL
         AND tp.created_at >= NOW() - INTERVAL '7 days'`
    );

    const statusResults = await mapWithConcurrency(
      pendingPostsRes.rows,
      EXTERNAL_API_CONCURRENCY,
      async (row): Promise<
        { ok: true; statusRes: PublishPostResponse } | { ok: false; error: unknown }
      > => {
        try {
          const postProvider = resolvePostProvider(row.zernio_api_key);
          const statusRes = await postProvider.getPostStatus(row.external_post_id);
          return { ok: true, statusRes };
        } catch (error) {
          return { ok: false, error };
        }
      }
    );

    for (let index = 0; index < pendingPostsRes.rows.length; index++) {
      const row = pendingPostsRes.rows[index];
      const statusResult = statusResults[index];
      checkedCount++;
      if (!statusResult.ok) {
        const err: any = statusResult.error;
        const message = err?.message || String(err);
        errors.push({ runId: row.run_id, error: message });
        logError("polling", "failed to fetch post status", {
          runId: row.run_id,
          externalPostId: row.external_post_id,
          err,
        });
        continue;
      }
      try {
        const statusRes = statusResult.statusRes;

        if (statusRes.status !== row.publish_status) {
          if (statusRes.status === "published") {
            const publishedAt = statusRes.publishedAt ? new Date(statusRes.publishedAt) : new Date();
            const shouldNotify = Boolean(row.from_auto_schedule && !row.notified_at);

            await p.query(
              `UPDATE tiktok_posts
               SET publish_status = 'published',
                   published_at = COALESCE(published_at, $1),
                   last_polled_at = NOW(),
                   raw_response = $2,
                   notified_at = CASE WHEN $3::boolean THEN NOW() ELSE notified_at END,
                   updated_at = NOW()
               WHERE id = $4`,
              [publishedAt, JSON.stringify(statusRes.rawResponse || {}), shouldNotify, row.id]
            );

            await p.query(
              `UPDATE carousel_runs
               SET status = 'published', updated_at = NOW()
               WHERE id = $1`,
              [row.run_id]
            );
            updatedCount++;
            logInfo("polling", "post published", {
              runId: row.run_id,
              externalPostId: row.external_post_id,
              accountId: row.account_id,
              fromAutoSchedule: Boolean(row.from_auto_schedule),
              notify: shouldNotify,
            });

            if (shouldNotify) {
              await notifyFn(
                "publish_ok",
                {
                  account: row.account_id,
                  archetype: row.archetype_title || undefined,
                  runId: row.run_id,
                },
                notifyOpts
              ).catch((err) => {
                logWarn("polling", "publish_ok notification failed", {
                  runId: row.run_id,
                  accountId: row.account_id,
                  err,
                });
              });
            }
          } else if (statusRes.status === "failed") {
            const shouldNotify = Boolean(row.from_auto_schedule && !row.notified_at);
            const errorMessage = statusRes.errorMessage || "Publish failed according to provider status";

            await p.query(
              `UPDATE tiktok_posts
               SET publish_status = 'failed',
                   last_polled_at = NOW(),
                   raw_response = $1,
                   notified_at = CASE WHEN $2::boolean THEN NOW() ELSE notified_at END,
                   updated_at = NOW()
               WHERE id = $3`,
              [JSON.stringify(statusRes.rawResponse || {}), shouldNotify, row.id]
            );

            await p.query(
              `UPDATE carousel_runs
               SET status = 'failed',
                   error_message = $1,
                   updated_at = NOW()
               WHERE id = $2`,
              [errorMessage, row.run_id]
            );
            updatedCount++;
            logError("polling", "post failed", {
              runId: row.run_id,
              externalPostId: row.external_post_id,
              accountId: row.account_id,
              errorMessage,
              fromAutoSchedule: Boolean(row.from_auto_schedule),
              notify: shouldNotify,
            });

            if (shouldNotify) {
              await notifyFn(
                "publish_failed",
                {
                  account: row.account_id,
                  reason: errorMessage,
                  archetype: row.archetype_title || undefined,
                  runId: row.run_id,
                },
                notifyOpts
              ).catch((err) => {
                logWarn("polling", "publish_failed notification failed", {
                  runId: row.run_id,
                  accountId: row.account_id,
                  err,
                });
              });
            }
          } else {
            // Still queued / processing, just update last_polled_at
            await p.query(
              `UPDATE tiktok_posts
               SET last_polled_at = NOW(), updated_at = NOW()
               WHERE id = $1`,
              [row.id]
            );
          }
        } else {
          await p.query(
            `UPDATE tiktok_posts
             SET last_polled_at = NOW(), updated_at = NOW()
             WHERE id = $1`,
            [row.id]
          );
        }
      } catch (err: any) {
        const message = err?.message || String(err);
        errors.push({ runId: row.run_id, error: message });
        logError("polling", "failed to process pending post", {
          runId: row.run_id,
          err,
        });
      }
    }
  } catch (err: any) {
    const message = err?.message || String(err);
    errors.push({ runId: "pending_query", error: message });
    logError("polling", "pending posts query failed", { err });
  }

  // 2. Process 'internal_pending' posts where scheduled_at <= now()
  try {
    const internalPendingRes = await p.query(
      `SELECT tp.id, tp.run_id, tp.scheduled_at,
              cr.id as run_id, cr.account_id, cr.account_role, cr.archetype_title,
              cr.bait_body, cr.tema, cr.legenda, cr.status as run_status,
              cr.output_dir, cr.generated_at,
              acc.external_account_id, acc.zernio_api_key
       FROM tiktok_posts tp
       JOIN carousel_runs cr ON cr.id = tp.run_id
       JOIN accounts acc ON acc.id = cr.account_id
       WHERE tp.publish_status = 'internal_pending'
         AND tp.scheduled_at IS NOT NULL
         AND tp.scheduled_at <= NOW()`
    );

    for (const row of internalPendingRes.rows) {
      try {
        const fullRun = await getCarouselRun(row.run_id, p);
        if (!fullRun) {
          throw new Error(`Carousel run not found: ${row.run_id}`);
        }

        const imageUrls = await resolveCarouselSlidePublicUrls(fullRun);

        const postProvider = resolvePostProvider(row.zernio_api_key);

        const publishRes = await postProvider.publishPost({
          internalPostId: row.run_id,
          externalAccountId: row.external_account_id,
          caption: fullRun.legenda || "",
          media: {
            type: "carousel",
            imageUrls,
          },
          publishMode: "immediate",
        });

        const publishedAt =
          publishRes.status === "published"
            ? (publishRes.publishedAt ? new Date(publishRes.publishedAt) : new Date())
            : null;

        await p.query(
          `UPDATE tiktok_posts
           SET external_post_id = $1,
               publish_status = $2,
               published_at = COALESCE(published_at, $3),
               last_polled_at = NOW(),
               raw_response = $4,
               updated_at = NOW()
           WHERE id = $5`,
          [
            publishRes.externalPostId,
            publishRes.status,
            publishedAt,
            JSON.stringify(publishRes.rawResponse || {}),
            row.id,
          ]
        );

        if (publishRes.status === "published") {
          await p.query(
            `UPDATE carousel_runs SET status = 'published', updated_at = NOW() WHERE id = $1`,
            [row.run_id]
          );
        } else if (publishRes.status === "failed") {
          await p.query(
            `UPDATE carousel_runs SET status = 'failed', error_message = $1, updated_at = NOW() WHERE id = $2`,
            [publishRes.errorMessage || "Internal pending dispatch failed", row.run_id]
          );
        }

        internalPendingReleased++;
        logInfo("polling", "internal pending post released", {
          runId: row.run_id,
          externalPostId: publishRes.externalPostId,
          accountId: row.account_id,
          status: publishRes.status,
        });
      } catch (err: any) {
        const message = err?.message || String(err);
        errors.push({ runId: row.run_id, error: message });
        logError("polling", "failed to release internal pending post", {
          runId: row.run_id,
          err,
        });
      }
    }
  } catch (err: any) {
    const message = err?.message || String(err);
    errors.push({ runId: "internal_pending_query", error: message });
    logError("polling", "internal pending query failed", { err });
  }

  if (checkedCount > 0 || updatedCount > 0 || internalPendingReleased > 0 || errors.length > 0) {
    logInfo("polling", "completed", {
      checkedCount,
      updatedCount,
      internalPendingReleased,
      errorCount: errors.length,
    });
  }

  return {
    checkedCount,
    updatedCount,
    internalPendingReleased,
    errors,
  };
}
