import { getCache } from '@vercel/functions';

const localMemo = new Map<string, { expiresAt: number; value: unknown }>();

function memoGet<T>(key: string): T | null {
  const entry = localMemo.get(key);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    localMemo.delete(key);
    return null;
  }
  return entry.value as T;
}

function memoSet(key: string, value: unknown, ttlSeconds: number): void {
  if (localMemo.size > 600) {
    const oldestKey = localMemo.keys().next().value;
    if (oldestKey) localMemo.delete(oldestKey);
  }
  localMemo.set(key, { expiresAt: Date.now() + ttlSeconds * 1000, value });
}

export async function cacheGet<T>(key: string): Promise<T | null> {
  const inMem = memoGet<T>(key);
  if (inMem !== null) return inMem;
  try {
    const cache = getCache();
    const val = (await cache.get(key)) as T | undefined;
    if (val !== undefined && val !== null) {
      memoSet(key, val, 120);
      return val;
    }
  } catch {
    // Ignore outside Vercel runtime
  }
  return null;
}

export async function cacheSet(key: string, value: unknown, ttlSeconds: number): Promise<void> {
  memoSet(key, value, ttlSeconds);
  try {
    const cache = getCache();
    await cache.set(key, value, { ttl: ttlSeconds });
  } catch {
    // Ignore outside Vercel runtime
  }
}
