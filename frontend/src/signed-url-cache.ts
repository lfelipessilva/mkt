import { getSignedMediaUrls } from "./api";

const SIGNED_URL_TTL_MS = 50 * 60 * 1000;

interface CacheEntry {
  url: string;
  expiresAt: number;
}

interface PendingRequest {
  resolve: (url: string) => void;
  reject: (error: unknown) => void;
}

const cache = new Map<string, CacheEntry>();
const inFlight = new Map<string, Promise<string>>();
let pending = new Map<string, PendingRequest>();
let flushScheduled = false;
let cacheGeneration = 0;

export function getSignedMediaUrl(path: string): Promise<string> {
  const now = Date.now();
  const cached = cache.get(path);
  if (cached) {
    if (cached.expiresAt > now) {
      return Promise.resolve(cached.url);
    }
    cache.delete(path);
  }

  const existing = inFlight.get(path);
  if (existing) {
    return existing;
  }

  const promise = new Promise<string>((resolve, reject) => {
    pending.set(path, { resolve, reject });
    scheduleFlush();
  });

  inFlight.set(path, promise);
  void promise.then(
    () => {
      if (inFlight.get(path) === promise) {
        inFlight.delete(path);
      }
    },
    () => {
      if (inFlight.get(path) === promise) {
        inFlight.delete(path);
      }
    }
  );

  return promise;
}

export function clearSignedUrlCache(): void {
  cache.clear();
  cacheGeneration += 1;

  const stalePending = pending;
  pending = new Map();
  inFlight.clear();

  const clearedError = new Error("Signed URL cache cleared");
  for (const request of stalePending.values()) {
    request.reject(clearedError);
  }
}

function scheduleFlush(): void {
  if (flushScheduled) {
    return;
  }
  flushScheduled = true;
  setTimeout(flushPending, 0);
}

const MAX_BATCH_SIZE = 200;

async function flushPending(): Promise<void> {
  flushScheduled = false;
  const batch = pending;
  pending = new Map();
  if (batch.size === 0) {
    return;
  }

  const generation = cacheGeneration;
  const entries = Array.from(batch.entries());
  const chunks: Array<Array<[string, PendingRequest]>> = [];
  for (let i = 0; i < entries.length; i += MAX_BATCH_SIZE) {
    chunks.push(entries.slice(i, i + MAX_BATCH_SIZE));
  }

  await Promise.all(
    chunks.map(async (chunkEntries) => {
      const paths = chunkEntries.map(([path]) => path);
      try {
        const urls = await getSignedMediaUrls(paths);
        const expiresAt = Date.now() + SIGNED_URL_TTL_MS;

        for (const [path, request] of chunkEntries) {
          const url = urls[path];
          if (!url) {
            request.reject(
              new Error(`No signed URL returned for "${path}"`)
            );
            continue;
          }
          if (generation === cacheGeneration) {
            cache.set(path, { url, expiresAt });
          }
          request.resolve(url);
        }
      } catch (error) {
        for (const [, request] of chunkEntries) {
          request.reject(error);
        }
      }
    })
  );
}
