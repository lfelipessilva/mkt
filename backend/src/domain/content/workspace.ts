import type { Pool } from "pg";
import { getPool } from "../../shared/db/client.js";
import type { MediaAsset } from "../media/schemas.js";
import { listMediaAssets } from "../media/store.js";
import { mergeContentItems } from "./effective.js";
import type {
  ContentItem,
  ContentKind,
  ContentScope,
  WorkspaceScope,
} from "./items/schemas.js";

export interface ContentStats {
  uses: number;
  last_used_at: string | null;
  published_count: number;
  avg_views: number | null;
}

export interface MediaStats {
  uses: number;
  last_used_at: string | null;
}

export interface WorkspaceContentItem extends ContentItem {
  origin: ContentScope;
  stats: ContentStats;
}

export interface WorkspaceMedia extends MediaAsset {
  origin: ContentScope;
  stats: MediaStats;
}

export interface ContentWorkspaceResponse {
  scope: WorkspaceScope;
  accounts: Array<{
    id: string;
    display_name: string | null;
    enabled: boolean;
    persona: string;
  }>;
  archetypes: WorkspaceContentItem[];
  baits: WorkspaceContentItem[];
  media: {
    cover: WorkspaceMedia[];
    random: WorkspaceMedia[];
    listo: WorkspaceMedia[];
  };
}

const ITEM_COLUMNS =
  "id, scope, kind, text, sort_order, active, created_at, updated_at";

const ZERO_CONTENT_STATS: ContentStats = {
  uses: 0,
  last_used_at: null,
  published_count: 0,
  avg_views: null,
};

const ZERO_MEDIA_STATS: MediaStats = {
  uses: 0,
  last_used_at: null,
};

function toIso(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return value.toISOString();
  const parsed = new Date(String(value));
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}

function runBase(scope: WorkspaceScope): { clause: string; params: unknown[] } {
  if (scope === "shared") {
    return { clause: "cr.status <> 'failed'", params: [] };
  }
  return {
    clause: "cr.account_role = $1 AND cr.status <> 'failed'",
    params: [scope],
  };
}

interface ItemStatsRow {
  text: string;
  uses: number | string;
  last_used_at: Date | string | null;
  published_count: number | string;
  avg_views: number | string | null;
}

async function loadItemStats(
  pool: Pool,
  scope: WorkspaceScope,
  kind: ContentKind
): Promise<Map<string, ContentStats>> {
  const { clause, params } = runBase(scope);
  const textColumn = kind === "archetype" ? "cr.archetype_title" : "cr.bait_body";
  const extraCondition = kind === "bait" ? "AND cr.bait_body IS NOT NULL" : "";

  const result = await pool.query<ItemStatsRow>(
    `SELECT
       ${textColumn} AS text,
       COUNT(DISTINCT cr.id)::int AS uses,
       MAX(COALESCE(cr.generated_at, cr.created_at)) AS last_used_at,
       COUNT(tp.id) FILTER (WHERE tp.publish_status = 'published')::int AS published_count,
       AVG(tp.views) FILTER (
         WHERE tp.publish_status = 'published'
           AND (
             tp.views > 0 OR tp.likes > 0 OR tp.comments > 0
             OR tp.shares > 0 OR tp.saves > 0
           )
       ) AS avg_views
     FROM carousel_runs cr
     LEFT JOIN tiktok_posts tp ON tp.run_id = cr.id
     WHERE ${clause}
       ${extraCondition}
     GROUP BY ${textColumn}`,
    params
  );

  const statsByText = new Map<string, ContentStats>();
  for (const row of result.rows) {
    statsByText.set(row.text, {
      uses: Number(row.uses ?? 0),
      last_used_at: toIso(row.last_used_at),
      published_count: Number(row.published_count ?? 0),
      avg_views:
        row.avg_views === null || row.avg_views === undefined
          ? null
          : Number(row.avg_views),
    });
  }
  return statsByText;
}

interface MediaStatsRow {
  media_id: string;
  uses: number | string;
  last_used_at: Date | string | null;
}

async function loadMediaStats(
  pool: Pool,
  scope: WorkspaceScope
): Promise<Map<string, MediaStats>> {
  const { clause, params } = runBase(scope);
  const result = await pool.query<MediaStatsRow>(
    `SELECT
       cs.media_id AS media_id,
       COUNT(DISTINCT cs.run_id)::int AS uses,
       MAX(COALESCE(cr.generated_at, cr.created_at)) AS last_used_at
     FROM carousel_slides cs
     JOIN carousel_runs cr ON cr.id = cs.run_id
     WHERE cs.media_id IS NOT NULL
       AND ${clause}
     GROUP BY cs.media_id`,
    params
  );

  const statsByMediaId = new Map<string, MediaStats>();
  for (const row of result.rows) {
    statsByMediaId.set(row.media_id, {
      uses: Number(row.uses ?? 0),
      last_used_at: toIso(row.last_used_at),
    });
  }
  return statsByMediaId;
}

async function loadWorkspaceItems(
  pool: Pool,
  scope: WorkspaceScope,
  kind: ContentKind
): Promise<WorkspaceContentItem[]> {
  const statsByText = await loadItemStats(pool, scope, kind);

  let items: ContentItem[];
  if (scope === "shared") {
    const result = await pool.query<ContentItem>(
      `SELECT ${ITEM_COLUMNS}
       FROM content_items
       WHERE scope = 'shared' AND kind = $1
       ORDER BY sort_order ASC, created_at ASC, id ASC`,
      [kind]
    );
    items = result.rows;
  } else {
    const result = await pool.query<ContentItem>(
      `SELECT ${ITEM_COLUMNS}
       FROM content_items
       WHERE scope IN ('shared', $1) AND kind = $2
       ORDER BY sort_order ASC, created_at ASC, id ASC`,
      [scope, kind]
    );
    const sharedRows = result.rows.filter((row) => row.scope === "shared");
    const roleRows = result.rows.filter((row) => row.scope === scope);
    items = mergeContentItems(sharedRows, roleRows);
  }

  return items.map((item) => ({
    ...item,
    origin: item.scope,
    stats: statsByText.get(item.text) ?? { ...ZERO_CONTENT_STATS },
  }));
}

function withMediaStats(
  assets: MediaAsset[],
  statsByMediaId: Map<string, MediaStats>
): WorkspaceMedia[] {
  return assets.map((asset) => ({
    ...asset,
    origin: asset.scope,
    stats: statsByMediaId.get(asset.id) ?? { ...ZERO_MEDIA_STATS },
  }));
}

export async function getContentWorkspace(
  scope: WorkspaceScope,
  poolInstance?: Pool
): Promise<ContentWorkspaceResponse> {
  const pool = poolInstance || getPool();

  const accounts =
    scope === "shared"
      ? []
      : (
          await pool.query<{
            id: string;
            display_name: string | null;
            enabled: boolean;
            persona: string;
          }>(
            `SELECT id, display_name, enabled, persona
             FROM accounts
             WHERE role = $1
             ORDER BY created_at ASC, id ASC`,
            [scope]
          )
        ).rows;

  const archetypes = await loadWorkspaceItems(pool, scope, "archetype");
  const baits = await loadWorkspaceItems(pool, scope, "bait");

  const mediaStats = await loadMediaStats(pool, scope);

  const coverAssets =
    scope === "shared"
      ? []
      : await listMediaAssets({ scope, category: "cover" }, pool);

  let randomAssets: MediaAsset[];
  if (scope === "shared") {
    randomAssets = await listMediaAssets(
      { scope: "shared", category: "random" },
      pool
    );
  } else {
    const roleAssets = await listMediaAssets(
      { scope, category: "random" },
      pool
    );
    const sharedAssets = await listMediaAssets(
      { scope: "shared", category: "random" },
      pool
    );
    randomAssets = [...roleAssets, ...sharedAssets];
  }

  const listoAssets = await listMediaAssets(
    { scope: "listo", category: "listo" },
    pool
  );

  return {
    scope,
    accounts,
    archetypes,
    baits,
    media: {
      cover: withMediaStats(coverAssets, mediaStats),
      random: withMediaStats(randomAssets, mediaStats),
      listo: withMediaStats(listoAssets, mediaStats),
    },
  };
}
