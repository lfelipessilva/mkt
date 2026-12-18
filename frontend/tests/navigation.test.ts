import test from "node:test";
import assert from "node:assert/strict";
import {
  NAV_TABS,
  TAB_PATHS,
  buildTabUrl,
  parseDeepLinkParams,
  resolveLocation,
  workspaceUrl,
} from "../src/navigation.ts";

test("workspaceUrl maps shared and roles to canonical URLs", () => {
  assert.equal(workspaceUrl("shared"), "/compartilhado");
  assert.equal(workspaceUrl("single_man"), "/tipos/single_man");
  assert.equal(workspaceUrl("single_woman"), "/tipos/single_woman");
  assert.equal(workspaceUrl("couple_men"), "/tipos/couple_men");
  assert.equal(workspaceUrl("couple_women"), "/tipos/couple_women");
});

test("NAV_TABS replaces textos/midias with tipos/compartilhado", () => {
  assert.deepEqual(NAV_TABS, [
    "desempenho",
    "galeria",
    "contas",
    "tipos",
    "compartilhado",
    "rotina",
  ]);
  assert.equal(TAB_PATHS.tipos, "/tipos");
  assert.equal(TAB_PATHS.compartilhado, "/compartilhado");
  assert.equal("textos" in TAB_PATHS, false);
  assert.equal("midias" in TAB_PATHS, false);
});

test("valid role path resolves to tipos with workspaceScope", () => {
  for (const role of ["single_man", "single_woman", "couple_men", "couple_women"] as const) {
    assert.deepEqual(resolveLocation(`/tipos/${role}`, ""), {
      tab: "tipos",
      workspaceScope: role,
      url: `/tipos/${role}`,
    });
  }
  assert.deepEqual(resolveLocation("/tipos/single_man/", "").url, "/tipos/single_man");
});

test("compartilhado resolves shared scope", () => {
  assert.deepEqual(resolveLocation("/compartilhado", ""), {
    tab: "compartilhado",
    workspaceScope: "shared",
    url: "/compartilhado",
  });
});

test("legacy textos/midias paths and query tabs redirect to compartilhado", () => {
  for (const [pathname, search] of [
    ["/textos", ""],
    ["/midias", ""],
    ["/textos/", ""],
    ["/", "?tab=textos"],
    ["/", "?tab=midias"],
  ] as const) {
    assert.deepEqual(resolveLocation(pathname, search), {
      tab: "compartilhado",
      workspaceScope: "shared",
      url: "/compartilhado",
    });
  }
});

test("legacy query params map textos/midias to compartilhado", () => {
  assert.equal(parseDeepLinkParams("?tab=textos").tab, "compartilhado");
  assert.equal(parseDeepLinkParams("?tab=midias&run=abc").runId, "abc");
});

test("invalid role falls back to unknown-route behavior", () => {
  assert.deepEqual(resolveLocation("/tipos/unknown", ""), {
    tab: "desempenho",
    runId: undefined,
    url: "/desempenho",
  });
  assert.deepEqual(resolveLocation("/tipos/unknown", "?tab=galeria&run=run-1"), {
    tab: "galeria",
    runId: "run-1",
    url: "/galeria?run=run-1",
  });
});

test("path wins over legacy query and legacy integracoes still maps to rotina", () => {
  assert.deepEqual(resolveLocation("/galeria", "?tab=textos"), {
    tab: "galeria",
    runId: undefined,
    url: "/galeria",
  });
  assert.deepEqual(resolveLocation("/integracoes", ""), {
    tab: "rotina",
    runId: undefined,
    url: "/rotina",
  });
  assert.equal(buildTabUrl("compartilhado"), "/compartilhado");
});
