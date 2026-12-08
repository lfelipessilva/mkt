import { describe, it } from "node:test";
import assert from "node:assert/strict";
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
} from "./comments";
import type { CommentItem, CommentPostSummary } from "./types";

function post(overrides: Partial<CommentPostSummary> = {}): CommentPostSummary {
  return {
    id: "post-1",
    platform: "tiktok",
    accountId: "rebeca",
    externalAccountId: "ext-1",
    commentCount: 3,
    likeCount: 0,
    newCommentCount: 0,
    ...overrides,
  };
}

function comment(overrides: Partial<CommentItem> = {}): CommentItem {
  return {
    id: "c1",
    message: "oi",
    likeCount: 0,
    replyCount: 0,
    replies: [],
    ...overrides,
  };
}

describe("comment inbox helpers", () => {
  it("filters posts by the selected account", () => {
    const posts = [post(), post({ id: "post-2", accountId: "ana" })];
    assert.equal(filterCommentPostsByAccount(posts, "all").length, 2);
    assert.deepEqual(
      filterCommentPostsByAccount(posts, "rebeca").map((item) => item.id),
      ["post-1"]
    );
    assert.deepEqual(filterCommentPostsByAccount(posts, "nobody"), []);
  });

  it("sums the new comments of the visible posts", () => {
    assert.equal(
      totalNewComments([
        post({ newCommentCount: 2 }),
        post({ id: "post-2", newCommentCount: 3 }),
        post({ id: "post-3", newCommentCount: 0 }),
      ]),
      5
    );
  });

  it("filters and sorts posts by new comments", () => {
    const posts = [
      post({ id: "old", newCommentCount: 0, createdTime: "2026-11-01T10:00:00Z" }),
      post({ id: "new-1", newCommentCount: 1, createdTime: "2026-11-02T10:00:00Z" }),
      post({ id: "new-3", newCommentCount: 3, createdTime: "2026-11-03T10:00:00Z" }),
    ];

    assert.deepEqual(
      filterCommentPostsWithNew(posts, true).map((item) => item.id),
      ["new-1", "new-3"]
    );
    assert.equal(filterCommentPostsWithNew(posts, false).length, 3);
    assert.deepEqual(
      sortCommentPosts(posts).map((item) => item.id),
      ["new-3", "new-1", "old"]
    );
  });

  it("formats the comment author", () => {
    assert.equal(formatCommentAuthor({ username: "@ana" }), "@ana");
    assert.equal(formatCommentAuthor({ name: "Ana" }), "Ana");
    assert.equal(formatCommentAuthor(null), "Anônimo");
  });

  it("excerpts long text and collapses whitespace", () => {
    assert.equal(formatCommentExcerpt("  oi   tudo bem  "), "oi tudo bem");
    const excerpt = formatCommentExcerpt("a".repeat(50), 10);
    assert.equal(excerpt.length, 10);
    assert.ok(excerpt.endsWith("…"));
  });

  it("formats relative times with an injectable now", () => {
    const now = Date.parse("2026-11-10T12:00:00Z");
    assert.equal(formatCommentTime("2026-11-10T11:59:40Z", now), "agora");
    assert.equal(formatCommentTime("2026-11-10T11:45:00Z", now), "15 min");
    assert.equal(formatCommentTime("2026-11-10T09:00:00Z", now), "3 h");
    assert.equal(formatCommentTime("2026-11-08T12:00:00Z", now), "2 d");
    assert.equal(formatCommentTime(undefined, now), "");
  });

  it("patches a nested comment without mutating the tree", () => {
    const tree = [
      comment({
        id: "parent",
        replies: [comment({ id: "child", likeCount: 1 })],
      }),
    ];

    const updated = updateCommentInTree(tree, "child", { isLiked: true });

    assert.equal(updated[0].replies[0].isLiked, true);
    assert.equal(tree[0].replies[0].isLiked, undefined);
    assert.equal(updated[0].replies[0].likeCount, 1);
  });

  it("counts comments recursively", () => {
    assert.equal(
      countComments([
        comment({ replies: [comment({ id: "r1" }), comment({ id: "r2" })] }),
        comment({ id: "c2" }),
      ]),
      4
    );
  });
});
