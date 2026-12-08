import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  diffCommentCounts,
  filterPostsWithNewComments,
  latestComment,
  mapCommentThread,
  mapInboxPost,
  mergeCommentStates,
} from "../../src/domain/comments/mapping.js";
import type { CommentInboxState, CommentedPost } from "../../src/domain/comments/types.js";

function post(overrides: Partial<CommentedPost> = {}): CommentedPost {
  return {
    id: "post-1",
    platform: "tiktok",
    accountId: "rebeca",
    externalAccountId: "zernio-acc",
    commentCount: 5,
    likeCount: 0,
    newCommentCount: 0,
    ...overrides,
  };
}

function state(overrides: Partial<CommentInboxState> = {}): CommentInboxState {
  return {
    accountId: "rebeca",
    postId: "post-1",
    knownCommentCount: 5,
    seenCommentCount: 5,
    lastNotifiedCommentCount: 5,
    ...overrides,
  };
}

describe("comments mapping", () => {
  it("maps an inbox post and normalizes the account username", () => {
    const mapped = mapInboxPost(
      {
        id: "179123",
        platform: "tiktok",
        accountId: "ext-1",
        accountUsername: "@rebeca",
        content: "  Nosso look novo  ",
        createdTime: "2026-11-08T15:00:00Z",
        commentCount: 4.8,
        likeCount: -2,
        permalink: "https://tiktok.com/x",
      },
      { accountId: "rebeca", externalAccountId: "fallback" }
    );

    assert.ok(mapped);
    assert.equal(mapped.id, "179123");
    assert.equal(mapped.accountId, "rebeca");
    assert.equal(mapped.externalAccountId, "ext-1");
    assert.equal(mapped.accountUsername, "rebeca");
    assert.equal(mapped.content, "Nosso look novo");
    assert.equal(mapped.commentCount, 4);
    assert.equal(mapped.likeCount, 0);
    assert.equal(mapped.permalink, "https://tiktok.com/x");
  });

  it("drops posts without an id and defaults the platform", () => {
    assert.equal(
      mapInboxPost({ commentCount: 2 }, { accountId: "a", externalAccountId: "e" }),
      null
    );
    const mapped = mapInboxPost(
      { id: "1", accountId: "e" },
      { accountId: "a", externalAccountId: "e" }
    );
    assert.equal(mapped?.platform, "tiktok");
  });

  it("maps a thread with nested replies, flags and cursor", () => {
    const thread = mapCommentThread(
      {
        comments: [
          {
            id: "c1",
            message: "amei",
            createdTime: "2026-11-08T10:00:00Z",
            from: { id: "u1", username: "ana", isOwner: false },
            likeCount: 2,
            replyCount: 1,
            canReply: true,
            canHide: true,
            isHidden: false,
            replies: [
              {
                id: "c1r1",
                message: "obrigada!",
                createdTime: "2026-11-08T11:00:00Z",
                from: { id: "owner", username: "rebeca", isOwner: true },
              },
            ],
          },
        ],
        pagination: { hasMore: true, cursor: "abc" },
        meta: { platform: "tiktok" },
      },
      { postId: "p1", accountId: "rebeca" }
    );

    assert.equal(thread.postId, "p1");
    assert.equal(thread.accountId, "rebeca");
    assert.equal(thread.platform, "tiktok");
    assert.equal(thread.hasMore, true);
    assert.equal(thread.cursor, "abc");
    assert.equal(thread.comments.length, 1);
    assert.equal(thread.comments[0].author?.username, "ana");
    assert.equal(thread.comments[0].canReply, true);
    assert.equal(thread.comments[0].replies[0].author?.isOwner, true);
  });

  it("puts the requested comment on top when commentId is used", () => {
    const thread = mapCommentThread(
      {
        comment: { id: "parent", message: "pergunta" },
        comments: [{ id: "reply-1", message: "resposta" }],
      },
      { postId: "p1", accountId: "a" }
    );

    assert.equal(thread.comments[0].id, "parent");
    assert.deepEqual(
      thread.comments[0].replies.map((reply) => reply.id),
      ["reply-1"]
    );
  });

  it("picks the newest comment of the tree, replies included", () => {
    const latest = latestComment([
      {
        id: "old",
        message: "antigo",
        createdTime: "2026-11-01T10:00:00Z",
        likeCount: 0,
        replyCount: 1,
        replies: [
          {
            id: "new",
            message: "novo",
            createdTime: "2026-11-09T10:00:00Z",
            author: { username: "bia" },
            likeCount: 0,
            replyCount: 0,
            replies: [],
          },
        ],
      },
    ]);

    assert.equal(latest?.id, "new");
    assert.equal(latest?.text, "novo");
    assert.equal(latest?.author, "@bia");
  });

  it("flags only posts with comments newer than the last seen count", () => {
    const posts = [
      post({ id: "post-1", commentCount: 5 }),
      post({ id: "post-2", commentCount: 3 }),
      post({ id: "post-3", commentCount: 9 }),
    ];
    const states = [
      state({ postId: "post-1", seenCommentCount: 2 }),
      state({ postId: "post-2", seenCommentCount: 3 }),
    ];

    const merged = mergeCommentStates(posts, states);
    assert.equal(merged[0].newCommentCount, 3);
    assert.equal(merged[1].newCommentCount, 0);
    // No state yet: first poll baselines instead of flagging everything.
    assert.equal(merged[2].newCommentCount, 0);

    assert.deepEqual(
      filterPostsWithNewComments(merged).map((item) => item.id),
      ["post-1"]
    );
  });

  it("attaches the remembered last comment to the post", () => {
    const merged = mergeCommentStates(
      [post({ id: "post-1" })],
      [
        state({
          postId: "post-1",
          lastCommentId: "c9",
          lastCommentText: "oi",
          lastCommentAuthor: "@ana",
          lastCommentAt: "2026-11-09T10:00:00Z",
        }),
      ]
    );

    assert.equal(merged[0].lastComment?.id, "c9");
    assert.equal(merged[0].lastComment?.text, "oi");
    assert.equal(merged[0].lastComment?.author, "@ana");
  });

  it("baselines a first-seen post but counts what was not notified yet", () => {
    const diffs = diffCommentCounts(
      [post({ id: "new-post" }), post({ id: "post-1", commentCount: 7 })],
      [state({ postId: "post-1", knownCommentCount: 5, lastNotifiedCommentCount: 5 })]
    );

    assert.equal(diffs[0].isFirstSeen, true);
    assert.equal(diffs[0].unnotified, 0);
    assert.equal(diffs[1].isFirstSeen, false);
    assert.equal(diffs[1].previousKnown, 5);
    assert.equal(diffs[1].unnotified, 2);
  });

  it("does not notify the same comments twice", () => {
    const [diff] = diffCommentCounts(
      [post({ id: "post-1", commentCount: 7 })],
      [state({ postId: "post-1", knownCommentCount: 7, lastNotifiedCommentCount: 7 })]
    );
    assert.equal(diff.unnotified, 0);
  });
});
