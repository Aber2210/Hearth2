// Non-sliding previous-key grace window (D6, ADR-035): startedAtMs is persisted once per rotation configuration,
// never refreshed on restart. Before any current-key cutover anchor exists on chain, previous keys are accepted
// only inside [0, ttlMs]; once a cutover anchor is on chain, historical pre-cutover anchors stay verifiable forever.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

export const DEFAULT_PREVIOUS_KEY_TTL_MS = 86_400_000; // 24 hours

export interface ReplayPreviousKeyOptions {
  /** HMAC key used before a rotation; pre-cutover anchors bounded by `anchor.at` stay verifiable (WU-278, ADR-035). */
  previousAnchorKey?: string;
  /** PKCS8 PEM Ed25519 private key used before a rotation; only its public half is kept. */
  previousAnchorPrivateKey?: string;
  /** Non-sliding grace TTL (ms) before cutover; default 24 h, 0 expires immediately. Persisted start survives restarts. */
  previousAnchorKeyTtlMs?: number;
}

export interface PreviousKeyWindow {
  startedAtMs: number;
  expiresAtMs: number;
  expired: boolean;
}

/** Evaluate (and lazily persist) the non-sliding grace window for the configured previous key. */
export function previousKeyWindow(
  stateFile: string | undefined,
  nowIso: string,
  ttlMs: number | undefined,
  cache: { startedAtMs?: number },
): PreviousKeyWindow {
  const parsedNow = Date.parse(nowIso);
  const nowMs = Number.isFinite(parsedNow) ? parsedNow : Date.now();
  const effectiveTtl = ttlMs !== undefined && Number.isFinite(ttlMs) && ttlMs >= 0 ? Math.floor(ttlMs) : DEFAULT_PREVIOUS_KEY_TTL_MS;
  let started = cache.startedAtMs;
  if (started === undefined && stateFile !== undefined) {
    try {
      if (existsSync(stateFile)) {
        const raw: unknown = JSON.parse(readFileSync(stateFile, 'utf8'));
        if (typeof raw === 'object' && raw !== null && typeof (raw as { startedAtMs?: unknown }).startedAtMs === 'number') {
          const n = (raw as { startedAtMs: number }).startedAtMs;
          if (Number.isFinite(n)) started = n;
        }
      }
    } catch {
      // Unreadable/corrupt state file: fall through to a fresh window and rewrite it atomically below.
    }
  }
  if (started === undefined) {
    started = nowMs;
    if (stateFile !== undefined) {
      try {
        mkdirSync(dirname(stateFile), { recursive: true });
        const tmp = `${stateFile}.tmp`;
        writeFileSync(tmp, `${JSON.stringify({ startedAtMs: started })}\n`, 'utf8');
        renameSync(tmp, stateFile);
      } catch {
        // Best-effort persistence: in-memory cache still keeps this process non-sliding.
      }
    }
  }
  cache.startedAtMs = started;
  return {
    startedAtMs: started,
    expiresAtMs: started + effectiveTtl,
    expired: effectiveTtl === 0 || nowMs > started + effectiveTtl,
  };
}
