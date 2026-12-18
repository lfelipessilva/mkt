import { z } from "zod";
import { ContentScopeSchema, type ContentScope } from "../content/items/schemas.js";
import { MEDIA_CATEGORIES, type MediaCategory } from "./paths.js";

export const MediaCategorySchema = z.enum(MEDIA_CATEGORIES);

export const AiNameStatusSchema = z.enum([
  "pending",
  "named",
  "failed",
  "skipped",
]);

export type AiNameStatus = z.infer<typeof AiNameStatusSchema>;

export const MediaAssetSchema = z.object({
  id: z.string().uuid(),
  scope: ContentScopeSchema,
  category: MediaCategorySchema,
  storage_path: z.string().min(1),
  filename: z.string().min(1),
  byte_size: z.coerce.number().nullable().optional(),
  width: z.coerce.number().int().nullable().optional(),
  height: z.coerce.number().int().nullable().optional(),
  active: z.boolean().default(true),
  ai_name_status: AiNameStatusSchema.optional(),
  ai_name_attempts: z.coerce.number().int().optional(),
  ai_name_error: z.string().nullable().optional(),
  ai_named_at: z.coerce.date().nullable().optional(),
  ai_named: z.boolean().optional(),
  created_at: z.coerce.date().optional(),
  updated_at: z.coerce.date().optional(),
});

export type MediaAsset = z.infer<typeof MediaAssetSchema>;

export const GetMediaQuerySchema = z.object({
  scope: ContentScopeSchema.optional(),
  category: MediaCategorySchema.optional(),
  active: z
    .enum(["true", "false"])
    .optional()
    .transform((val) => (val === undefined ? true : val === "true")),
});

export type GetMediaQuery = z.infer<typeof GetMediaQuerySchema>;

export const DeleteMediaSchema = z.object({
  storage_path: z.string().min(1),
});

export type DeleteMediaInput = z.infer<typeof DeleteMediaSchema>;

export const GetMediaFileQuerySchema = z.object({
  path: z.string().min(1),
});

export type GetMediaFileQuery = z.infer<typeof GetMediaFileQuerySchema>;

export const UploadMediaFieldsSchema = z.object({
  scope: ContentScopeSchema,
  category: MediaCategorySchema,
});

export type UploadMediaFields = z.infer<typeof UploadMediaFieldsSchema>;

export const SignMediaPathsSchema = z.object({
  paths: z.array(z.string()).min(1).max(200),
});

export type SignMediaPaths = z.infer<typeof SignMediaPathsSchema>;
