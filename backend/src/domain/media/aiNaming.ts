import path from "node:path";
import type { Pool } from "pg";
import { resolveProviderOrder } from "../../ai/order.js";
import { getPool } from "../../shared/db/client.js";
import {
  deleteMediaFromSilo,
  downloadMediaFromSilo,
  isSiloEnabled,
  uploadMediaToSilo,
} from "../../shared/storage/silo.js";
import type { ImageNameModel } from "../../pipeline/imageNaming.js";
import {
  generateImageName,
  toImageSlug,
} from "../../pipeline/imageNaming.js";
import { contentTypeForPath, mediaStoragePath } from "./paths.js";
import { prepareImageForNaming } from "./process.js";
import {
  listPendingAiNameAssets,
  markMediaAssetAiNameFailure,
  markMediaAssetAiNamed,
  uniqueMediaFilename,
  type PendingAiNameAsset,
} from "./store.js";

export const DEFAULT_NAMING_LIMIT = 100;
export const DEFAULT_NAMING_MAX_ATTEMPTS = 3;
export const DEFAULT_NAMING_PAUSE_MS = 1500;

export interface NameMediaAssetOptions {
  pool?: Pool;
  apiKey?: string;
  model?: string;
  modelClient?: ImageNameModel;
  maxAttempts?: number;
}

export interface NameMediaAssetResult {
  status: "named" | "unchanged" | "failed";
  filename: string;
  storage_path: string;
  slug?: string;
  error?: string;
}

export interface NamePendingMediaJobOptions extends NameMediaAssetOptions {
  limit?: number;
  pauseMs?: number;
}

export interface NamePendingMediaJobResult {
  processed: number;
  named: number;
  unchanged: number;
  failed: number;
  skippedReason?: string;
}

function fileStem(filename: string): string {
  const base = path.basename(filename);
  const ext = path.extname(base);
  return ext ? base.slice(0, -ext.length) : base;
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function readPositiveInt(
  value: string | undefined,
  fallback: number,
  minimum = 1
): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < minimum) return fallback;
  return Math.floor(parsed);
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Downloads an asset from Silo, asks Gemini Vision for a descriptive slug and
 * renames the object, updating the DB row in place. Never renames when Gemini
 * falls back, so the original upload stays usable.
 */
export async function nameMediaAsset(
  asset: PendingAiNameAsset,
  options: NameMediaAssetOptions = {}
): Promise<NameMediaAssetResult> {
  const pool = options.pool || getPool();
  const maxAttempts = options.maxAttempts ?? DEFAULT_NAMING_MAX_ATTEMPTS;

  try {
    const original = await downloadMediaFromSilo(asset.storage_path);
    const namingInput = await prepareImageForNaming(original);
    const generated = await generateImageName({
      buffer: namingInput.buffer,
      mimeType: namingInput.contentType,
      scope: asset.scope,
      category: asset.category,
      originalFilename: asset.filename,
      apiKey: options.apiKey,
      model: options.model,
      modelClient: options.modelClient,
    });

    if (!generated.usedAI) {
      const message = generated.error || "IA não retornou um nome";
      await markMediaAssetAiNameFailure(
        asset.id,
        message,
        maxAttempts,
        pool
      );
      return {
        status: "failed",
        filename: asset.filename,
        storage_path: asset.storage_path,
        error: message,
      };
    }

    const slug = toImageSlug(generated.slug);
    if (!slug) {
      const message = "IA retornou um nome vazio";
      await markMediaAssetAiNameFailure(
        asset.id,
        message,
        maxAttempts,
        pool
      );
      return {
        status: "failed",
        filename: asset.filename,
        storage_path: asset.storage_path,
        error: message,
      };
    }

    // Gemini may describe the image with the same name it already has. Mark it
    // as named without touching Silo to avoid needless copies.
    if (slug === toImageSlug(fileStem(asset.filename))) {
      const updated = await markMediaAssetAiNamed(
        asset.id,
        {
          storage_path: asset.storage_path,
          filename: asset.filename,
        },
        pool
      );
      return {
        status: "unchanged",
        filename: updated.filename,
        storage_path: updated.storage_path,
        slug,
      };
    }

    const ext =
      path.extname(asset.filename).toLowerCase() ||
      path.extname(asset.storage_path).toLowerCase() ||
      ".jpg";
    const filename = await uniqueMediaFilename(
      asset.scope,
      asset.category,
      slug,
      ext,
      pool,
      asset.storage_path
    );
    const newStoragePath = mediaStoragePath(
      asset.scope,
      asset.category,
      filename
    );

    await uploadMediaToSilo(
      newStoragePath,
      original,
      contentTypeForPath(filename)
    );

    let updated;
    try {
      updated = await markMediaAssetAiNamed(
        asset.id,
        {
          storage_path: newStoragePath,
          filename,
        },
        pool
      );
    } catch (err) {
      // Do not leave an orphan copy if the DB update failed.
      await deleteMediaFromSilo(newStoragePath).catch((cleanupErr) => {
        console.warn(
          `[media:naming] Could not clean orphan object '${newStoragePath}':`,
          cleanupErr
        );
      });
      throw err;
    }

    if (newStoragePath !== asset.storage_path) {
      await deleteMediaFromSilo(asset.storage_path).catch((err) => {
        console.warn(
          `[media:naming] Could not delete old object '${asset.storage_path}':`,
          err
        );
      });
    }

    return {
      status: "named",
      filename: updated.filename,
      storage_path: updated.storage_path,
      slug,
    };
  } catch (err) {
    const message = errorMessage(err);
    await markMediaAssetAiNameFailure(
      asset.id,
      message,
      maxAttempts,
      pool
    ).catch((dbErr) => {
      console.warn(
        `[media:naming] Could not record failure for '${asset.id}':`,
        dbErr
      );
    });

    return {
      status: "failed",
      filename: asset.filename,
      storage_path: asset.storage_path,
      error: message,
    };
  }
}

function missingVisionConfig(
  geminiApiKey: string,
  env: Record<string, string | undefined>
): string[] {
  const missing: string[] = [];
  const pushMissing = (name: string) => {
    if (!missing.includes(name)) missing.push(name);
  };

  for (const provider of resolveProviderOrder(env)) {
    if (provider === "deepseek") {
      if (!(env.DEEPSEEK_API_KEY ?? "").trim()) {
        pushMissing("DEEPSEEK_API_KEY");
      }
      if (!(env.DEEPSEEK_VISION_MODEL ?? "").trim()) {
        pushMissing("DEEPSEEK_VISION_MODEL");
      }
      continue;
    }

    if (!geminiApiKey.trim()) {
      pushMissing("GEMINI_API_KEY");
    }
  }

  return missing;
}

export function hasConfiguredVisionProvider(
  geminiApiKey: string,
  hasModelClient: boolean,
  env: Record<string, string | undefined> = process.env
): boolean {
  if (hasModelClient) return true;

  for (const provider of resolveProviderOrder(env)) {
    if (provider === "deepseek") {
      const deepseekApiKey = (env.DEEPSEEK_API_KEY ?? "").trim();
      const deepseekVisionModel = (env.DEEPSEEK_VISION_MODEL ?? "").trim();
      if (deepseekApiKey && deepseekVisionModel) return true;
      continue;
    }

    if (geminiApiKey.trim()) return true;
  }

  return false;
}

let namingInFlight = false;

/**
 * Processes a bounded batch of assets that are waiting for AI naming. Designed
 * to run from the cron a couple of times a day (or manually from the UI), with
 * a pause between images to stay friendly to Gemini rate limits.
 */
export async function namePendingMediaJob(
  options: NamePendingMediaJobOptions = {}
): Promise<NamePendingMediaJobResult> {
  const empty = {
    processed: 0,
    named: 0,
    unchanged: 0,
    failed: 0,
  };

  const apiKey = (options.apiKey ?? process.env.GEMINI_API_KEY ?? "").trim();
  if (!hasConfiguredVisionProvider(apiKey, Boolean(options.modelClient))) {
    const missing = missingVisionConfig(apiKey, process.env);
    return {
      ...empty,
      skippedReason: `Nenhum provedor de visão configurado; variáveis ausentes: ${missing.join(", ")}`,
    };
  }

  if (!isSiloEnabled()) {
    return { ...empty, skippedReason: "Silo storage não configurado" };
  }

  if (namingInFlight) {
    return { ...empty, skippedReason: "Nomeação já em execução" };
  }

  namingInFlight = true;
  try {
    const pool = options.pool || getPool();
    const limit =
      options.limit ??
      readPositiveInt(process.env.MEDIA_NAMING_LIMIT, DEFAULT_NAMING_LIMIT);
    const maxAttempts =
      options.maxAttempts ??
      readPositiveInt(
        process.env.MEDIA_NAMING_MAX_ATTEMPTS,
        DEFAULT_NAMING_MAX_ATTEMPTS
      );
    const pauseMs =
      options.pauseMs ??
      readPositiveInt(
        process.env.MEDIA_NAMING_PAUSE_MS,
        DEFAULT_NAMING_PAUSE_MS,
        0
      );

    const assets = await listPendingAiNameAssets(limit, maxAttempts, pool);
    let named = 0;
    let unchanged = 0;
    let failed = 0;

    for (let i = 0; i < assets.length; i++) {
      const result = await nameMediaAsset(assets[i], {
        ...options,
        pool,
        apiKey,
        maxAttempts,
      });

      if (result.status === "named") named++;
      else if (result.status === "unchanged") unchanged++;
      else failed++;

      if (pauseMs > 0 && i < assets.length - 1) {
        await delay(pauseMs);
      }
    }

    return {
      processed: assets.length,
      named,
      unchanged,
      failed,
    };
  } finally {
    namingInFlight = false;
  }
}
