import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  INTRIGA_FAMILIES,
  PRIMARY_INTRIGA_FAMILIES,
  lastIntrigaBaitFamily,
  pickIntrigaFamily,
  selectCarousel,
  type UsageData,
} from "../../src/pipeline/select.js";

const pools = {
  cover: [
    { filename: "capa_1.jpg", path: "media/single_woman/cover/capa_1.jpg" },
  ],
  random: [
    { filename: "cozinha_1.jpg", path: "media/single_woman/random/cozinha_1.jpg" },
    { filename: "mercado_1.jpg", path: "media/single_woman/random/mercado_1.jpg" },
    { filename: "despensa_1.jpg", path: "media/single_woman/random/despensa_1.jpg" },
  ],
  listo: [{ filename: "listo_1.jpg", path: "media/listo/listo_1.jpg" }],
};

function usageWithFamily(family: string, at: string): UsageData {
  return {
    entries: [],
    baits: [
      { bait: "a regra do primeiro gole", at: "2025-01-01T00:00:00.000Z" },
      { bait: `intriga:${family}`, at },
    ],
  };
}

describe("pipeline: bait de intriga", () => {
  it("encontra a última família de intriga e ignora mistérios", () => {
    const usage = usageWithFamily("tempo", "2025-01-02T00:00:00.000Z");
    assert.equal(lastIntrigaBaitFamily(usage), "tempo");
    assert.equal(lastIntrigaBaitFamily({ baits: [{ bait: "a regra do café", at: "" }] }), null);
    assert.equal(lastIntrigaBaitFamily(null), null);
  });

  it("sorteia família sem repetir a anterior e dá preferência às primárias", () => {
    const withoutPrevious = new Set<string>();
    for (let i = 0; i < 300; i++) {
      const family = pickIntrigaFamily("tempo");
      assert.notEqual(family, "tempo");
      assert.ok((INTRIGA_FAMILIES as readonly string[]).includes(family));
      withoutPrevious.add(family);
    }
    assert.deepEqual(
      [...withoutPrevious].sort(),
      (INTRIGA_FAMILIES as readonly string[]).filter((f) => f !== "tempo").sort()
    );

    const anyFamily = new Set<string>();
    for (let i = 0; i < 300; i++) anyFamily.add(pickIntrigaFamily(null));
    for (const primary of PRIMARY_INTRIGA_FAMILIES) {
      assert.ok(anyFamily.has(primary), `família primária ${primary} não apareceu`);
    }
  });

  it("selectCarousel gera bait de intriga e registra a família quando não há mistério", async () => {
    const usage = usageWithFamily("tempo", "2025-01-02T00:00:00.000Z");

    const selection = await selectCarousel({
      pool: {} as any,
      role: "single_woman",
      archetypes: ["Como parar de repetir compra"],
      baits: [],
      usage,
      usageDays: 3650,
      randomCount: 3,
      pools,
    });

    assert.equal(selection.baitTrigger, null);
    assert.equal(selection.lastBaitFamily, "tempo");
    assert.ok(selection.baitFamily);
    assert.notEqual(selection.baitFamily, "tempo");

    const lastUsage = selection.usageUpdate.baits.at(-1);
    assert.equal(lastUsage?.bait, `intriga:${selection.baitFamily}`);
  });

  it("selectCarousel sempre devolve exatamente um dos dois tipos de bait", async () => {
    const selection = await selectCarousel({
      pool: {} as any,
      role: "single_woman",
      archetypes: ["Título"],
      baits: ["a regra do último gole"],
      randomCount: 3,
      pools,
    });

    assert.ok(
      (selection.baitTrigger && selection.baitFamily === null) ||
        (selection.baitTrigger === null && selection.baitFamily !== null)
    );
  });
});
