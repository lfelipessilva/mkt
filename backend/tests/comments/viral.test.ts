import { describe, it, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import pg from "pg";
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import { runMigrations } from "../../src/shared/db/migrate.js";
import { closePool } from "../../src/shared/db/client.js";
import { syncTikTokMetricsDailyJob } from "../../src/domain/social/metricsSync.js";
import {
  buildViralNotification,
  isViralViews,
  resolveViralConfig,
  type ViralNotificationInput,
} from "../../src/domain/comments/viral.js";
import type {
  PostMetrics,
  SocialAccount,
  SocialPublisherProvider,
} from "../../src/domain/social/types.js";

const { Pool } = pg;

describe("viral post alert", () => {
  describe("configuration and message", () => {
    it("reads the threshold and the enabled flag with defaults", () => {
      assert.deepEqual(resolveViralConfig({} as NodeJS.ProcessEnv), {
        enabled: true,
        threshold: 3000,
      });
      assert.deepEqual(
        resolveViralConfig({
          COMMENTS_VIRAL_CHECK_ENABLED: "false",
          COMMENTS_VIRAL_VIEWS_THRESHOLD: "5000",
        } as NodeJS.ProcessEnv),
        { enabled: false, threshold: 5000 }
      );
      assert.deepEqual(
        resolveViralConfig({
          COMMENTS_VIRAL_VIEWS_THRESHOLD: "abc",
        } as NodeJS.ProcessEnv),
        { enabled: true, threshold: 3000 }
      );
    });

    it("compares views against the threshold", () => {
      assert.equal(isViralViews(2999, 3000), false);
      assert.equal(isViralViews(3000, 3000), true);
      assert.equal(isViralViews(3001, 3000), true);
    });

    it("builds the Telegram message with views, post link and panel button", () => {
      const { text, keyboard } = buildViralNotification(
        {
          accountId: "rebeca",
          accountUsername: "rebeca",
          postId: "179",
          views: 12345,
          postUrl: "https://www.tiktok.com/@rebeca/video/179",
          threshold: 3000,
        },
        "https://painel.example.com"
      );

      assert.match(text, /Post viral/);
      assert.match(text, /@rebeca/);
      assert.match(text, /12\.345 views/);
      assert.match(text, /limite 3\.000/);
      assert.match(text, /tiktok\.com\/@rebeca\/video\/179/);
      assert.match(text, /comentário de CTA/);
      assert.equal(keyboard.inline_keyboard[0][0].text, "Abrir no painel");
      assert.equal(
        keyboard.inline_keyboard[0][0].url,
        "https://painel.example.com/comentarios?post=179&account=rebeca"
      );
    });

    it("omits the panel button when APP_BASE_URL is not configured", () => {
      const { keyboard } = buildViralNotification({
        accountId: "rebeca",
        postId: "179",
        views: 4000,
      });
      assert.deepEqual(keyboard.inline_keyboard, []);
    });
  });

  describe("with the database", { timeout: 60000 }, () => {
    let container: StartedPostgreSqlContainer | null = null;
    let pool: pg.Pool;

    before(async () => {
      let connectionString = process.env.DATABASE_URL;
      if (!connectionString) {
        container = await new PostgreSqlContainer("postgres:16-alpine").start();
        connectionString = container.getConnectionUri();
        process.env.DATABASE_URL = connectionString;
      }
      pool = new Pool({ connectionString });
      await runMigrations(pool);
    });

    beforeEach(async () => {
      await pool.query(
        `TRUNCATE TABLE comment_inbox_state, tiktok_sync_runs, tiktok_metrics, tiktok_posts,
         dispatch_events, media_usage, carousel_slides, carousel_runs, generation_jobs,
         media_assets, baits, archetypes, accounts CASCADE;`
      );
      await pool.query(
        `INSERT INTO accounts (id, persona, role, enabled, external_account_id,
           social_provider, social_account_metadata)
         VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)`,
        [
          "acc_viral",
          "Conta Viral",
          "single_woman",
          true,
          "zernio_acc_viral",
          "zernio",
          JSON.stringify({ channel_username: "rebeca" }),
        ]
      );
    });

    after(async () => {
      await closePool();
      if (pool) await pool.end();
      if (container) await container.stop();
    });

    async function createPublishedPost(externalPostId: string) {
      const runRes = await pool.query(
        `INSERT INTO carousel_runs (
           account_id, account_role, archetype_title, bait_body, tema, legenda,
           status, output_dir, generated_at
         ) VALUES ($1, 'single_woman', 'Archetype', 'Bait', 'Tema viral',
           'Legenda', 'published', '/tmp/dummy', NOW())
         RETURNING id`,
        ["acc_viral"]
      );
      const runId = runRes.rows[0].id as string;
      const postRes = await pool.query(
        `INSERT INTO tiktok_posts (
           run_id, tracking_mode, provider, external_post_id, publish_status,
           published_at, views, likes, comments, shares, created_at, updated_at
         ) VALUES ($1, 'api', 'zernio', $2, 'published', NOW(), 0, 0, 0, 0, NOW(), NOW())
         RETURNING id`,
        [runId, externalPostId]
      );
      return { runId, postId: postRes.rows[0].id as string };
    }

    function providerFor(
      metricsByPost: Record<string, Partial<PostMetrics>>
    ): SocialPublisherProvider {
      return {
        providerName: "zernio",
        async listConnectedAccounts(): Promise<SocialAccount[]> {
          return [];
        },
        async publishPost(): Promise<never> {
          throw new Error("not called");
        },
        async getPostStatus(): Promise<never> {
          throw new Error("not called");
        },
        async getPostMetrics(externalPostId: string): Promise<PostMetrics | null> {
          const metrics = metricsByPost[externalPostId];
          if (!metrics) return null;
          return {
            externalPostId,
            views: 0,
            likes: 0,
            comments: 0,
            shares: 0,
            saves: 0,
            collectedAt: new Date().toISOString(),
            postUrl: `https://www.tiktok.com/@rebeca/video/${externalPostId}`,
            ...metrics,
          };
        },
      };
    }

    async function runSync(
      metricsByPost: Record<string, Partial<PostMetrics>>,
      viral: {
        notifyFn?: (input: ViralNotificationInput) => Promise<boolean>;
        enabled?: boolean;
        threshold?: number;
      } = {}
    ) {
      const alerts: ViralNotificationInput[] = [];
      const result = await syncTikTokMetricsDailyJob(
        pool,
        providerFor(metricsByPost),
        {
          viralAlert: {
            enabled: viral.enabled ?? true,
            threshold: viral.threshold ?? 3000,
            appBaseUrl: "https://painel.example.com",
            notifyFn:
              viral.notifyFn ??
              (async (input) => {
                alerts.push(input);
                return true;
              }),
          },
        }
      );
      return { result, alerts };
    }

    it("alerts above the threshold and stays quiet below it", async () => {
      await createPublishedPost("1001");
      await createPublishedPost("1002");

      const { result, alerts } = await runSync({
        "1001": { views: 2999 },
        "1002": { views: 3000 },
      });

      assert.equal(result.ok, true);
      assert.equal(result.postsUpdated, 2);
      assert.deepEqual(
        alerts.map((alert) => alert.postId),
        ["1002"]
      );
      assert.equal(alerts[0].views, 3000);
      assert.equal(alerts[0].accountId, "acc_viral");
      assert.equal(result.viralAlert?.checked, 1);
      assert.equal(result.viralAlert?.alerted, 1);

      const lowState = await pool.query(
        "SELECT viral_alerted_at FROM comment_inbox_state WHERE account_id = $1 AND post_id = $2",
        ["acc_viral", "1001"]
      );
      assert.equal(lowState.rows.length, 0);
    });

    it("does not repeat the alert for the same post", async () => {
      await createPublishedPost("2001");

      const first = await runSync({ "2001": { views: 5000 } });
      assert.equal(first.alerts.length, 1);
      assert.equal(first.result.viralAlert?.alerted, 1);

      const second = await runSync({ "2001": { views: 6000 } });
      assert.equal(second.alerts.length, 0);
      assert.equal(second.result.viralAlert?.alerted, 0);

      const state = await pool.query(
        "SELECT viral_alerted_at, viral_alert_views FROM comment_inbox_state WHERE account_id = $1 AND post_id = $2",
        ["acc_viral", "2001"]
      );
      assert.equal(state.rows.length, 1);
      assert.ok(state.rows[0].viral_alerted_at);
      assert.equal(Number(state.rows[0].viral_alert_views), 5000);
    });

    it("ignores a post that was already alerted", async () => {
      await createPublishedPost("3001");
      await pool.query(
        `INSERT INTO comment_inbox_state
           (account_id, post_id, known_comment_count, seen_comment_count,
            last_notified_comment_count, viral_alerted_at, viral_alert_views)
         VALUES ($1, $2, 0, 0, 0, NOW(), 4000)`,
        ["acc_viral", "3001"]
      );

      const { result, alerts } = await runSync({ "3001": { views: 9000 } });

      assert.equal(alerts.length, 0);
      assert.equal(result.viralAlert?.checked, 0);
    });

    it("does not alert when the check is disabled", async () => {
      await createPublishedPost("4001");
      const { result, alerts } = await runSync(
        { "4001": { views: 9000 } },
        { enabled: false }
      );

      assert.equal(alerts.length, 0);
      assert.equal(result.ok, true);
      assert.equal(result.postsUpdated, 1);
    });

    it("keeps polling when Telegram fails", async () => {
      await createPublishedPost("5001");

      const { result } = await runSync(
        { "5001": { views: 9000 } },
        {
          notifyFn: async () => {
            throw new Error("telegram down");
          },
        }
      );

      assert.equal(result.ok, true);
      assert.equal(result.postsUpdated, 1);
      assert.equal(result.viralAlert?.alerted, 0);
      assert.equal(result.viralAlert?.errors.length, 1);
      assert.match(result.viralAlert?.errors[0].error ?? "", /telegram down/);

      const state = await pool.query(
        "SELECT viral_alerted_at FROM comment_inbox_state WHERE account_id = $1 AND post_id = $2",
        ["acc_viral", "5001"]
      );
      assert.equal(state.rows.length, 0);
    });
  });
});
