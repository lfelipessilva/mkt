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
}

function scheduleFlush(): void {
  if (flushScheduled) {
    return;
  }
  flushScheduled = true;
  setTimeout(flushPending, 0);
}

async function flushPending(): Promise<void> {
  flushScheduled = false;
  const batch = pending;
  pending = new Map();
  if (batch.size === 0) {
    return;
  }

  const generation = cacheGeneration;
  const paths = Array.from(batch.keys());

  try {
    const urls = await getSignedMediaUrls(paths);
    const expiresAt = Date.now() + SIGNED_URL_TTL_MS;

    for (const [path, request] of batch) {
      const url = urls[path];
      if (!url) {
        request.reject(new Error(`No signed URL returned for "${path}"`));
        continue;
      }
      if (generation === cacheGeneration) {
        cache.set(path, { url, expiresAt });
      }
      request.resolve(url);
    }
  } catch (error) {
    for (const request of batch.values()) {
      request.reject(error);
    }
  }
}
