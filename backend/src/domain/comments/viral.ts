import type { Pool } from "pg";
import type { InlineKeyboardMarkup } from "grammy/types";
import { getPool } from "../../shared/db/client.js";
import { getNotifyChatId } from "../automation/notifications.js";
import { escapeHtml } from "../../pipeline/telegram.js";
import {
  buildCommentThreadUrl,
  buildPostUrl,
  type TelegramSendApi,
} from "./notify.js";

export const DEFAULT_VIRAL_VIEWS_THRESHOLD = 3000;

export interface ViralConfig {
  enabled: boolean;
  threshold: number;
}

function parseBoolean(value: string | undefined, fallback: boolean): boolean {
  if (value === undefined) return fallback;
  const normalized = value.trim().toLowerCase();
  if (!normalized) return fallback;
  if (["1", "true", "yes", "on"].includes(normalized)) return true;
  if (["0", "false", "no", "off"].includes(normalized)) return false;
  return fallback;
}

export function resolveViralConfig(
  env: NodeJS.ProcessEnv = process.env
): ViralConfig {
  const rawThreshold = Number(env.COMMENTS_VIRAL_VIEWS_THRESHOLD);
  const threshold =
    Number.isFinite(rawThreshold) && rawThreshold > 0
      ? Math.floor(rawThreshold)
      : DEFAULT_VIRAL_VIEWS_THRESHOLD;

  return {
    enabled: parseBoolean(env.COMMENTS_VIRAL_CHECK_ENABLED, true),
    threshold,
  };
}

/** A post is viral once its views reach the configured threshold. */
export function isViralViews(views: number, threshold: number): boolean {
  return Number.isFinite(views) && views >= threshold;
}

export interface ViralNotificationInput {
  accountId: string;
  accountUsername?: string;
  postId: string;
  views: number;
  postUrl?: string | null;
  threshold?: number;
}

export interface ViralNotification {
  text: string;
  keyboard: InlineKeyboardMarkup;
}

function accountLabel(input: ViralNotificationInput): string {
  return `@${(input.accountUsername || input.accountId).replace(/^@/, "")}`;
}

export function buildViralNotification(
  input: ViralNotificationInput,
  appBaseUrl?: string | null
): ViralNotification {
  const lines = [
    `🚀 <b>Post viral</b> em ${escapeHtml(accountLabel(input))}`,
    `👀 ${input.views.toLocaleString("pt-BR")} views${
      input.threshold
        ? ` (limite ${input.threshold.toLocaleString("pt-BR")})`
        : ""
    }`,
    "Hora de fixar o comentário de CTA para converter esse alcance.",
  ];
  if (input.postUrl) {
    lines.push(`🔗 ${escapeHtml(input.postUrl)}`);
  }

  const threadUrl = buildCommentThreadUrl(appBaseUrl, input.accountId, input.postId);
  return {
    text: lines.join("\n"),
    keyboard: {
      inline_keyboard: threadUrl
        ? [[{ text: "Abrir no painel", url: threadUrl }]]
        : [],
    },
  };
}

export interface ViralNotifyOptions {
  telegramApi?: TelegramSendApi;
  chatId?: string | null;
  appBaseUrl?: string | null;
}

/**
 * Sends the viral alert through Telegram. Returns false when there is nothing
 * configured to send with; a Telegram error is thrown to the caller.
 */
export async function sendViralAlert(
  input: ViralNotificationInput,
  options: ViralNotifyOptions = {}
): Promise<boolean> {
  const chatId = options.chatId !== undefined ? options.chatId : getNotifyChatId();
  if (!chatId) return false;

  let api: TelegramSendApi | undefined = options.telegramApi;
  if (!api && process.env.TELEGRAM_BOT_TOKEN) {
    const { Api } = await import("grammy");
    api = new Api(process.env.TELEGRAM_BOT_TOKEN) as unknown as TelegramSendApi;
  }
  if (!api) return false;

  const { text, keyboard } = buildViralNotification(input, options.appBaseUrl);
  await api.sendMessage(chatId, text, {
    parse_mode: "HTML",
    ...(keyboard.inline_keyboard.length ? { reply_markup: keyboard } : {}),
  });
  return true;
}

interface ViralCandidateRow {
  tiktok_post_id: string;
  external_post_id: string;
  views: number | string;
  video_url: string | null;
  comments: number | string;
  account_id: string;
  run_id: string;
  social_account_metadata: Record<string, unknown> | null;
}

function channelUsername(
  metadata: Record<string, unknown> | null,
  accountId: string
): string {
  const username = metadata?.channel_username;
  if (typeof username === "string" && username.trim()) {
    return username.replace(/^@/, "").trim();
  }
  return accountId;
}

async function markViralAlerted(
  pool: Pool,
  candidate: {
    accountId: string;
    postId: string;
    views: number;
    commentCount: number;
  }
): Promise<void> {
  // The comment counters are seeded with the analytics comment count so the
  // comment poller does not treat an inbox row created here as "all new".
  await pool.query(
    `INSERT INTO comment_inbox_state
       (account_id, post_id, known_comment_count, seen_comment_count,
        last_notified_comment_count, viral_alerted_at, viral_alert_views, updated_at)
     VALUES ($1, $2, $3, $3, $3, NOW(), $4, NOW())
     ON CONFLICT (account_id, post_id) DO UPDATE SET
       viral_alerted_at = NOW(),
       viral_alert_views = EXCLUDED.viral_alert_views,
       updated_at = NOW()`,
    [candidate.accountId, candidate.postId, candidate.commentCount, candidate.views]
  );
}

export interface ViralAlertOptions extends ViralNotifyOptions {
  pool?: Pool;
  enabled?: boolean;
  threshold?: number;
  env?: NodeJS.ProcessEnv;
  /** Replaces the Telegram send; returning false records nothing. */
  notifyFn?: (input: ViralNotificationInput) => Promise<boolean>;
}

export interface ViralAlertResult {
  checked: number;
  alerted: number;
  errors: Array<{ postId: string; error: string }>;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Evaluates the viral threshold for posts whose views were just refreshed.
 * Runs after the metrics update, alerts once per (account, post) and never
 * throws for a Telegram failure: the error is recorded and the polling goes on.
 */
export async function checkViralAlertsForUpdatedPosts(
  postIds: string[],
  options: ViralAlertOptions = {}
): Promise<ViralAlertResult> {
  const config = resolveViralConfig(options.env);
  const enabled = options.enabled ?? config.enabled;
  const ids = postIds.filter((id) => UUID_RE.test(id));
  if (!enabled || ids.length === 0) {
    return { checked: 0, alerted: 0, errors: [] };
  }

  const threshold = options.threshold ?? config.threshold;
  const pool = options.pool || getPool();

  const candidates = await pool.query<ViralCandidateRow>(
    `SELECT tp.id AS tiktok_post_id, tp.external_post_id, tp.views, tp.video_url,
            tp.comments, cr.account_id, cr.id AS run_id,
            acc.social_account_metadata
       FROM tiktok_posts tp
       JOIN carousel_runs cr ON cr.id = tp.run_id
       JOIN accounts acc ON acc.id = cr.account_id
       LEFT JOIN comment_inbox_state cis
         ON cis.account_id = cr.account_id AND cis.post_id = tp.external_post_id
      WHERE tp.id = ANY($1::uuid[])
        AND tp.external_post_id IS NOT NULL
        AND tp.views >= $2
        AND cis.viral_alerted_at IS NULL
      ORDER BY tp.views DESC`,
    [ids, threshold]
  );

  let alerted = 0;
  const errors: Array<{ postId: string; error: string }> = [];

  for (const row of candidates.rows) {
    const views = Number(row.views) || 0;
    if (!isViralViews(views, threshold)) continue;

    const username = channelUsername(row.social_account_metadata, row.account_id);
    const notification: ViralNotificationInput = {
      accountId: row.account_id,
      accountUsername: username,
      postId: row.external_post_id,
      views,
      postUrl:
        row.video_url || buildPostUrl(row.external_post_id, null, username),
      threshold,
    };

    try {
      const notify =
        options.notifyFn || ((input) => sendViralAlert(input, options));
      const sent = await notify(notification);
      if (!sent) continue;

      await markViralAlerted(pool, {
        accountId: row.account_id,
        postId: row.external_post_id,
        views,
        commentCount: Number(row.comments) || 0,
      });
      alerted++;
    } catch (err: unknown) {
      errors.push({
        postId: row.external_post_id,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  return { checked: candidates.rows.length, alerted, errors };
}
