import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import type { Pool } from "pg";
import { seedIntriga } from "../../scripts/seed-intriga.js";

interface FakeBaitRow {
  id: string;
  scope: string;
  body: string;
  family: string | null;
  sort_order: number;
  active: boolean;
}

class FakePool {
  rows: FakeBaitRow[];
  queries: string[] = [];
  private nextId = 1;

  constructor(rows: FakeBaitRow[] = []) {
    this.rows = rows.map((row) => ({ ...row }));
  }

  async query<T>(
    text: string,
    params: unknown[] = []
  ): Promise<{ rows: T[]; rowCount: number }> {
    this.queries.push(text);
    const sql = text.replace(/\s+/g, " ").trim();

    if (sql.startsWith("SELECT id, family FROM baits")) {
      const [scope, body] = params as [string, string];
      const row = this.rows.find(
        (candidate) => candidate.scope === scope && candidate.body === body
      );
      return {
        rows: (row ? [{ id: row.id, family: row.family }] : []) as T[],
        rowCount: row ? 1 : 0,
      };
    }

    if (sql.startsWith("SELECT COALESCE(MAX(sort_order)")) {
      const [scope] = params as [string];
      const maxSortOrder = this.rows
        .filter((row) => row.scope === scope)
        .reduce((max, row) => Math.max(max, row.sort_order), -1);
      return {
        rows: [{ next_sort_order: maxSortOrder + 1 }] as T[],
        rowCount: 1,
      };
    }

    if (sql.startsWith("INSERT INTO baits")) {
      const [id, scope, body, family, sortOrder] = params as [
        string,
        string,
        string,
        string,
        number,
      ];
      this.rows.push({
        id,
        scope,
        body,
        family,
        sort_order: sortOrder,
        active: true,
      });
      return { rows: [{ id }] as T[], rowCount: 1 };
    }

    if (sql.startsWith("UPDATE baits SET family")) {
      const [family, id] = params as [string, string];
      const row = this.rows.find((candidate) => candidate.id === id);
      if (!row) throw new Error(`FakePool: bait ${id} not found`);
      row.family = family;
      return { rows: [] as T[], rowCount: 1 };
    }

    throw new Error(`FakePool: unexpected query: ${sql}`);
  }

  asPool(): Pool {
    return this as unknown as Pool;
  }
}

const FIXTURE_SEEDS = {
  tempo: [
    "essa cozinha ficou pronta em 1 fim de semana",
    "pintei o apê inteiro em 2 dias",
  ],
  valor: ["ap no leblon, 800 de aluguel"],
};

function fakeRow(overrides: Partial<FakeBaitRow>): FakeBaitRow {
  return {
    id: `bait-${Math.random().toString(36).slice(2)}`,
    scope: "shared",
    body: "",
    family: null,
    sort_order: 0,
    active: true,
    ...overrides,
  };
}

describe("seed-intriga (shape-only, sem replace)", () => {
  let configDir: string;

  before(async () => {
    configDir = await fs.mkdtemp(path.join(os.tmpdir(), "seed-intriga-only-"));
    await fs.writeFile(
      path.join(configDir, "intriga.json"),
      JSON.stringify(FIXTURE_SEEDS, null, 2),
      "utf-8"
    );
  });

  after(async () => {
    if (configDir) {
      await fs.rm(configDir, { recursive: true, force: true }).catch(() => {});
    }
  });

  it("insere quando o body ainda não existe", async () => {
    const pool = new FakePool();

    const result = await seedIntriga({ configDir, pool: pool.asPool() });

    assert.equal(result.inserted, 3);
    assert.equal(result.updated, 0);
    assert.equal(result.existing, 0);
    assert.equal(pool.rows.length, 3);
    assert.deepEqual(
      pool.rows.map((row) => row.family).sort(),
      ["tempo", "tempo", "valor"]
    );
    assert.deepEqual(
      pool.rows
        .filter((row) => row.scope === "shared")
        .map((row) => row.sort_order)
        .sort((a, b) => a - b),
      [0, 1, 2]
    );
    assert.ok(pool.rows.every((row) => row.active === true));
  });

  it("não duplica na segunda execução", async () => {
    const pool = new FakePool();
    const poolRef = pool.asPool();

    const first = await seedIntriga({ configDir, pool: poolRef });
    const rowsAfterFirst = pool.rows.length;
    const second = await seedIntriga({ configDir, pool: poolRef });

    assert.equal(first.inserted, 3);
    assert.equal(second.inserted, 0);
    assert.equal(second.updated, 0);
    assert.equal(second.existing, 3);
    assert.equal(pool.rows.length, rowsAfterFirst);
  });

  it("corrige a family quando o body já existe com família errada", async () => {
    const body = FIXTURE_SEEDS.tempo[0];
    const pool = new FakePool([
      fakeRow({
        id: "bait-existente",
        body,
        family: "valor",
        sort_order: 5,
        active: false,
      }),
    ]);

    const result = await seedIntriga({ configDir, pool: pool.asPool() });

    const row = pool.rows.find((candidate) => candidate.id === "bait-existente");
    assert.ok(row);
    assert.equal(row.family, "tempo");
    assert.equal(row.body, body);
    assert.equal(row.sort_order, 5);
    assert.equal(row.active, false);
    assert.equal(result.updated, 1);
    assert.equal(result.inserted, 2);
    assert.equal(pool.rows.length, 3);
  });

  it("corrige family null sem alterar o body da semente", async () => {
    const body = FIXTURE_SEEDS.valor[0];
    const pool = new FakePool([
      fakeRow({ id: "bait-misterio", body, family: null, sort_order: 9 }),
    ]);

    const result = await seedIntriga({ configDir, pool: pool.asPool() });

    const row = pool.rows.find((candidate) => candidate.id === "bait-misterio");
    assert.ok(row);
    assert.equal(row.family, "valor");
    assert.equal(row.body, body);
    assert.equal(row.sort_order, 9);
    assert.equal(result.updated, 1);
  });

  it("nunca emite DELETE", async () => {
    const pool = new FakePool([
      fakeRow({ id: "bait-misterio", body: "o truque da toalha", family: null }),
    ]);

    await seedIntriga({ configDir, pool: pool.asPool() });

    assert.ok(pool.queries.length > 0);
    assert.ok(
      pool.queries.every((query) => !/\bDELETE\b/i.test(query)),
      "seed de intriga não pode deletar baits"
    );
  });

  it("não mexe nos baits de mistério (family null) fora do intriga.json", async () => {
    const mystery = fakeRow({
      id: "bait-misterio",
      body: "o truque da toalha",
      family: null,
      sort_order: 3,
      active: true,
    });
    const pool = new FakePool([mystery]);

    await seedIntriga({ configDir, pool: pool.asPool() });

    const row = pool.rows.find((candidate) => candidate.id === "bait-misterio");
    assert.ok(row);
    assert.equal(row.family, null);
    assert.equal(row.body, "o truque da toalha");
    assert.equal(row.sort_order, 3);
    assert.equal(row.active, true);
    assert.equal(pool.rows.length, 4);
  });

  it("sai sem escrever nada quando intriga.json não existe", async () => {
    const emptyDir = await fs.mkdtemp(
      path.join(os.tmpdir(), "seed-intriga-empty-")
    );
    const pool = new FakePool();

    try {
      const result = await seedIntriga({
        configDir: emptyDir,
        pool: pool.asPool(),
      });

      assert.equal(result.inserted, 0);
      assert.equal(result.updated, 0);
      assert.equal(result.existing, 0);
      assert.equal(pool.rows.length, 0);
      assert.equal(pool.queries.length, 0);
    } finally {
      await fs.rm(emptyDir, { recursive: true, force: true }).catch(() => {});
    }
  });
});
