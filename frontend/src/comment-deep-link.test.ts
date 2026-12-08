import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  buildTabUrl,
  parseDeepLinkParams,
  resolveLocation,
} from "./navigation";

describe("comment inbox deep links", () => {
  it("parses the thread post and account from a legacy tab link", () => {
    assert.deepEqual(
      parseDeepLinkParams("?tab=comentarios&post=179&account=rebeca"),
      { tab: "comentarios", commentPostId: "179", commentAccountId: "rebeca" }
    );
  });

  it("parses post fields independently and ignores them outside the comments tab", () => {
    assert.deepEqual(parseDeepLinkParams("?tab=galeria&post=179&account=rebeca"), {
      tab: "galeria",
      commentPostId: "179",
      commentAccountId: "rebeca",
    });
    assert.deepEqual(resolveLocation("/galeria", "?post=179&account=rebeca"), {
      tab: "galeria",
      runId: undefined,
      url: "/galeria",
    });
  });

  it("resolves a path-based thread link without ?tab", () => {
    assert.deepEqual(resolveLocation("/comentarios", "?post=179&account=rebeca"), {
      tab: "comentarios",
      runId: undefined,
      url: "/comentarios?post=179&account=rebeca",
      comment: { postId: "179", accountId: "rebeca" },
    });
  });

  it("resolves to the comment thread URL", () => {
    assert.deepEqual(resolveLocation("/", "?tab=comentarios&post=179&account=rebeca"), {
      tab: "comentarios",
      runId: undefined,
      url: "/comentarios?post=179&account=rebeca",
      comment: { postId: "179", accountId: "rebeca" },
    });
  });

  it("round-trips through buildTabUrl", () => {
    assert.equal(
      buildTabUrl("comentarios", undefined, { postId: "179", accountId: "rebeca" }),
      "/comentarios?post=179&account=rebeca"
    );
    assert.equal(buildTabUrl("comentarios"), "/comentarios");
  });
});
