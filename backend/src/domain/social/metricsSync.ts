import type { Pool } from "pg";
import { getPool } from "../../shared/db/client.js";
import { getSocialPublisherProvider } from "./factory.js";
import {
  normalizeSocialPlatform,
  platformFromAccountMetadata,
  resolveProviderForPost,
} from "./routing.js";
import type { SocialPublisherProvider } from "./types.js";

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
  const provider = providerInstance || getSocialPublisherProvider();

  const startedAt = new Date();
  let postsChecked = 0;
  let postsUpdated = 0;
  const errors: Array<{ postId: string; error: string }> = [];

  try {
    const candidatePostsRes = await p.query(
      `SELECT tp.id, tp.run_id, tp.external_post_id, tp.published_at,
              tp.provider AS post_provider, tp.platform,
              acc.zernio_api_key, acc.social_provider, acc.external_account_id,
              acc.social_account_metadata
       FROM tiktok_posts tp
       JOIN carousel_runs cr ON cr.id = tp.run_id
       LEFT JOIN accounts acc ON acc.id = cr.account_id
       WHERE tp.provider IN ('zernio', 'postforme')
         AND tp.external_post_id IS NOT NULL
         AND tp.publish_status = 'published'
         AND tp.published_at IS NOT NULL
         AND tp.published_at >= NOW() - INTERVAL '30 days'`
    );

    for (const post of candidatePostsRes.rows) {
      postsChecked++;
      try {
        const providerName = resolveProviderForPost(
          post.post_provider,
          post.social_provider
        );
        const postProvider =
          providerInstance ||
          getSocialPublisherProvider(providerName, {
            apiKey:
              providerName === "zernio"
                ? post.zernio_api_key?.trim() || undefined
                : undefined,
          });
        const metrics = await postProvider.getPostMetrics(
          post.external_post_id,
          {
            externalAccountId: post.external_account_id ?? undefined,
            platform:
              normalizeSocialPlatform(post.platform) ??
              platformFromAccountMetadata(post.social_account_metadata),
          }
        );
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
                 reach = COALESCE($8, reach),
                 profile_visits = COALESCE($9, profile_visits),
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
              metrics.reach ?? null,
              metrics.profileVisits ?? null,
            ]
          );

          await client.query(
            `INSERT INTO tiktok_metrics (tiktok_post_id, views, likes, comments, shares, saves, reach, profile_visits, synced_at)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, NOW())`,
            [
              post.id,
              metrics.views,
              metrics.likes,
              metrics.comments,
              metrics.shares,
              metrics.saves ?? 0,
              metrics.reach ?? 0,
              metrics.profileVisits ?? 0,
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
