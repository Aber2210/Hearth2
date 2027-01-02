// Webhook request signing with replay protection (WU-054): HMAC-SHA256 over `${timestamp}.${nonce}.${body}`.
// The sender emits timestamp/nonce/signature headers; receivers verify freshness and keep a nonce cache so a
// captured request cannot be replayed (see verifyWebhookSignature and docs/specs/notify.md).

import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

export const WEBHOOK_TIMESTAMP_HEADER = 'x-hearth-timestamp';
export const WEBHOOK_NONCE_HEADER = 'x-hearth-nonce';
export const WEBHOOK_SIGNATURE_HEADER = 'x-hearth-signature';
/** Optional signing key identifier for key rotation (WU-059). */
export const WEBHOOK_KEY_ID_HEADER = 'x-hearth-key-id';
export const WEBHOOK_KEY_ID_PATTERN = /^[A-Za-z0-9._-]{1,64}$/;
/** Second signature over the same timestamp/nonce/body for key-rotation transitions (WU-074). */
export const WEBHOOK_PREV_SIGNATURE_HEADER = 'x-hearth-signature-prev';
export const WEBHOOK_PREV_KEY_ID_HEADER = 'x-hearth-key-id-prev';
const SIGNATURE_PATTERN = /^sha256=[0-9a-f]{64}$/i;
/** Default accepted clock skew for webhook timestamps. */
export const DEFAULT_WEBHOOK_TOLERANCE_MS = 300_000;
export const DEFAULT_WEBHOOK_MAX_NONCES = 10_000;
export const DEFAULT_WEBHOOK_NONCE_TTL_MS = 10 * 60 * 1000;

export function createWebhookNonce(): string {
  return randomBytes(16).toString('hex');
}

/** Signature header value `sha256=<hex>` covering timestamp, nonce and the exact raw JSON body string. */
export function signWebhookPayload(secret: string | Buffer, timestamp: string, nonce: string, body: string): string {
  const digest = createHmac('sha256', secret).update(`${timestamp}.${nonce}.${body}`).digest('hex');
  return `sha256=${digest}`;
}

export interface WebhookSigningKey {
  id: string;
  secret: string | Buffer;
}

export type WebhookVerifyFailure =
  | 'missing_headers' | 'bad_key_id' | 'bad_timestamp' | 'stale_timestamp' | 'bad_nonce'
  | 'bad_signature' | 'unknown_key' | 'replayed_nonce';

export type WebhookVerifyResult = { ok: true } | { ok: false; reason: WebhookVerifyFailure };

export interface VerifyWebhookInput {
  /** Single verification secret (legacy/simple receivers). */
  secret?: string | Buffer;
  /** Keyring for rotation: raw secrets without an id always participate; tagged keys match `keyId` when provided. */
  secrets?: readonly (string | Buffer | WebhookSigningKey)[];
  /** Optional x-hearth-key-id value; tagged keyring entries are filtered by it. */
  keyId?: string;
  /** Exact raw request body as received. */
  body: string;
  timestamp: string | undefined;
  nonce: string | undefined;
  signature: string | undefined;
  /** Optional second signature (dual-sign rotation transition, WU-074) over the same timestamp/nonce/body. */
  previousSignature?: string;
  /** Optional key identifier selecting the keyring entry for `previousSignature`. */
  previousKeyId?: string;
  /** Current time in ms (defaults to Date.now()); tests inject a fixed clock. */
  now?: number;
  /** Maximum accepted |now - timestamp| in ms (default 5 minutes). */
  toleranceMs?: number;
  /** Receiver-side cache of accepted nonces; the nonce is added only after the signature verifies. */
  seenNonces?: Set<string>;
}

export function verifyWebhookSignature(input: VerifyWebhookInput): WebhookVerifyResult {
  const { timestamp, nonce, signature } = input;
  if (timestamp === undefined || nonce === undefined || signature === undefined) return { ok: false, reason: 'missing_headers' };
  if (input.keyId !== undefined && !WEBHOOK_KEY_ID_PATTERN.test(input.keyId)) return { ok: false, reason: 'bad_key_id' };
  if (!/^\d{10,}$/.test(timestamp)) return { ok: false, reason: 'bad_timestamp' };
  const timestampMs = Number(timestamp) * 1000;
  const now = input.now ?? Date.now();
  const tolerance = Number.isFinite(input.toleranceMs)
    ? Math.max(0, input.toleranceMs as number)
    : DEFAULT_WEBHOOK_TOLERANCE_MS;
  if (!Number.isSafeInteger(timestampMs) || Math.abs(now - timestampMs) > tolerance) {
    return { ok: false, reason: 'stale_timestamp' };
  }
  if (!/^[0-9a-f]{16,128}$/.test(nonce)) return { ok: false, reason: 'bad_nonce' };
  if (!SIGNATURE_PATTERN.test(signature)) return { ok: false, reason: 'bad_signature' };
  const candidatesFor = (keyId: string | undefined): Array<string | Buffer> => {
    const list: Array<string | Buffer> = [];
    if (input.secret !== undefined) list.push(input.secret);
    for (const entry of input.secrets ?? []) {
      if (typeof entry === 'string' || Buffer.isBuffer(entry)) list.push(entry);
      else if (keyId === undefined || entry.id === keyId) list.push(entry.secret);
    }
    return list;
  };
  const matches = (candidates: readonly (string | Buffer)[], value: string): boolean => {
    if (candidates.length === 0 || !SIGNATURE_PATTERN.test(value)) return false;
    const provided = Buffer.from(value.slice('sha256='.length), 'hex');
    for (const candidate of candidates) {
      const expected = signWebhookPayload(candidate, timestamp, nonce, input.body).slice('sha256='.length);
      const wanted = Buffer.from(expected, 'hex');
      if (provided.length === wanted.length && timingSafeEqual(provided, wanted)) return true;
    }
    return false;
  };
  const primaryCandidates = candidatesFor(input.keyId);
  let candidateCount = primaryCandidates.length;
  let matched = matches(primaryCandidates, signature);
  if (!matched && input.previousSignature !== undefined) {
    const previousKeyId = input.previousKeyId;
    if (previousKeyId === undefined || WEBHOOK_KEY_ID_PATTERN.test(previousKeyId)) {
      const previousCandidates = candidatesFor(previousKeyId);
      candidateCount += previousCandidates.length;
      matched = matches(previousCandidates, input.previousSignature);
    }
  }
  if (!matched) return candidateCount === 0 ? { ok: false, reason: 'unknown_key' } : { ok: false, reason: 'bad_signature' };
  if (input.seenNonces?.has(nonce) === true) return { ok: false, reason: 'replayed_nonce' };
  input.seenNonces?.add(nonce);
  return { ok: true };
}

export interface WebhookReplayGuardOptions {
  /** Current time in ms (defaults to Date.now()); tests inject a clock. */
  now?: () => number;
  /** Maximum accepted |now - timestamp| in ms (default 5 minutes). */
  toleranceMs?: number;
  /** Capacity of accepted nonces kept in memory (default 10,000; clamped to >= 1). Oldest entries are evicted first. */
  maxNonces?: number;
  /** Minimum retention for accepted nonces in ms (default 10 minutes; clamped to >= 1000). */
  nonceTtlMs?: number;
}

export type WebhookReplayGuardInput = Omit<VerifyWebhookInput, 'now' | 'toleranceMs' | 'seenNonces'>;

export interface WebhookReplayGuard {
  /** Verify a request and remember its nonce; failures never consume the nonce. */
  verify(input: WebhookReplayGuardInput): WebhookVerifyResult;
  /** Number of accepted nonces currently cached. */
  size(): number;
  /** Forget all cached nonces (e.g. receiver restart or test reset). */
  clear(): void;
}

export function createWebhookReplayGuard(options: WebhookReplayGuardOptions = {}): WebhookReplayGuard {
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
      if (expiresAtMs > nowMs) break;
      expires.delete(nonce);
      seen.delete(nonce);
    }
  };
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
        while (seen.size > maxNonces) {
          const oldest = seen.values().next().value;
          if (oldest === undefined) break;
          seen.delete(oldest);
          expires.delete(oldest);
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
    },
  };
}
