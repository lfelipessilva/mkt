import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useAccount } from "../context";
import type {
  CommentInboxFailure,
  CommentItem,
  CommentPostSummary,
  CommentThread,
} from "../types";
import {
  draftCommentReply,
  getCommentPosts,
  getCommentThread,
  hideComment,
  likeComment,
  markCommentThreadSeen,
  pinComment,
  replyComment,
} from "../api";
import type { CommentFocus } from "../navigation";
import {
  countComments,
  filterCommentPostsByAccount,
  filterCommentPostsWithNew,
  formatCommentAuthor,
  formatCommentExcerpt,
  formatCommentTime,
  sortCommentPosts,
  totalNewComments,
  updateCommentInTree,
} from "../comments";
import {
  ExternalLink,
  Eye,
  EyeOff,
  Heart,
  MessageSquare,
  Pin,
  PinOff,
  RefreshCw,
  Reply,
  Send,
  Sparkles,
} from "lucide-react";
import {
  Badge,
  Button,
  Card,
  EmptyState,
  InlineAlert,
  LoadingState,
  Modal,
  PageHeader,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeaderCell,
  TableRow,
  Textarea,
  Toast,
  useToast,
} from "../ui";

interface ActiveThread {
  accountId: string;
  post: CommentPostSummary;
}

interface CommentNodeProps {
  comment: CommentItem;
  depth: number;
  busyKey: string | null;
  pinnedCommentId: string | null;
  onReply: (comment: CommentItem) => void;
  onPin: (comment: CommentItem) => void;
  onLike: (comment: CommentItem) => void;
  onHide: (comment: CommentItem) => void;
}

function CommentNode({
  comment,
  depth,
  busyKey,
  pinnedCommentId,
  onReply,
  onPin,
  onLike,
  onHide,
}: CommentNodeProps): React.JSX.Element {
  const isPinned = pinnedCommentId === comment.id;
  const author = formatCommentAuthor(comment.author);

  return (
    <div className={depth > 0 ? "ml-5 border-l border-slate-200 pl-4" : ""}>
      <div className="flex flex-col gap-2 py-3" data-testid={`comment-${comment.id}`}>
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className="font-semibold text-slate-800">{author}</span>
          {comment.author?.isOwner && (
            <Badge tone="blue" pill>
              Você
            </Badge>
          )}
          {comment.isHidden && (
            <Badge tone="amber" pill>
              Oculto
            </Badge>
          )}
          {comment.createdTime && (
            <span className="text-slate-400">{formatCommentTime(comment.createdTime)}</span>
          )}
        </div>

        <p className="whitespace-pre-wrap text-sm text-slate-700">{comment.message}</p>

        {comment.attachment?.imageUrl && (
          <a
            href={comment.attachment.imageUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="w-fit"
          >
            <img
              src={comment.attachment.imageUrl}
              alt="Anexo do comentário"
              className="max-h-40 rounded-lg border border-slate-200 object-contain"
            />
          </a>
        )}

        <div className="flex flex-wrap items-center gap-1">
          {comment.canReply !== false && (
            <Button variant="link" size="sm" onClick={() => onReply(comment)}>
              <Reply className="h-3.5 w-3.5" />
              Responder
            </Button>
          )}
          {depth === 0 && (
            <Button
              variant="link"
              size="sm"
              isLoading={busyKey === `pin:${comment.id}`}
              onClick={() => onPin(comment)}
              title={isPinned ? "Desafixar comentário" : "Fixar comentário no topo"}
            >
              {isPinned ? (
                <PinOff className="h-3.5 w-3.5" />
              ) : (
                <Pin className="h-3.5 w-3.5" />
              )}
              {isPinned ? "Desafixar" : "Fixar"}
            </Button>
          )}
          {comment.canLike !== false && (
            <Button
              variant="link"
              size="sm"
              isLoading={busyKey === `like:${comment.id}`}
              onClick={() => onLike(comment)}
              className={comment.isLiked ? "text-rose-600" : undefined}
            >
              <Heart
                className="h-3.5 w-3.5"
                {...(comment.isLiked ? { fill: "currentColor" } : {})}
              />
              {comment.likeCount > 0 ? comment.likeCount : "Curtir"}
            </Button>
          )}
          {comment.canHide && (
            <Button
              variant="link"
              size="sm"
              isLoading={busyKey === `hide:${comment.id}`}
              onClick={() => onHide(comment)}
            >
              {comment.isHidden ? (
                <Eye className="h-3.5 w-3.5" />
              ) : (
                <EyeOff className="h-3.5 w-3.5" />
              )}
              {comment.isHidden ? "Reexibir" : "Ocultar"}
            </Button>
          )}
        </div>
      </div>

      {comment.replies.map((reply) => (
        <CommentNode
          key={reply.id}
          comment={reply}
          depth={depth + 1}
          busyKey={busyKey}
          pinnedCommentId={pinnedCommentId}
          onReply={onReply}
          onPin={onPin}
          onLike={onLike}
          onHide={onHide}
        />
      ))}
    </div>
  );
}

export function CommentsPage({
  focus,
}: {
  focus?: CommentFocus;
}): React.JSX.Element {
  const { selectedAccountId } = useAccount();
  const { toast, showToast, dismissToast } = useToast();

  const [posts, setPosts] = useState<CommentPostSummary[]>([]);
  const [failures, setFailures] = useState<CommentInboxFailure[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [active, setActive] = useState<ActiveThread | null>(null);
  const [thread, setThread] = useState<CommentThread | null>(null);
  const [threadLoading, setThreadLoading] = useState(false);
  const [threadError, setThreadError] = useState<string | null>(null);

  const [replyText, setReplyText] = useState("");
  const [replyTo, setReplyTo] = useState<CommentItem | null>(null);
  const [draftLoading, setDraftLoading] = useState(false);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [pinnedCommentId, setPinnedCommentId] = useState<string | null>(null);
  const [onlyNew, setOnlyNew] = useState(false);

  const loadPosts = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await getCommentPosts({
        accountId: selectedAccountId !== "all" ? selectedAccountId : undefined,
      });
      setPosts(data.posts);
      setFailures(data.failures);
    } catch (err: unknown) {
      setError(
        err instanceof Error ? err.message : "Erro ao carregar os comentários"
      );
    } finally {
      setLoading(false);
    }
  }, [selectedAccountId]);

  useEffect(() => {
    void loadPosts();
  }, [loadPosts]);

  const accountPosts = useMemo(
    () => filterCommentPostsByAccount(posts, selectedAccountId),
    [posts, selectedAccountId]
  );

  const visiblePosts = useMemo(
    () => sortCommentPosts(filterCommentPostsWithNew(accountPosts, onlyNew)),
    [accountPosts, onlyNew]
  );

  const newTotal = useMemo(() => totalNewComments(accountPosts), [accountPosts]);

  const loadThread = useCallback(
    async (target: ActiveThread) => {
      setThreadLoading(true);
      setThreadError(null);
      setPinnedCommentId(null);
      try {
        const data = await getCommentThread(target.accountId, target.post.id);
        setThread(data);
        await markCommentThreadSeen({
          accountId: target.accountId,
          postId: target.post.id,
          commentCount: target.post.commentCount,
        }).catch(() => {});
        setPosts((previous) =>
          previous.map((post) =>
            post.accountId === target.accountId && post.id === target.post.id
              ? { ...post, newCommentCount: 0 }
              : post
          )
        );
      } catch (err: unknown) {
        setThread(null);
        setThreadError(
          err instanceof Error ? err.message : "Erro ao abrir a thread"
        );
      } finally {
        setThreadLoading(false);
      }
    },
    []
  );

  const openThread = useCallback(
    (accountId: string, post: CommentPostSummary) => {
      const target = { accountId, post };
      setActive(target);
      setReplyText("");
      setReplyTo(null);
      void loadThread(target);
    },
    [loadThread]
  );

  // Deep link from Telegram: /comentarios?post=<id>&account=<id>
  const autoOpenedFocus = useRef<string | null>(null);
  useEffect(() => {
    if (!focus || active) return;
    const key = `${focus.postId}:${focus.accountId ?? ""}`;
    if (autoOpenedFocus.current === key) return;

    const fallback: CommentPostSummary | undefined = focus.accountId
      ? {
          id: focus.postId,
          platform: "tiktok",
          accountId: focus.accountId,
          externalAccountId: "",
          commentCount: 0,
          likeCount: 0,
          newCommentCount: 0,
        }
      : undefined;

    const match =
      posts.find(
        (post) =>
          post.id === focus.postId &&
          (!focus.accountId || post.accountId === focus.accountId)
      ) ??
      posts.find((post) => post.id === focus.postId) ??
      fallback;

    if (match) {
      autoOpenedFocus.current = key;
      openThread(match.accountId, match);
    }
  }, [focus, active, posts, openThread]);

  const closeThread = () => {
    setActive(null);
    setThread(null);
    setThreadError(null);
    setReplyText("");
    setReplyTo(null);
  };

  const handleReply = async () => {
    if (!active || !replyText.trim()) return;
    setBusyKey("reply");
    try {
      await replyComment({
        accountId: active.accountId,
        postId: active.post.id,
        message: replyText.trim(),
        commentId: replyTo?.id,
      });
      showToast("Resposta enviada ao TikTok.", "success");
      setReplyText("");
      setReplyTo(null);
      await loadThread(active);
      await loadPosts();
    } catch (err: unknown) {
      showToast(err instanceof Error ? err.message : "Erro ao responder", "error");
    } finally {
      setBusyKey(null);
    }
  };

  const handleDraft = async () => {
    if (!active) return;
    setDraftLoading(true);
    try {
      const result = await draftCommentReply({
        accountId: active.accountId,
        postId: active.post.id,
        commentId: replyTo?.id ?? thread?.comments[0]?.id,
        postContent: active.post.content,
      });
      if (!result.draft) {
        showToast(
          result.error ||
            "A IA não retornou um rascunho. Escreva a resposta manualmente.",
          "error"
        );
        return;
      }
      setReplyText(result.draft);
      showToast(`Rascunho sugerido por ${result.model}. Aprove ou edite antes de enviar.`, "info");
    } catch (err: unknown) {
      showToast(err instanceof Error ? err.message : "Erro ao gerar rascunho", "error");
    } finally {
      setDraftLoading(false);
    }
  };

  const handlePin = async (comment: CommentItem) => {
    if (!active) return;
    const pinned = pinnedCommentId !== comment.id;
    setBusyKey(`pin:${comment.id}`);
    try {
      await pinComment({
        accountId: active.accountId,
        postId: active.post.id,
        commentId: comment.id,
        pinned,
      });
      setPinnedCommentId(pinned ? comment.id : null);
      showToast(
        pinned ? "Comentário fixado no topo." : "Comentário desafixado.",
        "success"
      );
    } catch (err: unknown) {
      showToast(err instanceof Error ? err.message : "Erro ao fixar", "error");
    } finally {
      setBusyKey(null);
    }
  };

  const handleLike = async (comment: CommentItem) => {
    if (!active) return;
    const liked = !comment.isLiked;
    setBusyKey(`like:${comment.id}`);
    try {
      await likeComment({
        accountId: active.accountId,
        postId: active.post.id,
        commentId: comment.id,
        liked,
      });
      setThread((current) =>
        current
          ? {
              ...current,
              comments: updateCommentInTree(current.comments, comment.id, {
                isLiked: liked,
                likeCount: Math.max(0, comment.likeCount + (liked ? 1 : -1)),
              }),
            }
          : current
      );
    } catch (err: unknown) {
      showToast(err instanceof Error ? err.message : "Erro ao curtir", "error");
    } finally {
      setBusyKey(null);
    }
  };

  const handleHide = async (comment: CommentItem) => {
    if (!active) return;
    const hidden = !comment.isHidden;
    setBusyKey(`hide:${comment.id}`);
    try {
      await hideComment({
        accountId: active.accountId,
        postId: active.post.id,
        commentId: comment.id,
        hidden,
      });
      setThread((current) =>
        current
          ? {
              ...current,
              comments: updateCommentInTree(current.comments, comment.id, {
                isHidden: hidden,
              }),
            }
          : current
      );
      showToast(hidden ? "Comentário ocultado." : "Comentário reexibido.", "success");
    } catch (err: unknown) {
      showToast(err instanceof Error ? err.message : "Erro ao ocultar", "error");
    } finally {
      setBusyKey(null);
    }
  };

  return (
    <div className="flex flex-col gap-5" data-testid="comments-page">
      <Toast toast={toast} onClose={dismissToast} />

      <PageHeader
        icon={<MessageSquare className="h-5 w-5" />}
        title="Comentários"
        description="Todos os comentários dos posts do TikTok das contas conectadas ao zernio, em um só lugar: abra a thread, responda com um rascunho da IA, curta, oculte ou fixe o comentário de CTA."
        actions={
          <>
            <Button
              variant={onlyNew ? "primary" : "secondary"}
              onClick={() => setOnlyNew((value) => !value)}
              title="Mostrar apenas posts com comentário novo"
            >
              <MessageSquare className="h-3.5 w-3.5" />
              <span>{onlyNew ? "Mostrando novos" : "Só novos"}</span>
            </Button>
            <Button variant="secondary" onClick={loadPosts} disabled={loading}>
              <RefreshCw className={loading ? "h-3.5 w-3.5 animate-spin" : "h-3.5 w-3.5"} />
              <span>{loading ? "Carregando..." : "Atualizar"}</span>
            </Button>
          </>
        }
      />

      {selectedAccountId !== "all" && (
        <InlineAlert tone="info">
          Exibindo comentários da conta <strong>@{selectedAccountId}</strong>
        </InlineAlert>
      )}

      {newTotal > 0 && (
        <InlineAlert tone="warning">
          {newTotal} comentário(s) novo(s) aguardando leitura.
        </InlineAlert>
      )}

      {failures.map((failure) => (
        <InlineAlert
          key={`${failure.accountId}:${failure.error}`}
          tone={failure.code === "platform_limitation" ? "warning" : "error"}
        >
          <strong>@{failure.accountUsername || failure.accountId}:</strong>{" "}
          {failure.error}
        </InlineAlert>
      ))}

      {error && (
        <InlineAlert tone="error">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <span>{error}</span>
            <Button variant="outline" size="sm" onClick={loadPosts}>
              Tentar novamente
            </Button>
          </div>
        </InlineAlert>
      )}

      {loading && posts.length === 0 && (
        <LoadingState label="Buscando comentários no zernio..." />
      )}

      {!loading && visiblePosts.length === 0 && !error && (
        <EmptyState
          icon={<MessageSquare className="h-5 w-5" />}
          title="Nenhum post com comentários"
          description="Quando um post do TikTok receber comentários, ele aparece aqui. A API do zernio pode levar até 10 minutos para atualizar."
        />
      )}

      {visiblePosts.length > 0 && (
        <Table aria-label="Posts com comentários">
          <TableHead>
            <TableRow className="hover:bg-transparent">
              <TableHeaderCell>Conta</TableHeaderCell>
              <TableHeaderCell>Post</TableHeaderCell>
              <TableHeaderCell>Comentários</TableHeaderCell>
              <TableHeaderCell>Último comentário</TableHeaderCell>
              <TableHeaderCell>Ações</TableHeaderCell>
            </TableRow>
          </TableHead>
          <TableBody>
            {visiblePosts.map((post) => (
              <TableRow key={`${post.accountId}:${post.id}`}>
                <TableCell>
                  <div className="flex flex-col">
                    <span className="font-semibold text-blue-700">
                      @{post.accountUsername || post.accountId}
                    </span>
                    <span className="text-[11px] text-slate-400">{post.accountId}</span>
                  </div>
                </TableCell>
                <TableCell>
                  <div className="flex items-center gap-2.5">
                    {post.picture && (
                      <img
                        src={post.picture}
                        alt=""
                        className="h-11 w-9 flex-none rounded border border-slate-200 object-cover"
                      />
                    )}
                    <div className="flex min-w-0 flex-col gap-0.5">
                      <span className="line-clamp-2 text-sm text-slate-700">
                        {formatCommentExcerpt(post.content, 140) || "Post sem legenda"}
                      </span>
                      <code
                        className="truncate text-[10px] text-slate-400"
                        title={post.id}
                      >
                        {post.id}
                      </code>
                    </div>
                  </div>
                </TableCell>
                <TableCell>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Badge tone="neutral" pill>
                      {post.commentCount}
                    </Badge>
                    {post.newCommentCount > 0 && (
                      <Badge tone="red" pill>
                        +{post.newCommentCount} novo(s)
                      </Badge>
                    )}
                  </div>
                </TableCell>
                <TableCell>
                  {post.lastComment ? (
                    <div className="flex max-w-[280px] flex-col gap-0.5">
                      <span className="text-[11px] font-semibold text-slate-500">
                        {post.lastComment.author || "Anônimo"}
                      </span>
                      <span className="line-clamp-2 text-xs text-slate-600">
                        {formatCommentExcerpt(post.lastComment.text, 100)}
                      </span>
                    </div>
                  ) : (
                    <span className="text-xs text-slate-400">
                      Abra a thread para ver
                    </span>
                  )}
                </TableCell>
                <TableCell>
                  <div className="flex items-center gap-2">
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => openThread(post.accountId, post)}
                    >
                      <MessageSquare className="h-3.5 w-3.5" />
                      Abrir thread
                    </Button>
                    {post.permalink && (
                      <a
                        href={post.permalink}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-xs font-semibold text-blue-600 hover:underline"
                      >
                        <ExternalLink className="h-3.5 w-3.5" />
                      </a>
                    )}
                  </div>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}

      <Modal
        isOpen={active !== null}
        onClose={closeThread}
        size="xl"
        icon={<MessageSquare className="h-4 w-4" />}
        title={
          active
            ? `Thread · @${active.post.accountUsername || active.accountId}`
            : "Thread"
        }
        subtitle={
          active
            ? formatCommentExcerpt(active.post.content, 120) ||
              `Post ${active.post.id}`
            : undefined
        }
      >
        <div className="flex flex-col gap-4">
          {threadError && (
            <InlineAlert tone="error">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <span>{threadError}</span>
                {active && (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => loadThread(active)}
                  >
                    Tentar novamente
                  </Button>
                )}
              </div>
            </InlineAlert>
          )}

          {threadLoading && <LoadingState label="Carregando a thread..." />}

          {!threadLoading && thread && (
            <>
              <Card className="flex flex-wrap items-center justify-between gap-3 p-3">
                <div className="flex flex-col gap-0.5 text-xs text-slate-500">
                  <span>
                    <strong className="text-slate-700">
                      {countComments(thread.comments)}
                    </strong>{" "}
                    comentário(s) nesta página
                  </span>
                  <span>
                    {active?.post.commentCount ?? 0} no total do post
                  </span>
                </div>
                {active?.post.permalink && (
                  <a
                    href={active.post.permalink}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 text-xs font-semibold text-blue-600 hover:underline"
                  >
                    <ExternalLink className="h-3.5 w-3.5" />
                    Ver post no TikTok
                  </a>
                )}
              </Card>

              <div className="divide-y divide-slate-100 rounded-xl border border-slate-200 px-4">
                {thread.comments.length === 0 ? (
                  <p className="py-6 text-center text-sm text-slate-500">
                    Nenhum comentário nesta página.
                  </p>
                ) : (
                  thread.comments.map((comment) => (
                    <CommentNode
                      key={comment.id}
                      comment={comment}
                      depth={0}
                      busyKey={busyKey}
                      pinnedCommentId={pinnedCommentId}
                      onReply={(item) => setReplyTo(item)}
                      onPin={handlePin}
                      onLike={handleLike}
                      onHide={handleHide}
                    />
                  ))
                )}
              </div>

              {thread.hasMore && (
                <p className="text-center text-xs text-slate-400">
                  Há mais comentários nesta thread. A API pagina em blocos.
                </p>
              )}

              <div className="flex flex-col gap-2 rounded-xl border border-slate-200 bg-slate-50/60 p-3">
                {replyTo && (
                  <div className="flex items-center justify-between gap-2 text-xs text-slate-500">
                    <span>
                      Respondendo <strong>{formatCommentAuthor(replyTo.author)}</strong>
                    </span>
                    <Button variant="link" size="sm" onClick={() => setReplyTo(null)}>
                      Cancelar
                    </Button>
                  </div>
                )}
                <Textarea
                  value={replyText}
                  onChange={(event) => setReplyText(event.target.value)}
                  placeholder="Escreva a resposta ou gere um rascunho com a IA..."
                  maxLength={2200}
                />
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[11px] text-slate-400">
                    {replyText.length} caractere(s)
                  </span>
                  <div className="flex flex-wrap items-center gap-2">
                    <Button
                      variant="secondary"
                      size="sm"
                      isLoading={draftLoading}
                      onClick={handleDraft}
                      title="Gerar rascunho com OpenCode / deepseek-v4.1-flash"
                    >
                      <Sparkles className="h-3.5 w-3.5 text-violet-500" />
                      Sugerir com IA
                    </Button>
                    <Button
                      variant="primary"
                      size="sm"
                      isLoading={busyKey === "reply"}
                      disabled={!replyText.trim()}
                      onClick={handleReply}
                    >
                      <Send className="h-3.5 w-3.5" />
                      Responder
                    </Button>
                  </div>
                </div>
              </div>
            </>
          )}
        </div>
      </Modal>
    </div>
  );
}
