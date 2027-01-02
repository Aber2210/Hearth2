// Fixed-window relay frame/byte quota (WU-100): bounds both inbound frame count and total bytes per window,
// complementing the count-only limiter used by the hub API and WebSocket state stream.

import { DEFAULT_RATE_LIMIT_WINDOW_MS } from './rateLimit.ts';

export interface RelayFrameQuotaOptions {
  /** Maximum accepted inbound frames per window (clamped to >= 1). */
  maxMessages: number;
  /** Maximum accepted inbound payload bytes per window (clamped to >= 1). */
  maxBytes: number;
  /** Window length in ms (default 60,000; clamped to >= 1000). */
  windowMs?: number;
  /** Clock in ms (defaults to Date.now). */
  now?: () => number;
}

export interface RelayFrameQuota {
  /** Count one inbound frame of `bytes`; rejected frames are not counted. */
  check(bytes: number): boolean;
}

const clamp = (raw: number | undefined, min: number, fallback: number): number =>
  raw === undefined || !Number.isFinite(raw) ? fallback : Math.max(min, Math.floor(raw));

export function createRelayFrameQuota(options: RelayFrameQuotaOptions): RelayFrameQuota {
  const maxMessages = clamp(options.maxMessages, 1, 1);
  const maxBytes = clamp(options.maxBytes, 1, 1);
  const windowMs = clamp(options.windowMs, 1000, DEFAULT_RATE_LIMIT_WINDOW_MS);
  const now = options.now ?? Date.now;
  let windowStart = -Infinity;
  let messages = 0;
  let bytes = 0;
  return {
    check(size) {
      const cost = Number.isFinite(size) && size > 0 ? Math.ceil(size) : 0;
      const at = now();
      if (messages === 0 || at - windowStart >= windowMs) {
        windowStart = at;
        messages = 0;
        bytes = 0;
      }
      if (messages >= maxMessages || bytes + cost > maxBytes) return false;
      messages += 1;
      bytes += cost;
      return true;
    },
  };
}
