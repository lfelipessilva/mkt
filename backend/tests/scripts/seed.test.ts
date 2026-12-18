import { describe, it, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import { runMigrations } from "../../src/shared/db/migrate.js";
import { closePool } from "../../src/shared/db/client.js";
import { listAccounts } from "../../src/domain/accounts/store.js";
import { listContentItems } from "../../src/domain/content/items/store.js";
import { seedFromLegacy } from "../../scripts/seed-from-legacy.js";

const { Pool } = pg;
const __dirname = path.dirname(fileURLToPath(import.meta.url));

describe("Task 14: Legacy seed CLI (seed-from-legacy)", { timeout: 60000 }, () => {
  let container: StartedPostgreSqlContainer | null = null;
  let pool: pg.Pool;
  let tempFixtureDir: string;

  before(async () => {
    let connectionString = process.env.TEST_DATABASE_URL;

    if (!connectionString) {
      container = await new PostgreSqlContainer("postgres:16-alpine").start();
      connectionString = container.getConnectionUri();
      process.env.DATABASE_URL = connectionString;
    }

    pool = new Pool({ connectionString });
    await runMigrations(pool);

    tempFixtureDir = await fs.mkdtemp(path.join(os.tmpdir(), "seed-test-fixture-"));

    const fixtureAccounts = {
      accounts: [
        {
          id: "rebeca.andrade.daily",
          mediaRole: "mulher",
          persona: "Mulher jovem que mora sozinha.",
          postsPerRun: 1,
        },
        {
          id: "camila.e.thiago.ap",
          mediaRole: "casal",
          persona: "Casal recém morando junto.",
          postsPerRun: 1,
        },
      ],
      disabledAccounts: [
        {
          id: "lucas.mendes.rotina",
          mediaRole: "homem",
          persona: "Homem prático morando sozinho.",
          postsPerRun: 1,
        },
        {
          id: "renata.sousa.daily",
          mediaRole: "casal",
          persona: "Casal prático com 7 anos juntos.",
          postsPerRun: 1,
        },
      ],
    };

    const fixtureArchetypes = {
      archetypesByAccount: {
        "rebeca.andrade.daily": [
          "rebeca archetype 1",
          "rebeca archetype 2",
        ],
        "lucas.mendes.rotina": [
          "lucas archetype 1",
        ],
        "camila.e.thiago.ap": [
          "couple shared title duplicate",
          "camila unique archetype",
        ],
        "renata.sousa.daily": [
          "couple shared title duplicate",
          "renata unique archetype",
        ],
      },
    };

    const fixtureBaits = {
      baits: [
        "o truque da toalha",
        "o silêncio de 11 minutos",
        "a regra do primeiro gole",
      ],
    };

    await fs.writeFile(
      path.join(tempFixtureDir, "accounts.json"),
      JSON.stringify(fixtureAccounts, null, 2),
      "utf-8"
    );
    await fs.writeFile(
      path.join(tempFixtureDir, "archetypes.json"),
      JSON.stringify(fixtureArchetypes, null, 2),
      "utf-8"
    );
    await fs.writeFile(
      path.join(tempFixtureDir, "baits.json"),
      JSON.stringify(fixtureBaits, null, 2),
      "utf-8"
    );
  });

  beforeEach(async () => {
    await pool.query("TRUNCATE TABLE content_items, accounts CASCADE;");
  });

  after(async () => {
    if (tempFixtureDir) {
      await fs.rm(tempFixtureDir, { recursive: true, force: true }).catch(() => {});
    }
    await closePool();
    if (pool) await pool.end();
    if (container) await container.stop();
  });

  it("creates 4 accounts with exact role mappings and enabled status", async () => {
    const result = await seedFromLegacy({ configDir: tempFixtureDir, pool });
    assert.equal(result.accountsCount, 4);

    const accounts = await listAccounts(pool);
    assert.equal(accounts.length, 4);
    const byId = new Map(accounts.map((a) => [a.id, a]));

    const rebeca = byId.get("rebeca.andrade.daily");
    assert.ok(rebeca);
    assert.equal(rebeca.role, "single_woman");
    assert.equal(rebeca.enabled, true);
    assert.equal(rebeca.persona, "Mulher jovem que mora sozinha.");

    const camila = byId.get("camila.e.thiago.ap");
    assert.ok(camila);
    assert.equal(camila.role, "couple_women");
    assert.equal(camila.enabled, true);

    const lucas = byId.get("lucas.mendes.rotina");
    assert.ok(lucas);
    assert.equal(lucas.role, "single_man");
    assert.equal(lucas.enabled, false);

    const renata = byId.get("renata.sousa.daily");
    assert.ok(renata);
    assert.equal(renata.role, "couple_women");
    assert.equal(renata.enabled, false);
  });

  it("merges archetypes by role scope, dedupes texts, and keeps shared empty unless present", async () => {
    await seedFromLegacy({ configDir: tempFixtureDir, pool });

    const womanArchetypes = await listContentItems(
      { scope: "single_woman", kind: "archetype" },
      pool
    );
    assert.equal(womanArchetypes.length, 2);
    assert.deepEqual(
      womanArchetypes.map((a) => a.text).sort(),
      ["rebeca archetype 1", "rebeca archetype 2"].sort()
    );

    const manArchetypes = await listContentItems(
      { scope: "single_man", kind: "archetype" },
      pool
    );
    assert.equal(manArchetypes.length, 1);
    assert.equal(manArchetypes[0].text, "lucas archetype 1");

    const coupleArchetypes = await listContentItems(
      { scope: "couple_women", kind: "archetype" },
      pool
    );
    assert.equal(coupleArchetypes.length, 3);
    assert.deepEqual(
      coupleArchetypes.map((a) => a.text).sort(),
      [
        "camila unique archetype",
        "couple shared title duplicate",
        "renata unique archetype",
      ].sort()
    );

    const sharedArchetypes = await listContentItems(
      { scope: "shared", kind: "archetype" },
      pool
    );
    assert.equal(sharedArchetypes.length, 0);

    const coupleMenArchetypes = await listContentItems(
      { scope: "couple_men", kind: "archetype" },
      pool
    );
    assert.equal(coupleMenArchetypes.length, 0);
  });

  it("seeds baits into scope = shared as kind = bait", async () => {
    const result = await seedFromLegacy({ configDir: tempFixtureDir, pool });
    assert.equal(result.baitsCount, 3);

    const sharedBaits = await listContentItems(
      { scope: "shared", kind: "bait" },
      pool
    );
    assert.equal(sharedBaits.length, 3);
    assert.deepEqual(
      sharedBaits.map((b) => b.text).sort(),
      [
        "a regra do primeiro gole",
        "o silêncio de 11 minutos",
        "o truque da toalha",
      ].sort()
    );
    assert.ok(sharedBaits.every((b) => b.kind === "bait"));

    const roleBaits = await listContentItems(
      { scope: "single_woman", kind: "bait" },
      pool
    );
    assert.equal(roleBaits.length, 0);
  });

  it("ignores intrigue.json and only seeds baits.json", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "seed-intriga-test-"));
    try {
      await fs.writeFile(
        path.join(dir, "baits.json"),
        JSON.stringify({ baits: ["o truque da toalha"] }),
        "utf-8"
      );
      await fs.writeFile(
        path.join(dir, "intriga.json"),
        JSON.stringify({
          tempo: ["essa cozinha ficou pronta em 1 fim de semana"],
          valor: ["ap no leblon, 800 de aluguel"],
        }),
        "utf-8"
      );

      const result = await seedFromLegacy({ configDir: dir, pool });
      assert.equal(result.baitsCount, 1);

      const baits = await listContentItems({ scope: "shared", kind: "bait" }, pool);
      assert.deepEqual(baits.map((b) => b.text), ["o truque da toalha"]);
      assert.ok(
        !baits.some((b) => b.text.includes("cozinha ficou pronta") || b.text.includes("leblon"))
      );
    } finally {
      await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
    }
  });

  it("seeds shared archetypes if present in legacy", async () => {
    const dirWithShared = await fs.mkdtemp(path.join(os.tmpdir(), "seed-shared-test-"));
    try {
      await fs.writeFile(
        path.join(dirWithShared, "archetypes.json"),
        JSON.stringify({
          shared: ["shared archetype from legacy"],
          archetypesByAccount: {
            "rebeca.andrade.daily": ["rebeca title"],
          },
        }),
        "utf-8"
      );

      await seedFromLegacy({ configDir: dirWithShared, pool });

      const shared = await listContentItems(
        { scope: "shared", kind: "archetype" },
        pool
      );
      assert.equal(shared.length, 1);
      assert.equal(shared[0].text, "shared archetype from legacy");
    } finally {
      await fs.rm(dirWithShared, { recursive: true, force: true }).catch(() => {});
    }
  });

  it("is idempotent: re-running does not produce duplicate rows or fail", async () => {
    await seedFromLegacy({ configDir: tempFixtureDir, pool });
    const firstAccounts = await listAccounts(pool);
    const firstContent = await listContentItems({}, pool);

    await seedFromLegacy({ configDir: tempFixtureDir, pool });
    const secondAccounts = await listAccounts(pool);
    const secondContent = await listContentItems({}, pool);

    assert.equal(secondAccounts.length, firstAccounts.length);
    assert.equal(secondContent.length, firstContent.length);
  });

  it("handles non-existent or empty config directory gracefully", async () => {
    const emptyDir = path.join(os.tmpdir(), "non-existent-seed-dir-" + Date.now());
    const result = await seedFromLegacy({ configDir: emptyDir, pool });
    assert.equal(result.accountsCount, 0);
    assert.equal(result.archetypesCount, 0);
    assert.equal(result.baitsCount, 0);
  });

  it("seeds successfully from actual repo config directory", async () => {
    const repoConfigDir = path.resolve(__dirname, "../../../config");
    const result = await seedFromLegacy({ configDir: repoConfigDir, pool });

    assert.equal(result.accountsCount, 4);

    const accounts = await listAccounts(pool);
    assert.equal(accounts.length, 4);
    assert.equal(accounts.filter((a) => a.enabled).length, 2);
    assert.equal(accounts.filter((a) => !a.enabled).length, 2);

    for (const role of ["single_woman", "single_man", "couple_women"] as const) {
      const archs = await listContentItems({ scope: role, kind: "archetype" }, pool);
      assert.ok(archs.length >= 1, `Role ${role} should have >= 1 archetype`);
    }

    const baits = await listContentItems({ scope: "shared", kind: "bait" }, pool);
    assert.equal(baits.length, 26);
    assert.ok(baits.every((b) => b.kind === "bait"));
  });
});
