import type { Pool } from "pg";
import { getPool } from "../../shared/db/client.js";
import { getSocialPublisherProvider } from "./factory.js";
import type { SocialPublisherProvider } from "./types.js";
import {
  checkViralAlertsForUpdatedPosts,
  type ViralAlertOptions,
  type ViralAlertResult,
} from "../comments/viral.js";

export interface SyncTikTokMetricsResult {
  ok: boolean;
  postsChecked: number;
  postsUpdated: number;
  syncRunId?: string;
  errors: Array<{ postId: string; error: string }>;
  viralAlert?: ViralAlertResult;
}

export interface SyncTikTokMetricsOptions {
  viralAlert?: ViralAlertOptions;
}

/**
 * Daily Metrics Sync Worker:
 * 1. Queries published posts less than 30 days old with an external_post_id.
 * 2. Calls provider.getPostMetrics(externalPostId).
 * 3. Updates tiktok_posts (views, likes, comments, shares).
 * 4. Inserts row into tiktok_metrics snapshot table.
 * 5. Evaluates the viral views threshold for the posts just updated.
 * 6. Logs execution into tiktok_sync_runs.
 */
export async function syncTikTokMetricsDailyJob(
  poolInstance?: Pool,
  providerInstance?: SocialPublisherProvider,
  options: SyncTikTokMetricsOptions = {}
): Promise<SyncTikTokMetricsResult> {
  const p = poolInstance || getPool();
  const provider = providerInstance || getSocialPublisherProvider();

  const startedAt = new Date();
  let postsChecked = 0;
  let postsUpdated = 0;
  const updatedPostIds: string[] = [];
  const errors: Array<{ postId: string; error: string }> = [];

  try {
    const candidatePostsRes = await p.query(
      `SELECT tp.id, tp.run_id, tp.external_post_id, tp.published_at, acc.zernio_api_key
       FROM tiktok_posts tp
       JOIN carousel_runs cr ON cr.id = tp.run_id
       LEFT JOIN accounts acc ON acc.id = cr.account_id
       WHERE tp.provider = 'zernio'
         AND tp.external_post_id IS NOT NULL
         AND tp.publish_status = 'published'
         AND tp.published_at IS NOT NULL
         AND tp.published_at >= NOW() - INTERVAL '30 days'`
    );

    for (const post of candidatePostsRes.rows) {
      postsChecked++;
      try {
        const postProvider =
          providerInstance ||
          getSocialPublisherProvider("zernio", {
            apiKey: post.zernio_api_key?.trim() || undefined,
          });
        const metrics = await postProvider.getPostMetrics(post.external_post_id);
        if (!metrics) {
          continue;
        }

        const client = await p.connect();
        try {
          await client.query("BEGIN");

          await client.query(
            `UPDATE tiktok_posts
             SET views = $1,
                 likes = $2,
                 comments = $3,
                 shares = $4,
                 saves = $5,
                 video_url = COALESCE(video_url, $7),
                 updated_at = NOW()
             WHERE id = $6`,
            [
              metrics.views,
              metrics.likes,
              metrics.comments,
              metrics.shares,
              metrics.saves ?? 0,
              post.id,
              metrics.postUrl ?? null,
            ]
          );

          await client.query(
            `INSERT INTO tiktok_metrics (tiktok_post_id, views, likes, comments, shares, saves, synced_at)
             VALUES ($1, $2, $3, $4, $5, $6, NOW())`,
            [
              post.id,
              metrics.views,
              metrics.likes,
              metrics.comments,
              metrics.shares,
              metrics.saves ?? 0,
            ]
          );

          await client.query("COMMIT");
          postsUpdated++;
          updatedPostIds.push(post.id);
        } catch (trxErr) {
          await client.query("ROLLBACK");
          throw trxErr;
        } finally {
          client.release();
        }
      } catch (err: any) {
        errors.push({ postId: post.id, error: err.message || String(err) });
      }
    }

    const syncRunRes = await p.query(
      `INSERT INTO tiktok_sync_runs (started_at, finished_at, posts_updated, status, error_message)
       VALUES ($1, NOW(), $2, $3, $4)
       RETURNING id`,
      [
        startedAt,
        postsUpdated,
        errors.length > 0 ? "partial" : "completed",
        errors.length > 0 ? JSON.stringify(errors) : null,
      ]
    );

    // Viral check runs after the views were written. A Telegram failure is
    // reported in viralAlert.errors and never fails the metrics polling.
    let viralAlert: ViralAlertResult | undefined;
    if (updatedPostIds.length > 0) {
      try {
        viralAlert = await checkViralAlertsForUpdatedPosts(updatedPostIds, {
          pool: p,
          ...options.viralAlert,
        });
      } catch (viralErr: any) {
        viralAlert = {
          checked: 0,
          alerted: 0,
          errors: [{ postId: "viral", error: viralErr.message || String(viralErr) }],
        };
      }
    }

    return {
      ok: true,
      postsChecked,
      postsUpdated,
      syncRunId: syncRunRes.rows[0]?.id,
      errors,
      ...(viralAlert ? { viralAlert } : {}),
    };
  } catch (globalErr: any) {
    const errorMsg = globalErr.message || String(globalErr);
    await p.query(
      `INSERT INTO tiktok_sync_runs (started_at, finished_at, posts_updated, status, error_message)
       VALUES ($1, NOW(), 0, 'failed', $2)`,
      [startedAt, errorMsg]
    );

    return {
      ok: false,
      postsChecked,
      postsUpdated: 0,
      errors: [{ postId: "global", error: errorMsg }],
    };
  }
}
