import type { Pool } from "pg";
import { getPool } from "../../shared/db/client.js";
import { AppError } from "../../shared/errors.js";
import type { AccountRole } from "../accounts/schemas.js";
import { getAccount } from "../accounts/store.js";
import type { ContentItem, ContentScope } from "./items/schemas.js";

export interface EffectiveContent {
  archetypes: ContentItem[];
  baits: ContentItem[];
  role: AccountRole;
}

export interface LoadEffectiveOptions {
  activeOnly?: boolean;
}

const ITEM_COLUMNS =
  "id, scope, kind, text, sort_order, active, created_at, updated_at";

export function normalizeContentText(text: string): string {
  return text.trim().toLowerCase();
}

export function scopesForRole(role: AccountRole): [ContentScope, ContentScope] {
  return ["shared", role];
}

/**
 * Merges shared content items with role content items. Deduplicates by
 * normalized text, with the role item winning on conflicts.
 */
export function mergeContentItems(
  shared: ContentItem[],
  role: ContentItem[]
): ContentItem[] {
  const seenRoleKeys = new Set<string>();
  const dedupedRoleRows: ContentItem[] = [];

  for (const row of role) {
    const key = normalizeContentText(row.text);
    if (!seenRoleKeys.has(key)) {
      seenRoleKeys.add(key);
      dedupedRoleRows.push(row);
    }
  }

  const seenSharedKeys = new Set<string>();
  const filteredShared = shared.filter((row) => {
    const key = normalizeContentText(row.text);
    if (seenRoleKeys.has(key) || seenSharedKeys.has(key)) return false;
    seenSharedKeys.add(key);
    return true;
  });

  return [...filteredShared, ...dedupedRoleRows];
}

async function loadItemsForKind(
  pool: Pool,
  role: AccountRole,
  kind: "archetype" | "bait",
  activeOnly: boolean
): Promise<ContentItem[]> {
  const activeClause = activeOnly ? "AND active = true" : "";
  const result = await pool.query<ContentItem>(
    `SELECT ${ITEM_COLUMNS}
     FROM content_items
     WHERE scope IN ('shared', $1)
       AND kind = $2
       ${activeClause}
     ORDER BY sort_order ASC, created_at ASC, id ASC`,
    [role, kind]
  );
  const sharedRows = result.rows.filter((row) => row.scope === "shared");
  const roleRows = result.rows.filter((row) => row.scope === role);
  return mergeContentItems(sharedRows, roleRows);
}

/**
 * Loads effective content (archetypes and baits) for an account from the
 * database, merging shared and account-role scopes with role winning.
 */
export async function loadEffectiveForAccount(
  accountId: string,
  poolOrOptions?: Pool | LoadEffectiveOptions,
  maybeOptions?: LoadEffectiveOptions
): Promise<EffectiveContent> {
  let pool: Pool;
  let options: LoadEffectiveOptions;

  if (poolOrOptions && "query" in poolOrOptions) {
    pool = poolOrOptions as Pool;
    options = maybeOptions ?? {};
  } else {
    pool = getPool();
    options = (poolOrOptions as LoadEffectiveOptions) ?? maybeOptions ?? {};
  }

  const activeOnly = options.activeOnly !== false;

  const account = await getAccount(accountId, pool);
  if (!account) {
    throw new AppError(`Account '${accountId}' not found`, 404, "not_found");
  }

  const role = account.role;
  const archetypes = await loadItemsForKind(pool, role, "archetype", activeOnly);
  const baits = await loadItemsForKind(pool, role, "bait", activeOnly);

  return {
    archetypes,
    baits,
    role,
  };
}
