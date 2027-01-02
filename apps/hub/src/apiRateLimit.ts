// API request rate limits (WU-072 source IP, WU-097 per-login-route and per-account): fixed-window limiters
// and 429 responses shared by handleApi and the relay API tunnel (both route through the same handlers).

import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  createRateLimiter, DEFAULT_RATE_LIMIT_MAX_REQUESTS, DEFAULT_RATE_LIMIT_WINDOW_MS,
  type RateLimiter, type RateLimitOptions,
} from './rateLimit.ts';

/** Per-source-IP limit for POST /api/session (WU-097); clamped to >= 1 by the limiter. */
export const DEFAULT_API_LOGIN_RATE_LIMIT_MAX_REQUESTS = 30;
/** Per-authenticated-account API request limit (WU-097); clamped to >= 1 by the limiter. */
export const DEFAULT_API_ACCOUNT_RATE_LIMIT_MAX_REQUESTS = 300;
/** Per-authenticated-account write-action limit (WU-101); clamped to >= 1 by the limiter. */
export const DEFAULT_API_WRITE_RATE_LIMIT_MAX_REQUESTS = 120;

export type ApiLimitScope = 'source' | 'login' | 'account' | 'write';

export interface ApiRateLimits {
  /** All `/api/*` requests per TCP source address (WU-072). */
  source?: RateLimiter;
  /** `POST /api/session` attempts per TCP source address (WU-097). */
  login?: RateLimiter;
  /** Authenticated requests per account id; legacy static tokens have no account id (WU-097). */
  account?: RateLimiter;
  /** Authenticated write actions per account id after RBAC allows the action (WU-101). */
  write?: RateLimiter;
}

export interface ApiRateLimitOptions {
  source?: RateLimitOptions | false;
  login?: RateLimitOptions | false;
  account?: RateLimitOptions | false;
  write?: RateLimitOptions | false;
}

const buildLimiter = (raw: RateLimitOptions | false | undefined, fallbackMax: number): RateLimiter | undefined =>
  raw === false
    ? undefined
    : createRateLimiter({
      ...(raw ?? {}),
      maxRequests: raw?.maxRequests ?? fallbackMax,
      windowMs: raw?.windowMs ?? DEFAULT_RATE_LIMIT_WINDOW_MS,
    });

/** Build the three API limiters; omitted options use defaults, `false` disables that bucket. */
export function createApiRateLimits(options: ApiRateLimitOptions = {}): ApiRateLimits {
  const source = buildLimiter(options.source, DEFAULT_RATE_LIMIT_MAX_REQUESTS);
  const login = buildLimiter(options.login, DEFAULT_API_LOGIN_RATE_LIMIT_MAX_REQUESTS);
  const account = buildLimiter(options.account, DEFAULT_API_ACCOUNT_RATE_LIMIT_MAX_REQUESTS);
  const write = buildLimiter(options.write, DEFAULT_API_WRITE_RATE_LIMIT_MAX_REQUESTS);
  return {
    ...(source === undefined ? {} : { source }),
    ...(login === undefined ? {} : { login }),
    ...(account === undefined ? {} : { account }),
    ...(write === undefined ? {} : { write }),
  };
}

/** Normalized TCP peer address used for source/login buckets. */
export function sourceKeyOf(req: IncomingMessage): string {
  const socket = req.socket as { remoteAddress?: string } | undefined;
  const remote = socket?.remoteAddress ?? 'unknown';
  return remote.startsWith('::ffff:') ? remote.slice(7) : remote;
}

/** Check one bucket; on refusal write 429 with Retry-After/JSON and return true. */
export function enforceRateLimit(
  limiter: RateLimiter | undefined,
  key: string,
  res: ServerResponse,
  scope: ApiLimitScope,
  message: string,
): boolean {
  if (limiter === undefined) return false;
  const decision = limiter.check(key);
  if (decision.allowed) return false;
  res.setHeader('retry-after', String(Math.max(1, Math.ceil(decision.retryAfterMs / 1000))));
  const text = JSON.stringify({ error: 'rate_limited', scope, message, retryAfterMs: decision.retryAfterMs });
  res.writeHead(429, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(text),
    'cache-control': 'no-store',
  });
  res.end(text);
  return true;
}
