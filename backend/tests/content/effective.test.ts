import { describe, it, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import pg from "pg";
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import { runMigrations } from "../../src/shared/db/migrate.js";
import { closePool } from "../../src/shared/db/client.js";
import { isAppError } from "../../src/shared/errors.js";
import { upsertAccount } from "../../src/domain/accounts/store.js";
import { replaceContentItemsForScope } from "../../src/domain/content/items/store.js";
import type {
  ContentItem,
  ContentKind,
  ContentScope,
} from "../../src/domain/content/items/schemas.js";
import {
  mergeContentItems,
  normalizeContentText,
  scopesForRole,
  loadEffectiveForAccount,
} from "../../src/domain/content/effective.js";

const { Pool } = pg;

function item(
  id: string,
  scope: ContentScope,
  text: string,
  sort_order = 0,
  kind: ContentKind = "archetype"
): ContentItem {
  return { id, scope, kind, text, sort_order, active: true };
}

describe("effective content merge (dedupe)", { timeout: 60000 }, () => {
  describe("Step 1: mergeContentItems", () => {
    it("dedupes shared and role items, role winning on conflict", () => {
      const sharedRows: ContentItem[] = [
        item("shared-1", "shared", "Romance Real", 1),
        item("shared-2", "shared", "Dicas Gerais", 2),
      ];
      const roleRows: ContentItem[] = [
        item("role-1", "couple_men", "Romance Real", 0),
        item("role-2", "couple_men", "Aventuras a Dois", 1),
      ];

      const merged = mergeContentItems(sharedRows, roleRows);
      assert.equal(merged.length, 3);

      const romance = merged.find(
        (a) => normalizeContentText(a.text) === "romance real"
      );
      assert.ok(romance);
      assert.equal(romance.id, "role-1");
      assert.equal(romance.scope, "couple_men");
      assert.equal(romance.sort_order, 0);
      assert.ok(merged.some((a) => a.id === "shared-2"));
      assert.ok(merged.some((a) => a.id === "role-2"));
    });

    it("dedupes text with whitespace and case variations (role wins)", () => {
      const sharedRows: ContentItem[] = [
        item("shared-1", "shared", "Vida Saudável", 0, "bait"),
      ];
      const roleRows: ContentItem[] = [
        item("role-1", "single_woman", "  vida saudável  ", 0, "bait"),
      ];

      const merged = mergeContentItems(sharedRows, roleRows);
      assert.equal(merged.length, 1);
      assert.equal(merged[0].id, "role-1");
      assert.equal(merged[0].scope, "single_woman");
    });

    it("dedupes duplicates inside shared and handles empty arrays", () => {
      const sharedRows: ContentItem[] = [
        item("s1", "shared", "Bait", 0, "bait"),
        item("s2", "shared", "  BAIT ", 1, "bait"),
      ];

      assert.deepEqual(mergeContentItems([], []), []);
      assert.equal(mergeContentItems(sharedRows, []).length, 1);
      assert.equal(mergeContentItems(sharedRows, []).length, 1);
      assert.equal(mergeContentItems([], sharedRows).length, 1);
    });
  });

  describe("scopesForRole helper", () => {
    it("returns [shared, role] for any valid account role", () => {
      assert.deepEqual(scopesForRole("single_man"), ["shared", "single_man"]);
      assert.deepEqual(scopesForRole("single_woman"), ["shared", "single_woman"]);
      assert.deepEqual(scopesForRole("couple_men"), ["shared", "couple_men"]);
      assert.deepEqual(scopesForRole("couple_women"), ["shared", "couple_women"]);
    });
  });

  describe("Step 2: loadEffectiveForAccount DB loader", () => {
    let container: StartedPostgreSqlContainer | null = null;
    let pool: pg.Pool;

    before(async () => {
      let connectionString = process.env.TEST_DATABASE_URL;

      if (!connectionString) {
        container = await new PostgreSqlContainer("postgres:16-alpine").start();
        connectionString = container.getConnectionUri();
        process.env.DATABASE_URL = connectionString;
      }

      pool = new Pool({ connectionString });
      await runMigrations(pool);
    });

    beforeEach(async () => {
      await pool.query("TRUNCATE TABLE accounts, content_items CASCADE;");
    });

    after(async () => {
      await closePool();
      if (pool) await pool.end();
      if (container) await container.stop();
    });

    it("throws 404 AppError if account is not found", async () => {
      await assert.rejects(
        async () => {
          await loadEffectiveForAccount("nonexistent-acc", pool);
        },
        (err: unknown) => {
          assert.ok(isAppError(err));
          assert.equal(err.statusCode, 404);
          assert.equal(err.code, "not_found");
          return true;
        }
      );
    });

    it("loads merged effective archetypes and baits with role winning", async () => {
      await upsertAccount(
        {
          id: "acc_sw_1",
          role: "single_woman",
          persona: "Mulher independente",
        },
        pool
      );

      await replaceContentItemsForScope(
        "shared",
        "archetype",
        [
          { text: "Finanças", sort_order: 1, active: true },
          { text: "Amor Próprio", sort_order: 2, active: true },
        ],
        pool
      );
      await replaceContentItemsForScope(
        "single_woman",
        "archetype",
        [
          { text: "Amor Próprio", sort_order: 0, active: true },
          { text: "Carreira Feminina", sort_order: 1, active: true },
        ],
        pool
      );
      await replaceContentItemsForScope(
        "single_man",
        "archetype",
        [{ text: "Carreira Masculina", sort_order: 1, active: true }],
        pool
      );

      await replaceContentItemsForScope(
        "shared",
        "bait",
        [
          { text: "Confira Essa Dica", sort_order: 1, active: true },
          { text: "Dica Exclusiva", sort_order: 2, active: true },
        ],
        pool
      );
      await replaceContentItemsForScope(
        "single_woman",
        "bait",
        [
          { text: "confira essa dica", sort_order: 0, active: true },
          { text: "Mulheres que inspiram", sort_order: 1, active: true },
        ],
        pool
      );
      await replaceContentItemsForScope(
        "couple_men",
        "bait",
        [{ text: "Homens apaixonados", sort_order: 1, active: true }],
        pool
      );

      const effective = await loadEffectiveForAccount("acc_sw_1", pool);
      assert.equal(effective.role, "single_woman");

      assert.equal(effective.archetypes.length, 3);
      const amorProprio = effective.archetypes.find(
        (a) => normalizeContentText(a.text) === "amor próprio"
      );
      assert.ok(amorProprio);
      assert.equal(amorProprio.scope, "single_woman");
      assert.equal(amorProprio.sort_order, 0);
      assert.ok(effective.archetypes.some((a) => a.text === "Finanças"));
      assert.ok(effective.archetypes.some((a) => a.text === "Carreira Feminina"));
      assert.ok(!effective.archetypes.some((a) => a.text === "Carreira Masculina"));

      assert.equal(effective.baits.length, 3);
      const confiraBait = effective.baits.find(
        (b) => normalizeContentText(b.text) === "confira essa dica"
      );
      assert.ok(confiraBait);
      assert.equal(confiraBait.scope, "single_woman");
      assert.ok(effective.baits.some((b) => b.text === "Dica Exclusiva"));
      assert.ok(effective.baits.some((b) => b.text === "Mulheres que inspiram"));
      assert.ok(!effective.baits.some((b) => b.text === "Homens apaixonados"));
    });

    it("filters inactive items by default and includes them with activeOnly: false", async () => {
      await upsertAccount(
        { id: "acc_cm_1", role: "couple_men", persona: "Casal unido" },
        pool
      );

      await replaceContentItemsForScope(
        "shared",
        "archetype",
        [
          { text: "Ativo Shared", sort_order: 1, active: true },
          { text: "Inativo Shared", sort_order: 2, active: false },
        ],
        pool
      );
      await replaceContentItemsForScope(
        "couple_men",
        "archetype",
        [
          { text: "Ativo Role", sort_order: 1, active: true },
          { text: "Inativo Role", sort_order: 2, active: false },
        ],
        pool
      );
      await replaceContentItemsForScope(
        "shared",
        "bait",
        [
          { text: "Bait Ativo Shared", sort_order: 1, active: true },
          { text: "Bait Inativo Shared", sort_order: 2, active: false },
        ],
        pool
      );
      await replaceContentItemsForScope(
        "couple_men",
        "bait",
        [
          { text: "Bait Ativo Role", sort_order: 1, active: true },
          { text: "Bait Inativo Role", sort_order: 2, active: false },
        ],
        pool
      );

      const activeOnlyEffective = await loadEffectiveForAccount("acc_cm_1", pool);
      assert.equal(activeOnlyEffective.archetypes.length, 2);
      assert.ok(activeOnlyEffective.archetypes.every((a) => a.active));
      assert.equal(activeOnlyEffective.baits.length, 2);
      assert.ok(activeOnlyEffective.baits.every((b) => b.active));

      const allEffective = await loadEffectiveForAccount("acc_cm_1", pool, {
        activeOnly: false,
      });
      assert.equal(allEffective.archetypes.length, 4);
      assert.equal(allEffective.baits.length, 4);
    });
  });
});
