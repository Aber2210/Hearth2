// Fixed-window per-source rate limiter for the hub HTTP API (WU-072): bounds requests from one source IP and
// keeps the bucket map bounded even if many source keys are seen. Browser-safe pure logic (no Node imports).

export const DEFAULT_RATE_LIMIT_MAX_REQUESTS = 600;
export const DEFAULT_RATE_LIMIT_WINDOW_MS = 60_000;
export const DEFAULT_RATE_LIMIT_MAX_KEYS = 10_000;

export interface RateLimitOptions {
  /** Maximum requests per key per window (default 600; clamped to >= 1). */
  maxRequests?: number;
  /** Window length in ms (default 60,000; clamped to >= 1000). */
  windowMs?: number;
  /** Maximum distinct keys tracked at once (default 10,000; clamped to >= 1). */
  maxKeys?: number;
  /** Clock in ms (defaults to Date.now); tests inject a fixed clock. */
  now?: () => number;
}

export interface RateLimitDecision {
  allowed: boolean;
  /** Requests still allowed in the current window for this key (0 when blocked). */
  remaining: number;
  /** Milliseconds until the current window ends (0 when allowed). */
  retryAfterMs: number;
}

export interface RateLimiter {
  check(key: string): RateLimitDecision;
  /** Number of tracked source keys (including not-yet-pruned expired windows). */
  size(): number;
  /** Forget one source key, or all keys when omitted. */
  reset(key?: string): void;
}

interface Bucket {
  windowStart: number;
  count: number;
}

const clampOption = (raw: number | undefined, min: number, fallback: number): number => {
  if (raw === undefined || !Number.isFinite(raw)) return fallback;
  return Math.max(min, Math.floor(raw));
};

export function createRateLimiter(options: RateLimitOptions = {}): RateLimiter {
  const maxRequests = clampOption(options.maxRequests, 1, DEFAULT_RATE_LIMIT_MAX_REQUESTS);
  const windowMs = clampOption(options.windowMs, 1000, DEFAULT_RATE_LIMIT_WINDOW_MS);
  const maxKeys = clampOption(options.maxKeys, 1, DEFAULT_RATE_LIMIT_MAX_KEYS);
  const clock = options.now ?? Date.now;
  const buckets = new Map<string, Bucket>();
  const prune = (nowMs: number): void => {
    for (const [key, bucket] of buckets) {
      if (nowMs - bucket.windowStart >= windowMs) buckets.delete(key);
    }
  };
  return {
    check(key) {
      const nowMs = clock();
      let bucket = buckets.get(key);
      if (bucket === undefined || nowMs - bucket.windowStart >= windowMs) {
        if (bucket === undefined) {
          if (buckets.size >= maxKeys) prune(nowMs);
          while (buckets.size >= maxKeys) {
            const oldest = buckets.keys().next().value;
            if (oldest === undefined) break;
            buckets.delete(oldest);
          }
        }
        bucket = { windowStart: nowMs, count: 0 };
        buckets.set(key, bucket);
      }
      if (bucket.count >= maxRequests) {
        return { allowed: false, remaining: 0, retryAfterMs: Math.max(1, bucket.windowStart + windowMs - nowMs) };
      }
      bucket.count += 1;
      return { allowed: true, remaining: maxRequests - bucket.count, retryAfterMs: 0 };
    },
    size() {
      return buckets.size;
    },
    reset(key) {
      if (key === undefined) buckets.clear();
      else buckets.delete(key);
    },
  };
}
