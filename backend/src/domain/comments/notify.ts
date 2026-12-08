import type { InlineKeyboardMarkup } from "grammy/types";
import { escapeHtml } from "../../pipeline/telegram.js";
import { getNotifyChatId } from "../automation/notifications.js";

export interface CommentNotificationInput {
  accountId: string;
  accountUsername?: string;
  postId: string;
  postContent?: string;
  permalink?: string | null;
  commentCount: number;
  newCommentCount: number;
  latestComment?: { author?: string; message: string } | null;
}

export interface TelegramSendApi {
  sendMessage(
    chatId: string | number,
    text: string,
    extra?: { parse_mode?: "HTML"; reply_markup?: InlineKeyboardMarkup }
  ): Promise<unknown>;
}

export interface NotifyCommentOptions {
  telegramApi?: TelegramSendApi;
  chatId?: string | null;
  appBaseUrl?: string | null;
}

export interface CommentNotification {
  text: string;
  keyboard: InlineKeyboardMarkup;
}

export function buildCommentThreadUrl(
  appBaseUrl: string | null | undefined,
  accountId: string,
  postId: string
): string | null {
  const base = appBaseUrl?.trim().replace(/\/$/, "");
  if (!base) return null;
  return `${base}/comentarios?post=${encodeURIComponent(postId)}&account=${encodeURIComponent(accountId)}`;
}

/** Public post URL: the API permalink when present, else a TikTok video URL. */
export function buildPostUrl(
  postId: string,
  permalink?: string | null,
  username?: string
): string | null {
  const link = permalink?.trim();
  if (link) return link;
  if (/^\d+$/.test(postId)) {
    const handle = username?.replace(/^@/, "").trim();
    return handle
      ? `https://www.tiktok.com/@${handle}/video/${postId}`
      : `https://www.tiktok.com/video/${postId}`;
  }
  return null;
}

function excerpt(text: string | undefined, max = 140): string {
  const clean = (text || "").replace(/\s+/g, " ").trim();
  if (clean.length <= max) return clean;
  return `${clean.slice(0, max - 1).trimEnd()}…`;
}

export function buildCommentNotification(
  input: CommentNotificationInput,
  appBaseUrl?: string | null
): CommentNotification {
  const account = `@${(input.accountUsername || input.accountId).replace(/^@/, "")}`;
  const post = excerpt(input.postContent);
  const latest = input.latestComment;
  const newCount = Math.max(1, input.newCommentCount);

  const lines = [`💬 <b>Novo comentário</b> em ${escapeHtml(account)}`];
  if (post) lines.push(`📝 ${escapeHtml(post)}`);
  if (latest) {
    const author = latest.author ? `${escapeHtml(latest.author)}: ` : "";
    lines.push(`🗨️ ${author}“${escapeHtml(excerpt(latest.message, 180))}”`);
  }
  lines.push(
    `📊 ${input.commentCount} comentário(s) no post · ${newCount} novo(s)`
  );

  const buttons: Array<{ text: string; url: string }> = [];
  const postUrl = buildPostUrl(input.postId, input.permalink, input.accountUsername);
  if (postUrl) buttons.push({ text: "🔗 Ver post", url: postUrl });
  const threadUrl = buildCommentThreadUrl(appBaseUrl, input.accountId, input.postId);
  if (threadUrl) buttons.push({ text: "💬 Abrir thread", url: threadUrl });

  return {
    text: lines.join("\n"),
    keyboard: {
      inline_keyboard: buttons.length ? [buttons] : [],
    },
  };
}

/**
 * Sends one Telegram message per post with new comments. Missing token or chat
 * id is a silent no-op, like the automation notifications.
 */
export async function notifyNewComments(
  notifications: CommentNotificationInput[],
  options: NotifyCommentOptions = {}
): Promise<number> {
  if (notifications.length === 0) return 0;
  const chatId = options.chatId !== undefined ? options.chatId : getNotifyChatId();
  if (!chatId) return 0;

  let api: TelegramSendApi | undefined = options.telegramApi;
  if (!api && process.env.TELEGRAM_BOT_TOKEN) {
    const { Api } = await import("grammy");
    api = new Api(process.env.TELEGRAM_BOT_TOKEN) as unknown as TelegramSendApi;
  }
  if (!api) return 0;

  const appBaseUrl =
    options.appBaseUrl !== undefined ? options.appBaseUrl : process.env.APP_BASE_URL;

  let sent = 0;
  for (const notification of notifications) {
    const { text, keyboard } = buildCommentNotification(notification, appBaseUrl);
    try {
      await api.sendMessage(chatId, text, {
        parse_mode: "HTML",
        ...(keyboard.inline_keyboard.length ? { reply_markup: keyboard } : {}),
      });
      sent++;
    } catch (err) {
      console.error("[comments:notify]", err);
    }
  }
  return sent;
}
