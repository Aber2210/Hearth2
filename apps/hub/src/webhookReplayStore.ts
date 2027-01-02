// Persistent receiver-side webhook replay cache (WU-069): accepted nonces are kept on disk so replays stay rejected
// across receiver restarts. The file is small atomic JSON (mode 0600); corrupt files and write failures fail closed.

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import {
  DEFAULT_WEBHOOK_MAX_NONCES, DEFAULT_WEBHOOK_NONCE_TTL_MS, DEFAULT_WEBHOOK_TOLERANCE_MS, verifyWebhookSignature,
  type WebhookReplayGuardInput, type WebhookReplayGuardOptions, type WebhookVerifyResult,
} from './webhookSign.ts';

export const WEBHOOK_REPLAY_STORE_VERSION = 1;
const NONCE_PATTERN = /^[0-9a-f]{16,128}$/;
const CORRUPT_MESSAGE = 'Webhook 重放缓存文件损坏或格式不正确';

export interface StoredWebhookNonce {
  nonce: string;
  expiresAt: number;
}

export interface WebhookReplayStore {
  /** Verify a request and remember its nonce on disk; failures never consume the nonce. */
  verify(input: WebhookReplayGuardInput): WebhookVerifyResult;
  /** Number of accepted nonces currently cached (expired entries are pruned on verify/load). */
  size(): number;
  /** Forget all cached nonces and rewrite an empty cache file. */
  clear(): void;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function parseStoredNonces(text: string): StoredWebhookNonce[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error(CORRUPT_MESSAGE);
  }
  if (!isRecord(parsed) || parsed.version !== WEBHOOK_REPLAY_STORE_VERSION || !Array.isArray(parsed.nonces)) {
    throw new Error(CORRUPT_MESSAGE);
  }
  const out: StoredWebhookNonce[] = [];
  for (const item of parsed.nonces) {
    if (!isRecord(item) || typeof item.nonce !== 'string' || !NONCE_PATTERN.test(item.nonce)
      || typeof item.expiresAt !== 'number' || !Number.isFinite(item.expiresAt)) {
      throw new Error(CORRUPT_MESSAGE);
    }
    out.push({ nonce: item.nonce, expiresAt: item.expiresAt });
  }
  return out;
}

export function createPersistentWebhookReplayGuard(
  file: string, options: WebhookReplayGuardOptions = {},
): WebhookReplayStore {
  if (file.trim() === '') throw new Error('Webhook 重放缓存文件路径不能为空');
  const clock = options.now ?? Date.now;
  const toleranceMs = options.toleranceMs !== undefined && Number.isFinite(options.toleranceMs)
    ? Math.max(0, options.toleranceMs)
    : DEFAULT_WEBHOOK_TOLERANCE_MS;
  const maxNonces = options.maxNonces !== undefined && Number.isFinite(options.maxNonces)
    ? Math.max(1, Math.floor(options.maxNonces))
    : DEFAULT_WEBHOOK_MAX_NONCES;
  const nonceTtlMs = options.nonceTtlMs !== undefined && Number.isFinite(options.nonceTtlMs)
    ? Math.max(1000, Math.floor(options.nonceTtlMs))
    : DEFAULT_WEBHOOK_NONCE_TTL_MS;
  const seen = new Set<string>();
  const expires = new Map<string, number>();
  const prune = (nowMs: number): void => {
    for (const [nonce, expiresAtMs] of expires) {
      if (expiresAtMs > nowMs) continue;
      expires.delete(nonce);
      seen.delete(nonce);
    }
  };
  const evictOldest = (): void => {
    while (seen.size > maxNonces) {
      const oldest = seen.values().next().value;
      if (oldest === undefined) break;
      seen.delete(oldest);
      expires.delete(oldest);
    }
  };
  const persist = (): void => {
    try {
      mkdirSync(dirname(file), { recursive: true });
      const tmp = `${file}.tmp`;
      const body = { version: WEBHOOK_REPLAY_STORE_VERSION, nonces: [...expires].map(([nonce, expiresAt]) => ({ nonce, expiresAt })) };
      writeFileSync(tmp, `${JSON.stringify(body)}\n`, { encoding: 'utf8', mode: 0o600 });
      renameSync(tmp, file);
    } catch {
      throw new Error('Webhook 重放缓存写入失败');
    }
  };
  const nowAtLoad = clock();
  if (existsSync(file)) {
    for (const entry of parseStoredNonces(readFileSync(file, 'utf8'))) {
      if (entry.expiresAt <= nowAtLoad) continue;
      seen.add(entry.nonce);
      expires.set(entry.nonce, entry.expiresAt);
    }
    evictOldest();
  }
  return {
    verify(input) {
      const nowMs = clock();
      prune(nowMs);
      const result = verifyWebhookSignature({ ...input, now: nowMs, toleranceMs, seenNonces: seen });
      const nonce = input.nonce;
      if (result.ok && nonce !== undefined) {
        // Keep the nonce at least until its signed timestamp would be rejected as stale.
        const timestampMs = Number(input.timestamp ?? '') * 1000;
        expires.set(nonce, Math.max(nowMs + nonceTtlMs, timestampMs + toleranceMs + 1));
        evictOldest();
        try {
          persist();
        } catch (error) {
          seen.delete(nonce);
          expires.delete(nonce);
          throw error;
        }
      }
      return result;
    },
    size() {
      return seen.size;
    },
    clear() {
      seen.clear();
      expires.clear();
      persist();
    },
  };
}
