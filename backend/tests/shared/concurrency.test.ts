import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mapWithConcurrency } from "../../src/shared/concurrency.js";

describe("mapWithConcurrency", () => {
  it("limits active workers to the given limit and preserves input order", async () => {
    const items = [0, 1, 2, 3, 4];
    let active = 0;
    let maxActive = 0;

    const result = await mapWithConcurrency(items, 2, async (item) => {
      active++;
      maxActive = Math.max(maxActive, active);
      await new Promise((resolve) => setTimeout(resolve, 10));
      active--;
      return item * 2;
    });

    assert.equal(maxActive, 2, "should never run more than 2 workers at once");
    assert.deepEqual(result, [0, 2, 4, 6, 8]);
  });

  it("returns an empty array without calling the worker when there are no items", async () => {
    let calls = 0;
    const result = await mapWithConcurrency([], 4, async () => {
      calls++;
      return 1;
    });

    assert.deepEqual(result, []);
    assert.equal(calls, 0);
  });

  it("passes the original index of each item to the worker", async () => {
    const result = await mapWithConcurrency(["a", "b", "c"], 2, async (item, index) => `${index}:${item}`);
    assert.deepEqual(result, ["0:a", "1:b", "2:c"]);
  });

  it("propagates a rejected worker error", async () => {
    await assert.rejects(
      mapWithConcurrency([1, 2, 3], 2, async (n) => {
        if (n === 2) throw new Error("boom");
        return n;
      }),
      /boom/
    );
  });
});
