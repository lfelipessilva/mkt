import test from "node:test";
import assert from "node:assert/strict";
import {
  buildItemsSourceKey,
  workspacePanelKey,
} from "../src/components/content/content-utils.ts";
import { ACCOUNT_ROLES, CONTENT_SCOPES } from "../src/types.ts";

test("workspace panel keys are unique per scope and panel kind", () => {
  assert.equal(workspacePanelKey("single_man", "media"), "single_man-media");
  assert.equal(workspacePanelKey("shared", "media"), "shared-media");
  assert.equal(workspacePanelKey("listo", "media"), "listo-media");
  assert.equal(
    workspacePanelKey("single_woman", "archetypes"),
    "single_woman-archetypes"
  );
  assert.equal(workspacePanelKey("shared", "baits"), "shared-baits");

  const keys = [
    ...CONTENT_SCOPES.map((scope) => workspacePanelKey(scope, "media")),
    workspacePanelKey("listo", "media"),
    ...CONTENT_SCOPES.map((scope) => workspacePanelKey(scope, "archetypes")),
    ...CONTENT_SCOPES.map((scope) => workspacePanelKey(scope, "baits")),
  ];
  assert.equal(new Set(keys).size, keys.length);
});

test("scope transitions remount media, archetype and bait panels", () => {
  for (const role of ACCOUNT_ROLES) {
    assert.notEqual(
      workspacePanelKey(role, "media"),
      workspacePanelKey("shared", "media")
    );
    assert.notEqual(
      workspacePanelKey(role, "archetypes"),
      workspacePanelKey("shared", "archetypes")
    );
    assert.notEqual(
      workspacePanelKey(role, "baits"),
      workspacePanelKey("shared", "baits")
    );
  }
  assert.notEqual(
    workspacePanelKey("single_man", "archetypes"),
    workspacePanelKey("couple_women", "archetypes")
  );
  assert.notEqual(
    workspacePanelKey("single_man", "baits"),
    workspacePanelKey("couple_women", "baits")
  );
  assert.notEqual(
    workspacePanelKey("shared", "media"),
    workspacePanelKey("listo", "media")
  );
});

test("items draft source key changes across scopes even with empty or equal lists", () => {
  const emptyA = buildItemsSourceKey("single_man", "archetype", []);
  const emptyB = buildItemsSourceKey("single_woman", "archetype", []);
  assert.notEqual(emptyA, emptyB);

  const sameItem = [{ id: "item-1" }];
  assert.notEqual(
    buildItemsSourceKey("single_man", "bait", sameItem),
    buildItemsSourceKey("couple_women", "bait", sameItem)
  );

  // Same scope/kind/items keeps the key stable so unsaved drafts persist.
  assert.equal(
    buildItemsSourceKey("single_man", "archetype", sameItem),
    buildItemsSourceKey("single_man", "archetype", sameItem)
  );
  assert.notEqual(
    buildItemsSourceKey("single_man", "archetype", sameItem),
    buildItemsSourceKey("single_man", "bait", sameItem)
  );
});
