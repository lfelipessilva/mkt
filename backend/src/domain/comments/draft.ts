import {
  OPENCODE_DEFAULT_MODEL,
  openCodeChat,
  type OpenCodeChatOptions,
  type OpenCodeChatResult,
} from "../../pipeline/opencode.js";

export const DEFAULT_DRAFT_MODEL = OPENCODE_DEFAULT_MODEL;
export const DEFAULT_DRAFT_MAX_LENGTH = 150;

export interface CommentDraftInput {
  accountUsername?: string;
  postContent?: string;
  comment?: { author?: string; message: string };
  thread?: Array<{ author?: string; message: string; isOwner?: boolean }>;
  maxLength?: number;
}

export type CommentChatFn = (
  options: OpenCodeChatOptions
) => Promise<OpenCodeChatResult>;

export interface GenerateCommentDraftOptions {
  /** Injectable for tests; defaults to the shared OpenCode Console client. */
  chatFn?: CommentChatFn;
  model?: string;
  temperature?: number;
}

export interface CommentDraftResult {
  draft: string;
  model: string;
  /** Present when the AI call failed; the panel keeps the free-text field usable. */
  error?: string;
}

function label(author: string | undefined): string {
  if (!author) return "alguém";
  return author.startsWith("@") ? author : `@${author.replace(/^@/, "")}`;
}

export function buildDraftPrompt(input: CommentDraftInput): string {
  const maxLength = input.maxLength ?? DEFAULT_DRAFT_MAX_LENGTH;
  const lines: string[] = [
    "Você é o social media responsável pela conta TikTok abaixo.",
    "Escreva UMA resposta curta, em português brasileiro, para o comentário indicado.",
    "",
  ];

  if (input.accountUsername) lines.push(`Conta: ${label(input.accountUsername)}`);
  if (input.postContent) {
    lines.push(`Post: "${input.postContent.slice(0, 600)}"`);
  }
  if (input.thread?.length) {
    lines.push("Thread:");
    for (const item of input.thread.slice(-10)) {
      lines.push(`- ${item.isOwner ? "eu" : label(item.author)}: ${item.message}`);
    }
  }
  if (input.comment) {
    lines.push(
      `Comentário para responder (${label(input.comment.author)}): "${input.comment.message}"`
    );
  }

  lines.push(
    "",
    "Regras:",
    `- no máximo ${maxLength} caracteres;`,
    "- tom natural e simpático, alinhado ao perfil da conta;",
    "- responda ao comentário, sem mudar de assunto;",
    "- não invente preços, links, prazos ou promessas;",
    "- no máximo um emoji, e só se combinar com a conta;",
    "- responda apenas com o texto da resposta, sem aspas nem rótulos."
  );

  return lines.join("\n");
}

function truncateAtWord(text: string, maxLength: number): string {
  if (text.length <= maxLength) return text;
  const cut = text.slice(0, maxLength - 1);
  const lastSpace = cut.lastIndexOf(" ");
  const base = lastSpace > maxLength * 0.6 ? cut.slice(0, lastSpace) : cut;
  return `${base.trimEnd()}…`;
}

/** Cleans the model output into something the operator can approve or edit. */
export function sanitizeDraft(
  text: string,
  maxLength = DEFAULT_DRAFT_MAX_LENGTH
): string {
  let draft = (text || "").trim();
  draft = draft.replace(/^```[a-z]*\n?/i, "").replace(/\n?```$/i, "");
  draft = draft.replace(/^(resposta|reply|draft|rascunho)\s*:\s*/i, "");
  draft = draft.replace(/^["'“”](.*)["'“”]$/s, "$1");
  draft = draft.replace(/\r/g, "").replace(/[ \t]+/g, " ").trim();

  const firstLine = draft.split("\n").find((line) => line.trim())?.trim() ?? "";
  draft = firstLine || draft;
  return truncateAtWord(draft, maxLength);
}

/**
 * Generates a suggested reply through the shared OpenCode Console client
 * (default model `deepseek-v4.1-flash`). AI failures never break the inbox:
 * the result carries an empty draft and an error message instead.
 */
export async function generateCommentDraft(
  input: CommentDraftInput,
  options: GenerateCommentDraftOptions = {}
): Promise<CommentDraftResult> {
  const model =
    options.model?.trim() ||
    process.env.OPENCODE_MODEL?.trim() ||
    DEFAULT_DRAFT_MODEL;
  const maxLength = input.maxLength ?? DEFAULT_DRAFT_MAX_LENGTH;
  const chatFn = options.chatFn || openCodeChat;

  try {
    const { content, model: usedModel } = await chatFn({
      model: options.model,
      temperature: options.temperature ?? 0.6,
      messages: [
        {
          role: "system",
          content:
            "Você ajuda uma marca a responder comentários no TikTok com respostas curtas e naturais.",
        },
        { role: "user", content: buildDraftPrompt({ ...input, maxLength }) },
      ],
    });

    const draft = sanitizeDraft(content, maxLength);
    if (!draft) {
      return {
        draft: "",
        model: usedModel || model,
        error: "A IA não retornou um rascunho. Escreva a resposta manualmente.",
      };
    }
    return { draft, model: usedModel || model };
  } catch (err: unknown) {
    return {
      draft: "",
      model,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
