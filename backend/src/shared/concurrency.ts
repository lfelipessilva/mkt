/**
 * Maps items through an async worker while keeping at most `limit` promises
 * active at once. Results keep the original input order. The first rejected
 * worker error is propagated; no new items are started after a failure.
 */
export async function mapWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  worker: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  if (items.length === 0) {
    return [];
  }

  const normalizedLimit = Number.isFinite(limit) ? Math.floor(limit) : 1;
  const concurrency = Math.max(1, Math.min(normalizedLimit, items.length));
  const results = new Array<R>(items.length);
  let nextIndex = 0;
  let hasError = false;
  let firstError: unknown;

  async function runWorker(): Promise<void> {
    while (!hasError) {
      const currentIndex = nextIndex++;
      if (currentIndex >= items.length) {
        return;
      }

      try {
        results[currentIndex] = await worker(items[currentIndex], currentIndex);
      } catch (error) {
        if (!hasError) {
          hasError = true;
          firstError = error;
        }
        return;
      }
    }
  }

  await Promise.all(Array.from({ length: concurrency }, () => runWorker()));

  if (hasError) {
    throw firstError;
  }

  return results;
}
