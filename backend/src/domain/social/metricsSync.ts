import type { Pool } from "pg";
import { getPool } from "../../shared/db/client.js";
import { mapWithConcurrency } from "../../shared/concurrency.js";
import { getSocialPublisherProvider } from "./factory.js";
import type { PostMetrics, SocialPublisherProvider } from "./types.js";

const EXTERNAL_API_CONCURRENCY = 4;

export interface SyncTikTokMetricsResult {
  ok: boolean;
  postsChecked: number;
  postsUpdated: number;
  syncRunId?: string;
  errors: Array<{ postId: string; error: string }>;
}

/**
 * Daily Metrics Sync Worker:
 * 1. Queries published posts less than 30 days old with an external_post_id.
 * 2. Calls provider.getPostMetrics(externalPostId).
 * 3. Updates tiktok_posts (views, likes, comments, shares).
 * 4. Inserts row into tiktok_metrics snapshot table.
 * 5. Logs execution into tiktok_sync_runs.
 */
export async function syncTikTokMetricsDailyJob(
  poolInstance?: Pool,
  providerInstance?: SocialPublisherProvider
): Promise<SyncTikTokMetricsResult> {
  const p = poolInstance || getPool();

  const providerByKey = new Map<string, SocialPublisherProvider>();
  const resolveProvider = (apiKey?: string | null): SocialPublisherProvider => {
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

  const startedAt = new Date();
  let postsChecked = 0;
  let postsUpdated = 0;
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

    const fetchResults = await mapWithConcurrency(
      candidatePostsRes.rows,
      EXTERNAL_API_CONCURRENCY,
      async (post): Promise<{
        post: (typeof candidatePostsRes.rows)[number];
        metrics: PostMetrics | null;
        error: unknown;
      }> => {
        try {
          const metrics = await resolveProvider(post.zernio_api_key).getPostMetrics(
            post.external_post_id
          );
          return { post, metrics, error: null };
        } catch (error) {
          return { post, metrics: null, error };
        }
      }
    );

    for (const { post, metrics, error } of fetchResults) {
      postsChecked++;
      if (error !== null) {
        const err: any = error;
        errors.push({ postId: post.id, error: err?.message || String(err) });
        continue;
      }
      if (!metrics) {
        continue;
      }

      try {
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

    return {
      ok: true,
      postsChecked,
      postsUpdated,
      syncRunId: syncRunRes.rows[0]?.id,
      errors,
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
