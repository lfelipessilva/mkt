import { z } from "zod";

export const ContentScopeSchema = z.enum([
  "shared",
  "single_man",
  "single_woman",
  "couple_men",
  "couple_women",
  "listo",
]);

export type ContentScope = z.infer<typeof ContentScopeSchema>;

export const WorkspaceScopeSchema = z.enum([
  "shared",
  "single_man",
  "single_woman",
  "couple_men",
  "couple_women",
]);

export type WorkspaceScope = z.infer<typeof WorkspaceScopeSchema>;

export const ContentKindSchema = z.enum(["archetype", "bait"]);
export type ContentKind = z.infer<typeof ContentKindSchema>;

export interface ContentItem {
  id: string;
  scope: ContentScope;
  kind: ContentKind;
  text: string;
  sort_order: number;
  active: boolean;
  created_at?: Date;
  updated_at?: Date;
}

export interface ContentItemInput {
  id?: string;
  text: string;
  sort_order?: number;
  active?: boolean;
}

export const ContentItemInputSchema = z.object({
  id: z.string().uuid().optional(),
  text: z.string().trim().min(1),
  sort_order: z.number().int().optional(),
  active: z.boolean().optional(),
});

export const PutContentItemsSchema = z
  .object({
    scope: ContentScopeSchema,
    kind: ContentKindSchema,
    items: z.array(ContentItemInputSchema),
  })
  .superRefine((value, ctx) => {
    const seen = new Map<string, number>();
    value.items.forEach((item, index) => {
      const key = item.text.trim().toLowerCase();
      const firstIndex = seen.get(key);
      if (firstIndex !== undefined) {
        ctx.addIssue({
          code: "custom",
          path: ["items", index, "text"],
          message: `Texto duplicado no payload (mesmo texto em items[${firstIndex}])`,
        });
      } else {
        seen.set(key, index);
      }
    });
  });

export const GetContentItemsQuerySchema = z.object({
  scope: ContentScopeSchema.optional(),
  kind: ContentKindSchema.optional(),
});
