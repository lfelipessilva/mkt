import crypto from "node:crypto";
import type { Pool } from "pg";
import { getPool } from "../../../shared/db/client.js";
import { AppError } from "../../../shared/errors.js";
import type {
  ContentItem,
  ContentItemInput,
  ContentKind,
  ContentScope,
} from "./schemas.js";

const ITEM_COLUMNS =
  "id, scope, kind, text, sort_order, active, created_at, updated_at";

export async function listContentItems(
  filters: { scope?: ContentScope; kind?: ContentKind } = {},
  poolInstance?: Pool
): Promise<ContentItem[]> {
  const p = poolInstance || getPool();
  const conditions: string[] = [];
  const params: unknown[] = [];

  if (filters.scope) {
    params.push(filters.scope);
    conditions.push(`scope = $${params.length}`);
  }
  if (filters.kind) {
    params.push(filters.kind);
    conditions.push(`kind = $${params.length}`);
  }

  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
  const orderClause =
    filters.scope || filters.kind
      ? "ORDER BY sort_order ASC, created_at ASC, id ASC"
      : "ORDER BY scope ASC, kind ASC, sort_order ASC, created_at ASC, id ASC";

  const result = await p.query<ContentItem>(
    `SELECT ${ITEM_COLUMNS}
     FROM content_items
     ${whereClause}
     ${orderClause}`,
    params
  );
  return result.rows;
}

export async function getContentItem(
  id: string,
  poolInstance?: Pool
): Promise<ContentItem | null> {
  const p = poolInstance || getPool();
  const result = await p.query<ContentItem>(
    `SELECT ${ITEM_COLUMNS}
     FROM content_items
     WHERE id = $1`,
    [id]
  );
  return result.rows[0] ?? null;
}

export async function replaceContentItemsForScope(
  scope: ContentScope,
  kind: ContentKind,
  items: ContentItemInput[],
  poolInstance?: Pool
): Promise<ContentItem[]> {
  const p = poolInstance || getPool();
  const client = await p.connect();

  try {
    await client.query("BEGIN");

    const keptIds: string[] = [];

    for (let index = 0; index < items.length; index++) {
      const item = items[index];
      const sortOrder = item.sort_order !== undefined ? item.sort_order : index;
      const active = item.active !== undefined ? item.active : true;

      let existingId: string | null = null;

      if (item.id) {
        const checkById = await client.query<{ id: string }>(
          `SELECT id FROM content_items
           WHERE id = $1 AND scope = $2 AND kind = $3`,
          [item.id, scope, kind]
        );
        if (checkById.rows[0]) {
          existingId = checkById.rows[0].id;
        }
      }

      if (!existingId) {
        const checkByText = await client.query<{ id: string }>(
          `SELECT id FROM content_items
           WHERE scope = $1 AND kind = $2 AND text = $3
           LIMIT 1`,
          [scope, kind, item.text]
        );
        if (checkByText.rows[0]) {
          existingId = checkByText.rows[0].id;
        }
      }

      let savedId: string;

      if (existingId) {
        const updateRes = await client.query<{ id: string }>(
          `UPDATE content_items
           SET text = $1, sort_order = $2, active = $3, updated_at = NOW()
           WHERE id = $4
           RETURNING id`,
          [item.text, sortOrder, active, existingId]
        );
        savedId = updateRes.rows[0].id;
      } else {
        const insertId = crypto.randomUUID();
        const insertRes = await client.query<{ id: string }>(
          `INSERT INTO content_items (id, scope, kind, text, sort_order, active, created_at, updated_at)
           VALUES ($1, $2, $3, $4, $5, $6, NOW(), NOW())
           RETURNING id`,
          [insertId, scope, kind, item.text, sortOrder, active]
        );
        savedId = insertRes.rows[0].id;
      }

      if (savedId && !keptIds.includes(savedId)) {
        keptIds.push(savedId);
      }
    }

    if (keptIds.length === 0) {
      await client.query(
        "DELETE FROM content_items WHERE scope = $1 AND kind = $2",
        [scope, kind]
      );
    } else {
      await client.query(
        `DELETE FROM content_items
         WHERE scope = $1 AND kind = $2 AND NOT (id = ANY($3::uuid[]))`,
        [scope, kind, keptIds]
      );
    }

    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }

  return listContentItems({ scope, kind }, p);
}

export async function deleteContentItem(
  id: string,
  poolInstance?: Pool
): Promise<void> {
  const p = poolInstance || getPool();
  const res = await p.query("DELETE FROM content_items WHERE id = $1", [id]);
  if (res.rowCount === 0) {
    throw new AppError(`Content item '${id}' not found`, 404, "not_found");
  }
}
