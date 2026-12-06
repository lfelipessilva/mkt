import { describe, it } from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import {
  INTRIGA_FAMILIES,
  PRIMARY_INTRIGA_FAMILIES,
  intrigaSeedKey,
  lastIntrigaBaitFamily,
  loadIntrigaSeeds,
  pickIntrigaFamily,
  pickIntrigaSeed,
  recentlyUsedIntrigaSeeds,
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
  it("carrega as 8 famílias com 14 sementes cada de config/intriga.json", () => {
    const seeds = loadIntrigaSeeds();
    assert.ok(seeds);
    assert.deepEqual(Object.keys(seeds).sort(), [...INTRIGA_FAMILIES].sort());
    for (const family of INTRIGA_FAMILIES) {
      assert.equal(seeds[family]?.length, 14, `${family} deveria ter 14 sementes`);
    }
    assert.equal(loadIntrigaSeeds(path.join(os.tmpdir(), "sem-intriga-aqui")), null);
  });

  it("toda família sorteada recebe uma semente da própria família", () => {
    const seeds = loadIntrigaSeeds()!;
    for (const family of INTRIGA_FAMILIES) {
      const seed = pickIntrigaSeed(family, new Set(), seeds);
      assert.ok(seed, `${family} sem semente`);
      assert.ok(seeds[family]!.includes(seed!), `${family} pegou semente de outra família`);
    }
  });

  it("semente recente não repete enquanto houver alternativa na família", () => {
    const seeds = loadIntrigaSeeds()!;
    const family = "tempo";
    const first = seeds[family]![0];
    const used = new Set([intrigaSeedKey(family, first)]);
    const picked = pickIntrigaSeed(family, used, seeds);

    assert.ok(picked);
    assert.notEqual(picked, first);
    assert.equal(recentlyUsedIntrigaSeeds({ baits: [{ bait: `intriga:${family}:abc123`, at: "" }] }).size, 1);
  });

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
    assert.ok(selection.baitSeed);

    const usedBaits = selection.usageUpdate.baits.map((entry) => entry.bait);
    assert.ok(usedBaits.includes(`intriga:${selection.baitFamily}`));
    assert.ok(
      usedBaits.includes(
        `intriga:${intrigaSeedKey(selection.baitFamily!, selection.baitSeed!)}`
      )
    );
  });

  it("sem biblioteca de sementes, cai para geração livre sem quebrar", async () => {
    const selection = await selectCarousel({
      pool: {} as any,
      role: "single_woman",
      archetypes: ["Título"],
      baits: [],
      randomCount: 3,
      intrigaSeeds: null,
      pools,
    });

    assert.ok(selection.baitFamily);
    assert.equal(selection.baitSeed, null);
    assert.ok(
      selection.usageUpdate.baits.some(
        (entry) => entry.bait === `intriga:${selection.baitFamily}`
      )
    );
    assert.ok(
      !selection.usageUpdate.baits.some((entry) =>
        entry.bait.startsWith(`intriga:${selection.baitFamily}:`)
      )
    );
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
