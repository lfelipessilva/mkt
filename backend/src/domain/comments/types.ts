export interface CommentAuthor {
  id?: string;
  name?: string;
  username?: string;
  picture?: string | null;
  isOwner?: boolean;
}

export interface CommentAttachment {
  type?: string;
  imageUrl?: string | null;
  url?: string | null;
}

export interface CommentItem {
  id: string;
  message: string;
  createdTime?: string;
  author?: CommentAuthor;
  likeCount: number;
  replyCount: number;
  replies: CommentItem[];
  platform?: string;
  url?: string | null;
  canReply?: boolean;
  canDelete?: boolean;
  canHide?: boolean;
  canLike?: boolean;
  isHidden?: boolean;
  isLiked?: boolean;
  attachment?: CommentAttachment | null;
  parentId?: string | null;
}

export interface CommentedPost {
  /** Zernio post id or the platform's own post id. */
  id: string;
  platform: string;
  /** Local account id (accounts.id), not the Zernio account id. */
  accountId: string;
  /** Zernio account id used for every write. */
  externalAccountId: string;
  accountUsername?: string;
  content?: string;
  picture?: string | null;
  permalink?: string | null;
  createdTime?: string;
  commentCount: number;
  likeCount: number;
  /** Comments received since the thread was last opened. */
  newCommentCount: number;
  lastComment?: LastComment | null;
}

export interface LastComment {
  id?: string;
  text: string;
  author?: string;
  createdTime?: string;
}

export interface CommentThread {
  postId: string;
  accountId: string;
  platform?: string;
  comments: CommentItem[];
  post?: Record<string, unknown> | null;
  hasMore: boolean;
  cursor?: string | null;
  meta?: Record<string, unknown>;
}

export interface CommentInboxState {
  accountId: string;
  postId: string;
  knownCommentCount: number;
  seenCommentCount: number;
  lastNotifiedCommentCount: number;
  lastCommentId?: string | null;
  lastCommentText?: string | null;
  lastCommentAuthor?: string | null;
  lastCommentAt?: string | null;
  lastPolledAt?: string | null;
  lastSeenAt?: string | null;
  lastNotifiedAt?: string | null;
}

export interface CommentInboxFailure {
  accountId: string;
  accountUsername?: string;
  error: string;
  code?: string;
}

export interface CommentInboxList {
  posts: CommentedPost[];
  failures: CommentInboxFailure[];
}
