import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { Pool } from "pg";
import { getPool } from "../shared/db/client.js";
import { AppError } from "../shared/errors.js";
import {
  AccountRoleSchema,
  type AccountRole,
} from "../domain/accounts/schemas.js";
import { getAccount } from "../domain/accounts/store.js";
import { loadEffectiveForAccount } from "../domain/content/effective.js";
import {
  getUsageDays,
  recordMediaUsage,
  recentlyUsedFilenames,
  listActiveMediaImages,
} from "../domain/media/store.js";
import type { Archetype } from "../domain/archetypes/schemas.js";
import type { Bait } from "../domain/baits/schemas.js";

export { getUsageDays, recordMediaUsage, recentlyUsedFilenames };

const IMAGE_RE = /\.(jpe?g|png|webp)$/i;

/**
 * Famílias do bait de intriga gerado pelo modelo a partir do tema_visual.
 * As primárias funcionam sobre qualquer foto; as secundárias só entram quando
 * a cena sustenta (armário, varanda, cozinha etc.).
 */
export const PRIMARY_INTRIGA_FAMILIES = [
  "tempo",
  "contradicao",
  "quem_mora",
  "inversao",
  "perda",
] as const;

export const SECONDARY_INTRIGA_FAMILIES = [
  "valor",
  "quantidade",
  "proibicao",
] as const;

export const INTRIGA_FAMILIES = [
  ...PRIMARY_INTRIGA_FAMILIES,
  ...SECONDARY_INTRIGA_FAMILIES,
] as const;

export type IntrigaFamily = (typeof INTRIGA_FAMILIES)[number];

const INTRIGA_PREFIX = "intriga:";
const MODULE_DIR = dirname(fileURLToPath(import.meta.url));

export type IntrigaSeeds = Partial<Record<IntrigaFamily, string[]>>;

/**
 * Biblioteca curada de sementes de intriga. Lida do mesmo `config/` usado pelo
 * seed de `baits.json` (`CONFIG_DIR` ou `config/` na raiz do repo).
 *
 * Arquivo ausente, inválido ou vazio devolve `null`: o seletor cai para a
 * geração livre e nada quebra.
 */
export function loadIntrigaSeeds(configDir?: string): IntrigaSeeds | null {
  const dir = configDir || process.env.CONFIG_DIR || resolve(MODULE_DIR, "../../../config");
  const file = join(dir, "intriga.json");
  if (!existsSync(file)) return null;

  try {
    const raw = JSON.parse(readFileSync(file, "utf8")) as unknown;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;

    const seeds: IntrigaSeeds = {};
    for (const family of INTRIGA_FAMILIES) {
      const list = (raw as Record<string, unknown>)[family];
      if (!Array.isArray(list)) continue;

      const valid = [
        ...new Set(
          list
            .filter((item): item is string => typeof item === "string")
            .map((item) => item.trim())
            .filter(Boolean)
        ),
      ];
      if (valid.length > 0) seeds[family] = valid;
    }

    return Object.keys(seeds).length > 0 ? seeds : null;
  } catch {
    return null;
  }
}

export function intrigaSeedKey(family: IntrigaFamily, seed: string): string {
  const hash = createHash("sha1")
    .update(`${family}:${seed}`)
    .digest("hex")
    .slice(0, 10);
  return `${family}:${hash}`;
}

export function recentlyUsedIntrigaSeeds(usage?: UsageData | null): Set<string> {
  const used = new Set<string>();
  for (const entry of usage?.baits || []) {
    if (!entry.bait.startsWith(INTRIGA_PREFIX)) continue;
    const parts = entry.bait.slice(INTRIGA_PREFIX.length).split(":");
    if (parts.length >= 2 && parts[0] && parts[1]) {
      used.add(`${parts[0]}:${parts[1]}`);
    }
  }
  return used;
}

export function pickIntrigaSeed(
  family: IntrigaFamily,
  usedSeeds: Set<string>,
  seeds: IntrigaSeeds
): string | null {
  const list = seeds[family] || [];
  if (list.length === 0) return null;
  const free = list.filter(
    (seed) => !usedSeeds.has(intrigaSeedKey(family, seed))
  );
  return pickRandom(free.length ? free : list) ?? null;
}

export interface MediaImage {
  filename: string;
  path: string;
}

export interface UsageEntry {
  filename: string;
  at: string;
}

export interface BaitUsageEntry {
  bait: string;
  at: string;
}

export interface UsageData {
  entries?: UsageEntry[];
  baits?: BaitUsageEntry[];
}

export interface SlideSelection {
  numero: number;
  filename: string;
  path: string;
  isListo: boolean;
  isCapa: boolean;
}

export interface CarouselSelection {
  role: AccountRole;
  accountId?: string;
  persona?: string;
  arquetipoTitulo: string;
  baitTrigger: string | null;
  /** Bait de intriga gerado pelo modelo, quando não há mistério neste post. */
  baitFamily: IntrigaFamily | null;
  /** Semente curada da família, quando `config/intriga.json` está disponível. */
  baitSeed: string | null;
  /** Família usada no post anterior da conta, para o prompt não repetir. */
  lastBaitFamily: IntrigaFamily | null;
  slides: SlideSelection[];
  usageUpdate: {
    entries: UsageEntry[];
    baits: BaitUsageEntry[];
  };
}

export interface SelectCarouselInput {
  role: AccountRole;
  archetypes: Array<string | Pick<Archetype, "title">>;
  baits?: Array<string | Pick<Bait, "body">>;
  pool?: Pool;
  mediaRoot?: string;
  persona?: string;
  accountId?: string;
  usage?: UsageData | null;
  usedFilenames?: Set<string>;
  usageDays?: number;
  randomCount?: number;
  aleatoriasCount?: number;
  now?: number;
  intrigaSeeds?: IntrigaSeeds | null;
  pools?: {
    cover?: MediaImage[];
    random?: MediaImage[];
    listo?: MediaImage[];
  };
}

export function unionImages(...pools: MediaImage[][]): MediaImage[] {
  const seen = new Set<string>();
  const out: MediaImage[] = [];
  for (const pool of pools) {
    for (const img of pool) {
      if (seen.has(img.filename)) continue;
      seen.add(img.filename);
      out.push(img);
    }
  }
  return out;
}

export function loadUsage(usagePath: string): UsageData {
  if (!existsSync(usagePath)) return { entries: [], baits: [] };
  try {
    const raw = JSON.parse(readFileSync(usagePath, "utf8"));
    return {
      entries: raw.entries || [],
      baits: raw.baits || [],
    };
  } catch {
    return { entries: [], baits: [] };
  }
}

export function saveUsage(usagePath: string, usage: UsageData): void {
  mkdirSync(join(usagePath, ".."), { recursive: true });
  writeFileSync(usagePath, JSON.stringify(usage, null, 2));
}

export function pruneUsage(usage?: UsageData | null, days = 7, now = Date.now()): {
  entries: UsageEntry[];
  baits: BaitUsageEntry[];
} {
  const cutoff = now - days * 24 * 60 * 60 * 1000;
  return {
    entries: (usage?.entries || []).filter((e) => new Date(e.at).getTime() >= cutoff),
    baits: (usage?.baits || []).filter((e) => new Date(e.at).getTime() >= cutoff),
  };
}

export function recentlyUsedBaits(usage?: UsageData | null): Set<string> {
  return new Set((usage?.baits || []).map((e) => e.bait));
}

/**
 * Reconstrói o histórico de baits da conta a partir dos carrosséis já gerados.
 *
 * O `data/usage.json` foi aposentado na v2; a fonte de verdade passou a ser
 * `carousel_runs`. Sem isso, `selectCarouselForAccount` chamava o seletor com
 * `usage` vazio e tanto a família de intriga quanto o gatilho de mistério
 * podiam repetir em posts seguidos.
 */
export async function loadBaitUsageForAccount(
  accountId: string,
  days: number,
  poolInstance?: Pool
): Promise<UsageData> {
  const p = poolInstance || getPool();
  const effectiveDays = Math.max(1, Math.floor(days));

  const result = await p.query<{
    bait_body: string | null;
    bait_family: string | null;
    bait_seed: string | null;
    at: Date | string;
  }>(
    `SELECT bait_body, bait_family, bait_seed, COALESCE(generated_at, created_at) AS at
     FROM carousel_runs
     WHERE account_id = $1
       AND status <> 'failed'
       AND COALESCE(generated_at, created_at) >= NOW() - ($2 * INTERVAL '1 day')
     ORDER BY COALESCE(generated_at, created_at) ASC, created_at ASC
     LIMIT 200`,
    [accountId, effectiveDays]
  );

  const baits: BaitUsageEntry[] = [];
  for (const row of result.rows) {
    const at = new Date(row.at).toISOString();
    if (row.bait_family) {
      baits.push({ bait: `${INTRIGA_PREFIX}${row.bait_family}`, at });
      if (row.bait_seed) {
        baits.push({
          bait: `${INTRIGA_PREFIX}${intrigaSeedKey(
            row.bait_family as IntrigaFamily,
            row.bait_seed
          )}`,
          at,
        });
      }
    }
    if (row.bait_body) {
      baits.push({ bait: row.bait_body, at });
    }
  }
  return { entries: [], baits };
}

export function lastIntrigaBaitFamily(
  usage?: UsageData | null
): IntrigaFamily | null {
  const entries = usage?.baits || [];
  for (let i = entries.length - 1; i >= 0; i--) {
    const bait = entries[i].bait;
    if (!bait.startsWith(INTRIGA_PREFIX)) continue;
    const family = bait.slice(INTRIGA_PREFIX.length).split(":")[0] as IntrigaFamily;
    if ((INTRIGA_FAMILIES as readonly string[]).includes(family)) return family;
  }
  return null;
}

/**
 * Sorteia a família de intriga do post evitando repetir a família do post
 * anterior da mesma conta. As famílias primárias têm peso maior porque
 * funcionam sobre qualquer imagem.
 */
export function pickIntrigaFamily(
  lastFamily?: IntrigaFamily | string | null
): IntrigaFamily {
  const allowed = INTRIGA_FAMILIES.filter((family) => family !== lastFamily);
  const pool = [
    ...allowed,
    ...allowed.filter((family) =>
      (PRIMARY_INTRIGA_FAMILIES as readonly string[]).includes(family)
    ),
  ];
  return pickRandom(pool.length ? pool : [...INTRIGA_FAMILIES]);
}

export function intrigaUsageEntry(
  family: IntrigaFamily,
  at: string
): BaitUsageEntry {
  return { bait: `${INTRIGA_PREFIX}${family}`, at };
}

export function filenameStem(filename: string): string {
  return basename(filename).replace(IMAGE_RE, "");
}

export function categoryPrefix(filename: string): string {
  const stem = filenameStem(filename);
  const i = stem.indexOf("_");
  return (i > 0 ? stem.slice(0, i) : stem).toLowerCase();
}

function pickRandom<T>(arr: T[]): T {
  return arr[Math.floor(Math.random() * arr.length)];
}

function shuffle<T>(arr: T[]): T[] {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

export function available(pool: MediaImage[], used: Set<string>, need = 1): MediaImage[] {
  const free = pool.filter((img) => !used.has(img.filename));
  return free.length >= need ? free : pool;
}

function pickBait(baits: string[], usedBaits: Set<string>): string {
  const free = baits.filter((b) => !usedBaits.has(b));
  return pickRandom(free.length ? free : baits);
}

export async function selectCarousel({
  pool,
  role,
  archetypes,
  baits = [],
  persona,
  accountId,
  usage,
  usedFilenames,
  usageDays,
  randomCount,
  aleatoriasCount,
  now = Date.now(),
  intrigaSeeds,
  pools,
}: SelectCarouselInput): Promise<CarouselSelection> {
  if (!AccountRoleSchema.safeParse(role).success) {
    throw new Error(`role inválido: ${role}`);
  }

  if (!Array.isArray(archetypes) || archetypes.length === 0) {
    throw new Error(`arquétipos ausentes pra conta: ${accountId ?? role}`);
  }

  const archetypeTitles: string[] = archetypes.map((a) =>
    typeof a === "string" ? a : a.title
  );

  const baitBodies: string[] = (baits || []).map((b) =>
    typeof b === "string" ? b : b.body
  );

  const effectiveUsageDays = getUsageDays(usageDays);
  const pruned = pruneUsage(usage, effectiveUsageDays, now);
  const legacyUsed = new Set((pruned.entries || []).map((e) => e.filename));
  const used = usedFilenames
    ? new Set([...usedFilenames, ...legacyUsed])
    : legacyUsed;
  const usedBaits = recentlyUsedBaits(pruned);

  const p = pool || getPool();

  const coverPool =
    pools?.cover ?? (await listActiveMediaImages([role], "cover", p));
  const randomPool =
    pools?.random ??
    unionImages(
      await listActiveMediaImages([role], "random", p),
      await listActiveMediaImages(["shared"], "random", p)
    );
  const listoPool =
    pools?.listo ??
    (await listActiveMediaImages(["listo", "shared"], "listo", p));

  if (!coverPool.length || !listoPool.length || randomPool.length < 3) {
    throw new Error(
      `mídia insuficiente (${role}): cover=${coverPool.length} random=${randomPool.length} listo=${listoPool.length}`
    );
  }

  const targetCount = randomCount ?? aleatoriasCount ?? (Math.random() < 0.5 ? 3 : 4);
  const count = Math.min(targetCount, randomPool.length);

  const cover = pickRandom(available(coverPool, used));
  const listo = pickRandom(
    available(
      listoPool.filter((i) => i.filename !== cover.filename),
      used
    )
  );

  const pickedRandom: MediaImage[] = [];
  const usedCategories = new Set<string>();
  const availableRandomPool = available(
    randomPool.filter((i) => i.filename !== cover.filename && i.filename !== listo.filename),
    used,
    count
  );
  const shuffledRandom = shuffle(availableRandomPool);

  for (const img of shuffledRandom) {
    if (pickedRandom.length >= count) break;
    const cat = categoryPrefix(img.filename);
    if (usedCategories.has(cat)) continue;
    usedCategories.add(cat);
    pickedRandom.push(img);
  }

  if (pickedRandom.length < count) {
    for (const img of shuffledRandom) {
      if (pickedRandom.length >= count) break;
      if (pickedRandom.includes(img)) continue;
      pickedRandom.push(img);
    }
  }

  if (pickedRandom.length < count) {
    throw new Error(`não deu pra sortear ${count} imagens random`);
  }

  const mid = shuffle([...pickedRandom]);
  const listoAt = mid.length - (mid.length > 1 && Math.random() < 0.5 ? 1 : 0);
  mid.splice(listoAt, 0, listo);

  const slides: SlideSelection[] = [cover, ...mid].map((img, i) => ({
    numero: i + 1,
    filename: img.filename,
    path: img.path,
    isListo: img === listo || /listo/i.test(img.filename),
    isCapa: i === 0,
  }));

  const arquetipoTitulo = pickRandom(archetypeTitles);

  // Metade dos posts usa um gatilho de mistério já cadastrado (fluxo atual).
  // A outra metade gera um bait de intriga ancorado na imagem do slide.
  const baitTrigger =
    baitBodies.length > 0 && Math.random() < 0.5
      ? pickBait(baitBodies, usedBaits)
      : null;
  const lastBaitFamily = lastIntrigaBaitFamily(pruned);
  const baitFamily = baitTrigger ? null : pickIntrigaFamily(lastBaitFamily);
  const seeds = baitFamily
    ? intrigaSeeds !== undefined
      ? intrigaSeeds
      : loadIntrigaSeeds()
    : null;
  const baitSeed =
    baitFamily && seeds
      ? pickIntrigaSeed(baitFamily, recentlyUsedIntrigaSeeds(pruned), seeds)
      : null;
  const at = new Date(now).toISOString();

  const baitEntries = [...pruned.baits];
  if (baitTrigger) {
    baitEntries.push({ bait: baitTrigger, at });
  } else if (baitFamily) {
    baitEntries.push(intrigaUsageEntry(baitFamily, at));
    if (baitSeed) {
      baitEntries.push({
        bait: `${INTRIGA_PREFIX}${intrigaSeedKey(baitFamily, baitSeed)}`,
        at,
      });
    }
  }

  return {
    role,
    accountId,
    persona,
    arquetipoTitulo,
    baitTrigger,
    baitFamily,
    baitSeed,
    lastBaitFamily,
    slides,
    usageUpdate: {
      entries: [
        ...pruned.entries,
        ...slides.map((s) => ({ filename: s.filename, at })),
      ],
      baits: baitEntries,
    },
  };
}

export function recordUsage(usagePath: string, usageUpdate: UsageData): void {
  saveUsage(usagePath, usageUpdate);
}

export async function selectCarouselForAccount(
  accountId: string,
  options: {
    pool?: Pool;
    mediaRoot?: string;
    usage?: UsageData;
    usedFilenames?: Set<string>;
    usageDays?: number;
    randomCount?: number;
    aleatoriasCount?: number;
    now?: number;
  } = {}
): Promise<CarouselSelection> {
  const p = options.pool || getPool();
  const account = await getAccount(accountId, p);
  if (!account) {
    throw new AppError(`Account not found: ${accountId}`, 404, "not_found");
  }

  const effective = await loadEffectiveForAccount(accountId, p, {
    activeOnly: true,
  });

  const usageDays = getUsageDays(options.usageDays);

  let usedFilenames = options.usedFilenames;
  if (!usedFilenames && !options.usage) {
    try {
      usedFilenames = await recentlyUsedFilenames(account.role, usageDays, p);
    } catch {
      usedFilenames = new Set<string>();
    }
  }

  let usage: UsageData | null | undefined = options.usage;
  if (!usage) {
    try {
      usage = await loadBaitUsageForAccount(account.id, usageDays, p);
    } catch {
      usage = null;
    }
  }

  return selectCarousel({
    pool: p,
    role: account.role,
    archetypes: effective.archetypes,
    baits: effective.baits,
    persona: account.persona,
    accountId: account.id,
    mediaRoot: options.mediaRoot,
    usage,
    usedFilenames,
    usageDays,
    randomCount: options.randomCount ?? options.aleatoriasCount,
    aleatoriasCount: options.aleatoriasCount ?? options.randomCount,
    now: options.now,
  });
}
