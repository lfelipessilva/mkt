import test from "node:test";
import assert from "node:assert/strict";
import {
  buildContentItemInputs,
  drawCombination,
  formatAvgViews,
  formatShortDate,
  getActivePoolIssues,
} from "../src/components/content/content-utils.ts";
import type {
  ContentWorkspaceResponse,
  WorkspaceContentItem,
  WorkspaceMediaAsset,
} from "../src/types.ts";

function mediaAsset(
  id: string,
  category: "cover" | "random" | "listo",
  active = true
): WorkspaceMediaAsset {
  return {
    id,
    scope: "single_woman",
    origin: "single_woman",
    category,
    storage_path: `media/${id}.jpg`,
    filename: `${id}.jpg`,
    active,
    stats: { uses: 0, last_used_at: null },
  };
}

function contentItem(
  id: string,
  kind: "archetype" | "bait",
  active = true
): WorkspaceContentItem {
  return {
    id,
    scope: "single_woman",
    origin: "single_woman",
    kind,
    text: `texto-${id}`,
    sort_order: 0,
    active,
    stats: {
      uses: 0,
      last_used_at: null,
      published_count: 0,
      avg_views: null,
    },
  };
}

function workspace(overrides: Partial<ContentWorkspaceResponse> = {}): ContentWorkspaceResponse {
  return {
    scope: "single_woman",
    accounts: [],
    archetypes: [contentItem("a1", "archetype"), contentItem("a2", "archetype", false)],
    baits: [contentItem("b1", "bait"), contentItem("b2", "bait", false)],
    media: {
      cover: [mediaAsset("c1", "cover"), mediaAsset("c2", "cover", false)],
      random: [
        mediaAsset("r1", "random"),
        mediaAsset("r2", "random"),
        mediaAsset("r3", "random"),
        mediaAsset("r4", "random"),
        mediaAsset("r5", "random", false),
      ],
      listo: [mediaAsset("l1", "listo"), mediaAsset("l2", "listo", false)],
    },
    ...overrides,
  };
}

test("buildContentItemInputs drops temp ids, trims text and assigns sort_order", () => {
  const payload = buildContentItemInputs([
    { key: "temp-1", text: "  primeiro  ", active: true },
    { key: "real-1", id: "real-1", text: "segundo", active: false },
  ]);

  assert.deepEqual(payload, [
    { text: "primeiro", sort_order: 0, active: true },
    { id: "real-1", text: "segundo", sort_order: 1, active: false },
  ]);
});

test("format helpers handle null and values", () => {
  assert.equal(formatShortDate(null), "—");
  assert.equal(formatShortDate("2026-12-18T12:00:00"), "18/12/2026");
  assert.equal(formatAvgViews(null), "—");
  assert.equal(formatAvgViews(1820), "1.820");
});

test("getActivePoolIssues lists every missing active pool requirement", () => {
  assert.deepEqual(getActivePoolIssues(workspace()), []);

  const empty = workspace({
    archetypes: [contentItem("a1", "archetype", false)],
    baits: [contentItem("b1", "bait", false)],
    media: {
      cover: [mediaAsset("c1", "cover", false)],
      random: [mediaAsset("r1", "random"), mediaAsset("r2", "random")],
      listo: [],
    },
  });
  assert.equal(getActivePoolIssues(empty).length, 5);
});

test("drawCombination picks only active items and 3 randoms when rng is 0", () => {
  const draw = drawCombination(workspace(), () => 0);

  assert.ok(draw);
  assert.equal(draw.cover.id, "c1");
  assert.equal(draw.listo.id, "l1");
  assert.equal(draw.archetype.id, "a1");
  assert.equal(draw.bait.id, "b1");
  assert.equal(draw.randoms.length, 3);
  assert.equal(new Set(draw.randoms.map((item) => item.id)).size, 3);
  assert.ok(
    draw.randoms.every((item) => item.active && item.category === "random")
  );
});

test("drawCombination can pick 4 distinct active randoms when rng is near 1", () => {
  const draw = drawCombination(workspace(), () => 0.99);

  assert.ok(draw);
  assert.equal(draw.cover.id, "c1");
  assert.equal(draw.randoms.length, 4);
  assert.equal(new Set(draw.randoms.map((item) => item.id)).size, 4);
  assert.ok(draw.randoms.every((item) => item.active));
});

test("drawCombination returns null when the active pool is insufficient", () => {
  const draw = drawCombination(
    workspace({
      media: { cover: [], random: [], listo: [] },
    }),
    () => 0
  );

  assert.equal(draw, null);
});
