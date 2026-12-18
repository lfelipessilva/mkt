import type {
  ContentItemInput,
  ContentItemStats,
  ContentKind,
  ContentScope,
  ContentWorkspaceResponse,
  MediaScope,
  WorkspaceContentItem,
  WorkspaceMediaAsset,
} from "../../types";

export interface DraftContentItem {
  key: string;
  id?: string;
  text: string;
  active: boolean;
  stats?: ContentItemStats;
}

export interface ContentItemDraftSource {
  id?: string;
  text: string;
  active: boolean;
}

export interface CombinationDraw {
  cover: WorkspaceMediaAsset;
  randoms: WorkspaceMediaAsset[];
  listo: WorkspaceMediaAsset;
  archetype: WorkspaceContentItem;
  bait: WorkspaceContentItem;
}

const MIN_ACTIVE_RANDOM = 3;

export type WorkspacePanelKind = "media" | "archetypes" | "baits";

/**
 * Scope-specific React key for a workspace panel so switching scopes remounts
 * the panel and drops local state (selected upload files, unsaved drafts).
 */
export function workspacePanelKey(
  scope: ContentScope | MediaScope,
  panel: WorkspacePanelKind
): string {
  return `${scope}-${panel}`;
}

/** Draft source key that also distinguishes scopes when item lists are equal or empty. */
export function buildItemsSourceKey(
  scope: ContentScope,
  kind: ContentKind,
  items: ReadonlyArray<{ id: string }>
): string {
  return `${scope}:${kind}:${items.map((item) => item.id).join("|")}`;
}

export function formatShortDate(value?: string | null): string {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleDateString("pt-BR");
}

export function formatAvgViews(value: number | null): string {
  if (value === null) return "—";
  return Math.round(value).toLocaleString("pt-BR");
}

export function toDraftContentItems(
  items: WorkspaceContentItem[]
): DraftContentItem[] {
  return items.map((item) => ({
    key: item.id,
    id: item.id,
    text: item.text,
    active: item.active,
    stats: item.stats,
  }));
}

export function buildContentItemInputs(
  items: ContentItemDraftSource[]
): ContentItemInput[] {
  return items.map((item, index) => {
    const input: ContentItemInput = {
      text: item.text.trim(),
      sort_order: index,
      active: item.active,
    };
    if (item.id && !item.id.startsWith("temp-")) {
      input.id = item.id;
    }
    return input;
  });
}

export function getActivePoolIssues(
  workspace: ContentWorkspaceResponse
): string[] {
  const issues: string[] = [];

  const activeCover = workspace.media.cover.filter((asset) => asset.active);
  if (activeCover.length === 0) {
    issues.push("nenhuma capa (cover) ativa");
  }

  const activeRandom = workspace.media.random.filter((asset) => asset.active);
  if (activeRandom.length < MIN_ACTIVE_RANDOM) {
    issues.push(
      `poucas imagens random ativas (${activeRandom.length}/${MIN_ACTIVE_RANDOM})`
    );
  }

  const activeListo = workspace.media.listo.filter((asset) => asset.active);
  if (activeListo.length === 0) {
    issues.push("nenhuma imagem Listo ativa");
  }

  if (!workspace.archetypes.some((item) => item.active)) {
    issues.push("nenhum arquétipo ativo");
  }

  if (!workspace.baits.some((item) => item.active)) {
    issues.push("nenhum bait ativo");
  }

  return issues;
}

function pickRandom<T>(items: T[], rng: () => number): T {
  const index = Math.min(items.length - 1, Math.floor(rng() * items.length));
  return items[Math.max(0, index)];
}

function shuffle<T>(items: T[], rng: () => number): T[] {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.min(i, Math.floor(rng() * (i + 1)));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

export function drawCombination(
  workspace: ContentWorkspaceResponse,
  rng: () => number = Math.random
): CombinationDraw | null {
  if (getActivePoolIssues(workspace).length > 0) {
    return null;
  }

  const activeCover = workspace.media.cover.filter((asset) => asset.active);
  const activeRandom = workspace.media.random.filter((asset) => asset.active);
  const activeListo = workspace.media.listo.filter((asset) => asset.active);
  const activeArchetypes = workspace.archetypes.filter((item) => item.active);
  const activeBaits = workspace.baits.filter((item) => item.active);

  const maxRandoms = Math.min(4, activeRandom.length);
  const randomCount =
    MIN_ACTIVE_RANDOM +
    Math.floor(rng() * (maxRandoms - MIN_ACTIVE_RANDOM + 1));

  return {
    cover: pickRandom(activeCover, rng),
    randoms: shuffle(activeRandom, rng).slice(0, randomCount),
    listo: pickRandom(activeListo, rng),
    archetype: pickRandom(activeArchetypes, rng),
    bait: pickRandom(activeBaits, rng),
  };
}
