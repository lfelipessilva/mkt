import type { Pool } from "pg";
import { getPool } from "../../shared/db/client.js";
import { AppError } from "../../shared/errors.js";
import type {
  Bait,
  BaitItemInput,
  ContentScope,
} from "./schemas.js";
import type { IntrigaFamily } from "./families.js";

export async function listBaits(
  scope?: ContentScope,
  poolInstance?: Pool
): Promise<Bait[]> {
  const p = poolInstance || getPool();

  if (scope) {
    const result = await p.query<Bait>(
      `SELECT id, scope, body, family, sort_order, active, created_at, updated_at
       FROM baits
       WHERE scope = $1
       ORDER BY sort_order ASC, created_at ASC, id ASC`,
      [scope]
    );
    return result.rows;
  }

  const result = await p.query<Bait>(
    `SELECT id, scope, body, family, sort_order, active, created_at, updated_at
     FROM baits
     ORDER BY scope ASC, sort_order ASC, created_at ASC, id ASC`
  );
  return result.rows;
}

export async function getBait(
  id: string,
  poolInstance?: Pool
): Promise<Bait | null> {
  const p = poolInstance || getPool();
  const result = await p.query<Bait>(
    `SELECT id, scope, body, family, sort_order, active, created_at, updated_at
     FROM baits
     WHERE id = $1`,
    [id]
  );
  return result.rows[0] ?? null;
}

export async function replaceBaitsForScope(
  scope: ContentScope,
  items: BaitItemInput[],
  poolInstance?: Pool
): Promise<Bait[]> {
  const p = poolInstance || getPool();
  const client = await p.connect();

  try {
    await client.query("BEGIN");

    const keptIds: string[] = [];

    for (let index = 0; index < items.length; index++) {
      const item = items[index];
      const family = item.family ?? null;
      const sortOrder = item.sort_order !== undefined ? item.sort_order : index;
      const active = item.active !== undefined ? item.active : true;

      let existingId: string | null = null;

      if (item.id) {
        const checkById = await client.query<{ id: string }>(
          `SELECT id FROM baits WHERE id = $1 AND scope = $2`,
          [item.id, scope]
        );
        if (checkById.rows[0]) {
          existingId = checkById.rows[0].id;
        }
      }

      if (!existingId) {
        const checkByBody = await client.query<{ id: string }>(
          `SELECT id FROM baits WHERE scope = $1 AND body = $2 LIMIT 1`,
          [scope, item.body]
        );
        if (checkByBody.rows[0]) {
          existingId = checkByBody.rows[0].id;
        }
      }

      let savedId: string;

      if (existingId) {
        const updateRes = await client.query<Bait>(
          `UPDATE baits
           SET body = $1, family = $2, sort_order = $3, active = $4, updated_at = NOW()
           WHERE id = $5
           RETURNING id`,
          [item.body, family, sortOrder, active, existingId]
        );
        savedId = updateRes.rows[0].id;
      } else {
        const insertId = item.id || crypto.randomUUID();
        const insertRes = await client.query<Bait>(
          `INSERT INTO baits (id, scope, body, family, sort_order, active, created_at, updated_at)
           VALUES ($1, $2, $3, $4, $5, $6, NOW(), NOW())
           RETURNING id`,
          [insertId, scope, item.body, family, sortOrder, active]
        );
        savedId = insertRes.rows[0].id;
      }

      if (savedId && !keptIds.includes(savedId)) {
        keptIds.push(savedId);
      }
    }

    if (keptIds.length === 0) {
      await client.query("DELETE FROM baits WHERE scope = $1", [scope]);
    } else {
      await client.query(
        "DELETE FROM baits WHERE scope = $1 AND NOT (id = ANY($2::uuid[]))",
        [scope, keptIds]
      );
    }

    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }

  return listBaits(scope, p);
}

export type IntrigaBaitUpsertStatus = "inserted" | "updated" | "existing";

export interface IntrigaBaitUpsertResult {
  id: string;
  status: IntrigaBaitUpsertStatus;
}

/**
 * Upsert pontual das sementes de intriga, sem tocar no resto do escopo.
 *
 * A chave é (scope = 'shared', body). Quando o body já existe:
 * - mesma família → não faz nada;
 * - família diferente (ou null) → atualiza apenas a família.
 *
 * Nunca deleta baits nem altera body/active de linhas existentes.
 */
export async function upsertIntrigaBait(
  body: string,
  family: IntrigaFamily,
  poolInstance?: Pool
): Promise<IntrigaBaitUpsertResult> {
  const p = poolInstance || getPool();

  const existing = await p.query<{ id: string; family: string | null }>(
    `SELECT id, family FROM baits WHERE scope = $1 AND body = $2 LIMIT 1`,
    ["shared", body]
  );

  if (!existing.rows[0]) {
    const next = await p.query<{ next_sort_order: number | string }>(
      `SELECT COALESCE(MAX(sort_order) + 1, 0) AS next_sort_order
       FROM baits WHERE scope = $1`,
      ["shared"]
    );
    const sortOrder = Number(next.rows[0]?.next_sort_order ?? 0);

    const inserted = await p.query<{ id: string }>(
      `INSERT INTO baits (id, scope, body, family, sort_order, active, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, true, NOW(), NOW())
       RETURNING id`,
      [crypto.randomUUID(), "shared", body, family, sortOrder]
    );

    return { id: inserted.rows[0].id, status: "inserted" };
  }

  const row = existing.rows[0];

  if (row.family !== family) {
    await p.query(
      `UPDATE baits SET family = $1, updated_at = NOW() WHERE id = $2`,
      [family, row.id]
    );
    return { id: row.id, status: "updated" };
  }

  return { id: row.id, status: "existing" };
}

export async function deleteBait(
  id: string,
  poolInstance?: Pool
): Promise<void> {
  const p = poolInstance || getPool();
  const res = await p.query("DELETE FROM baits WHERE id = $1", [id]);
  if (res.rowCount === 0) {
    throw new AppError(`Bait '${id}' not found`, 404, "not_found");
  }
}
