import {
  infiniteQueryOptions,
  queryOptions,
  type QueryClient,
} from "@tanstack/react-query";
import { getCarouselRuns, getTikTokPerformance } from "./api";
import type { ContentKind, ContentScope } from "./types";

export const queryKeys = {
  accounts: ["accounts"] as const,
  performance: ["tiktok-performance"] as const,
  galleryRuns: (accountId: string, status: string) =>
    ["carousel-runs", accountId, status] as const,
  media: (scope: string, category: string) =>
    ["media", scope, category] as const,
  archetypes: (scope: string) => ["archetypes", scope] as const,
  baits: (scope: string) => ["baits", scope] as const,
  workspace: (scope: ContentScope) => ["content-workspace", scope] as const,
  contentItems: (scope: ContentScope, kind: ContentKind) =>
    ["content-items", scope, kind] as const,
  settings: ["settings"] as const,
};

export const GALLERY_PAGE_SIZE = 30;

// Offset pagination can duplicate or skip runs when new runs are generated
// concurrently or when created_at ties shift page boundaries; it is kept for
// the current API contract and relies on stable ordering in the backend.
export function galleryRunsQueryOptions(accountId: string, status: string) {
  return infiniteQueryOptions({
    queryKey: queryKeys.galleryRuns(accountId, status),
    queryFn: ({ pageParam }) =>
      getCarouselRuns({
        accountId: accountId === "all" ? undefined : accountId,
        status: status === "all" ? undefined : status,
        limit: GALLERY_PAGE_SIZE,
        offset: pageParam,
      }),
    initialPageParam: 0,
    getNextPageParam: (lastPage, _pages, lastPageParam) =>
      lastPage.length === GALLERY_PAGE_SIZE
        ? lastPageParam + GALLERY_PAGE_SIZE
        : undefined,
  });
}

export function prefetchGalleryFirstPage(
  client: QueryClient,
  accountId: string
): void {
  void client.prefetchInfiniteQuery(galleryRunsQueryOptions(accountId, "all"));
}

export const performanceQueryOptions = queryOptions({
  queryKey: queryKeys.performance,
  queryFn: () => getTikTokPerformance(),
});

export function prefetchPerformance(client: QueryClient): void {
  void client.prefetchQuery(performanceQueryOptions);
}
