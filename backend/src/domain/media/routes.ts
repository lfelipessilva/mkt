import path from "node:path";
import type { FastifyPluginAsync } from "fastify";
import { AppError } from "../../shared/errors.js";
import {
  isSiloEnabled,
  uploadMediaToSilo,
  getMediaStreamFromSilo,
  getCarouselStreamFromSilo,
  signMediaUrl,
  signCarouselUrl,
} from "../../shared/storage/silo.js";
import {
  contentTypeForPath,
  validCategoriesForScope,
  MEDIA_SCOPES,
  isCarouselStoragePath,
  mediaStoragePath,
  type MediaCategory,
} from "./paths.js";
import {
  listMediaAssets,
  upsertMediaAsset,
  deleteMediaAsset,
  extractImageDimensions,
  uniqueMediaFilename,
} from "./store.js";
import { minifyImageForUpload } from "./process.js";
import { namePendingMediaJob } from "./aiNaming.js";
import { fallbackImageSlug } from "../../pipeline/imageNaming.js";
import {
  GetMediaQuerySchema,
  DeleteMediaSchema,
  GetMediaFileQuerySchema,
  MediaCategorySchema,
  SignMediaPathsSchema,
} from "./schemas.js";
import { ContentScopeSchema, type ContentScope } from "../archetypes/schemas.js";

export const mediaRoutes: FastifyPluginAsync = async (app) => {
  // GET /api/v1/media/file?path=
  app.get("/file", async (request, reply) => {
    const parsed = GetMediaFileQuerySchema.safeParse(request.query);
    if (!parsed.success) {
      throw new AppError("Media path parameter is required", 400, "invalid_path");
    }

    const raw = parsed.data.path.trim().replace(/\\/g, "/");
    if (raw.includes("..") || (raw.startsWith("/") && !raw.startsWith("/output/"))) {
      throw new AppError("Path traversal rejected", 400, "invalid_path");
    }

    if (!isSiloEnabled()) {
      throw new AppError("Silo storage is not configured", 503, "silo_disabled");
    }

    reply.header("Cache-Control", "private, max-age=3600");

    try {
      if (isCarouselStoragePath(raw)) {
        const siloRes = await getCarouselStreamFromSilo(raw);
        return reply
          .type(siloRes.contentType || contentTypeForPath(raw))
          .send(siloRes.stream);
      } else {
        const siloRes = await getMediaStreamFromSilo(raw);
        return reply
          .type(siloRes.contentType || contentTypeForPath(raw))
          .send(siloRes.stream);
      }
    } catch {
      throw new AppError(`File not found: '${parsed.data.path}'`, 404, "not_found");
    }
  });

  // POST /api/v1/media/sign
  app.post("/sign", async (request, reply) => {
    const parsed = SignMediaPathsSchema.safeParse(request.body);
    if (!parsed.success) {
      throw new AppError(
        parsed.error.issues
          .map((i) => `${i.path.join(".")}: ${i.message}`)
          .join(", "),
        400,
        "validation_error"
      );
    }

    if (!isSiloEnabled()) {
      throw new AppError("Silo storage is not configured", 503, "silo_disabled");
    }

    const urls: Record<string, string> = {};
    for (const requestedPath of parsed.data.paths) {
      const raw = requestedPath.trim().replace(/\\/g, "/");
      if (
        !raw ||
        raw.includes("..") ||
        (raw.startsWith("/") && !raw.startsWith("/output/"))
      ) {
        continue;
      }
      urls[requestedPath] = isCarouselStoragePath(raw)
        ? await signCarouselUrl(raw)
        : await signMediaUrl(raw);
    }

    return reply.send({ urls });
  });

  // GET /api/v1/media?scope=&category=
  app.get("/", async (request, reply) => {
    const parsed = GetMediaQuerySchema.safeParse(request.query);
    if (!parsed.success) {
      throw new AppError(
        parsed.error.issues
          .map((i) => `${i.path.join(".")}: ${i.message}`)
          .join(", "),
        400,
        "validation_error"
      );
    }

    const assets = await listMediaAssets({
      scope: parsed.data.scope,
      category: parsed.data.category,
      active: parsed.data.active,
    });

    return reply.send(assets);
  });

  // POST /api/v1/media/upload (multipart)
  app.post("/upload", async (request, reply) => {
    if (!request.isMultipart()) {
      throw new AppError("Content-Type must be multipart/form-data", 400, "bad_request");
    }

    const query = request.query as {
      scope?: string;
      category?: string;
      compress?: string;
      auto_name?: string;
    };
    const parts = request.parts();
    let fileBuffer: Buffer | null = null;
    let fileMimeType = "";
    let originalFilename = "";
    let scopeStr: string | undefined = query.scope;
    let categoryStr: string | undefined = query.category;
    let compress = query.compress === "true" || query.compress === "1";
    let autoName = query.auto_name === "true" || query.auto_name === "1";

    for await (const part of parts) {
      if (part.type === "file") {
        originalFilename = part.filename;
        fileMimeType = part.mimetype || "";
        fileBuffer = await part.toBuffer();
      } else {
        if (part.fieldname === "scope") {
          scopeStr = part.value as string;
        } else if (part.fieldname === "category") {
          categoryStr = part.value as string;
        } else if (part.fieldname === "compress") {
          compress = String(part.value) === "true" || String(part.value) === "1";
        } else if (part.fieldname === "auto_name") {
          autoName = String(part.value) === "true" || String(part.value) === "1";
        }
      }
    }

    if (!fileBuffer || !originalFilename) {
      throw new AppError("Image file is required for upload", 400, "validation_error");
    }

    // Validate scope
    const scopeParsed = ContentScopeSchema.safeParse(scopeStr);
    if (!scopeParsed.success) {
      throw new AppError(
        `Invalid or missing scope: '${scopeStr}'. Allowed: ${MEDIA_SCOPES.join(", ")}`,
        400,
        "validation_error"
      );
    }
    const scope = scopeParsed.data;

    // Validate category
    const categoryParsed = MediaCategorySchema.safeParse(categoryStr);
    if (!categoryParsed.success) {
      throw new AppError(
        `Invalid or missing category: '${categoryStr}'`,
        400,
        "validation_error"
      );
    }
    const category = categoryParsed.data;

    // Enforce category belongs to the valid categories for this scope
    const validCategories = validCategoriesForScope(scope);
    if (!validCategories.includes(category)) {
      throw new AppError(
        `Category '${category}' is not valid for scope '${scope}'. Allowed: ${validCategories.join(", ")}`,
        400,
        "validation_error"
      );
    }

    if (!isSiloEnabled()) {
      throw new AppError("Silo storage is required for uploads", 503, "silo_disabled");
    }

    const sanitizedFilename = path.basename(originalFilename);
    const originalExt = path.extname(sanitizedFilename).toLowerCase();
    if (![".jpg", ".jpeg", ".png", ".webp"].includes(originalExt)) {
      throw new AppError(
        `Formato de arquivo não suportado: '${originalExt || "desconhecido"}'. Use JPG, PNG ou WebP.`,
        400,
        "validation_error"
      );
    }

    const originalByteSize = fileBuffer.length;
    let finalBuffer = fileBuffer;
    let finalExt = originalExt;
    let finalContentType =
      fileMimeType.startsWith("image/")
        ? fileMimeType
        : contentTypeForPath(sanitizedFilename);

    if (compress) {
      finalBuffer = await minifyImageForUpload(fileBuffer);
      finalExt = ".jpg";
      finalContentType = "image/jpeg";
    }

    // Ingest is deliberately fast: the image is stored with a safe fallback
    // name and queued for the background Gemini naming worker.
    const fallbackBase = fallbackImageSlug(sanitizedFilename);
    const filename = await uniqueMediaFilename(
      scope,
      category,
      fallbackBase,
      finalExt
    );
    const storagePath = mediaStoragePath(scope, category, filename);

    // Upload directly to Silo
    await uploadMediaToSilo(storagePath, finalBuffer, finalContentType);

    // Parse image dimensions
    const dims = extractImageDimensions(finalBuffer);

    // Upsert into DB
    const asset = await upsertMediaAsset({
      scope,
      category,
      storage_path: storagePath,
      filename,
      byte_size: finalBuffer.length,
      width: dims.width,
      height: dims.height,
      active: true,
      ai_name_status: autoName ? "pending" : "skipped",
    });

    return reply.code(201).send({
      ...asset,
      original_byte_size: originalByteSize,
      compressed: compress,
      ai_named: false,
      ai_name_pending: autoName,
    });
  });

  // POST /api/v1/media/name-pending
  // Manually runs the background naming queue (same job the cron uses).
  app.post("/name-pending", async (request, reply) => {
    const body = (request.body ?? {}) as { limit?: unknown };
    const parsedLimit = Number(body.limit);
    const limit =
      Number.isFinite(parsedLimit) && parsedLimit > 0
        ? Math.min(Math.floor(parsedLimit), 500)
        : undefined;

    const result = await namePendingMediaJob({ limit });
    return reply.send(result);
  });

  // DELETE /api/v1/media
  app.delete("/", async (request, reply) => {
    const parsed = DeleteMediaSchema.safeParse(request.body);
    if (!parsed.success) {
      throw new AppError(
        parsed.error.issues
          .map((i) => `${i.path.join(".")}: ${i.message}`)
          .join(", "),
        400,
        "validation_error"
      );
    }

    await deleteMediaAsset(parsed.data.storage_path);
    return reply.send({ ok: true, deleted: parsed.data.storage_path });
  });
};
