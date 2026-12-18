import test from "node:test";
import assert from "node:assert/strict";
import {
  clearToken,
  deleteContentItem,
  getContentItems,
  getContentWorkspace,
  putContentItems,
  setToken,
} from "../src/api.ts";

interface Call {
  url: string;
  init?: RequestInit;
}

function installFetchMock(): Call[] {
  const calls: Call[] = [];
  globalThis.fetch = async (input, init) => {
    calls.push({ url: String(input), init });
    return new Response(JSON.stringify([]), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  };
  return calls;
}

test.beforeEach(() => {
  setToken("test-token");
});

test.afterEach(() => {
  clearToken();
});

test("getContentItems requests the unified content items route with filters", async () => {
  const calls = installFetchMock();

  await getContentItems("single_woman", "bait");

  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "/api/v1/content/items?scope=single_woman&kind=bait");
  const headers = new Headers(calls[0].init?.headers);
  assert.equal(headers.get("Authorization"), "Bearer test-token");
});

test("getContentItems without filters omits the query string", async () => {
  const calls = installFetchMock();

  await getContentItems();

  assert.equal(calls[0].url, "/api/v1/content/items");
});

test("putContentItems sends scope, kind and items as JSON", async () => {
  const calls = installFetchMock();
  const items = [
    { text: "Primeiro" },
    { id: "item-1", text: "Segundo", sort_order: 1, active: false },
  ];

  await putContentItems("shared", "archetype", items);

  assert.equal(calls[0].url, "/api/v1/content/items");
  assert.equal(calls[0].init?.method, "PUT");
  const headers = new Headers(calls[0].init?.headers);
  assert.equal(headers.get("Content-Type"), "application/json");
  assert.deepEqual(JSON.parse(String(calls[0].init?.body)), {
    scope: "shared",
    kind: "archetype",
    items,
  });
});

test("deleteContentItem encodes the id and uses DELETE", async () => {
  const calls = installFetchMock();

  await deleteContentItem("abc/def");

  assert.equal(calls[0].url, "/api/v1/content/items/abc%2Fdef");
  assert.equal(calls[0].init?.method, "DELETE");
});

test("getContentWorkspace requests the aggregated workspace for its scope", async () => {
  const calls = installFetchMock();

  await getContentWorkspace("couple_men");

  assert.equal(calls[0].url, "/api/v1/content/workspaces/couple_men");
});
