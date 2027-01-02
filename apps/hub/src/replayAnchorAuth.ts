// Replay anchor authentication mode (WU-140): HMAC-SHA256 shared secret (WU-116) or Ed25519 asymmetric
// signing with a PKCS8 PEM private key; verification uses the HMAC key and/or derived public key PEM.

import {
  anchorDigest, anchorSignature, chainHasCurrentKeyAnchor, readReplayAnchors, type ReplayAnchorRecord,
} from './replayChain.ts';
import { previousKeyWindow, type ReplayPreviousKeyOptions } from './replayKeyRotation.ts';
import { anchorPublicPemOf, parseAnchorPrivateKey, signAnchorHash } from './replaySigning.ts';

export interface ReplayAnchorAuth {
  /** HMAC shared secret, when that mode is configured. */
  readonly anchorKey?: string;
  /** Anchor signature algorithm written by this log, when signing is enabled. */
  readonly signatureAlg?: 'ed25519';
  /** HMAC key this log signed with before a rotation, when configured (WU-278). */
  readonly previousAnchorKey?: string;
  /** Ed25519 public key this log signed with before a rotation, when configured (WU-278). */
  readonly previousAnchorPublicKey?: string;
  /** Read and verify the anchor file under this configuration (non-sliding TTL before cutover). */
  read(file: string): ReturnType<typeof readReplayAnchors> & { previousKeyExpired?: boolean };
  /** Verification options for index, retention and audit helpers. */
  helperOptions(): { anchorKey?: string; anchorPublicKey?: string; previousAnchorKey?: string; previousAnchorPublicKey?: string };
  /** Flags describing the configured signature mode for verify summaries. */
  summaryFlags(): { hmac?: true; ed25519?: true };
  /** Stamp algorithm, hash and signature onto an anchor base record. */
  seal(base: Omit<ReplayAnchorRecord, 'hash' | 'signature' | 'signatureAlg'>): ReplayAnchorRecord;
}

export interface ReplayAnchorAuthOptions extends ReplayPreviousKeyOptions {
  anchorKey?: string;
  /** PKCS8 PEM Ed25519 private key; empty string is treated as unset. */
  anchorPrivateKey?: string;
  now?: () => string;
  /** File persisting the non-sliding previous-key grace window start (passed by createReplay). */
  rotationStateFile?: string;
}

export function createReplayAnchorAuth(options: ReplayAnchorAuthOptions): ReplayAnchorAuth {
  const anchorKey = options.anchorKey !== undefined && options.anchorKey.length > 0 ? options.anchorKey : undefined;
  const pem = options.anchorPrivateKey !== undefined && options.anchorPrivateKey.length > 0 ? options.anchorPrivateKey : undefined;
  const privateKey = pem === undefined ? undefined : parseAnchorPrivateKey(pem);
  if (pem !== undefined && privateKey === undefined) {
    throw new Error('回放锚点 Ed25519 私钥无效（需要 PKCS8 PEM，且算法必须为 Ed25519）');
  }
  if (anchorKey !== undefined && privateKey !== undefined) {
    throw new Error('不能同时配置 HMAC 锚点密钥与 Ed25519 锚点私钥');
  }
  const previousKey = options.previousAnchorKey !== undefined && options.previousAnchorKey.length > 0
    ? options.previousAnchorKey
    : undefined;
  const previousPem = options.previousAnchorPrivateKey !== undefined && options.previousAnchorPrivateKey.length > 0
    ? options.previousAnchorPrivateKey
    : undefined;
  const previousPrivate = previousPem === undefined ? undefined : parseAnchorPrivateKey(previousPem);
  if (previousPem !== undefined && previousPrivate === undefined) {
    throw new Error('上一把回放锚点 Ed25519 私钥无效（需要 PKCS8 PEM，且算法必须为 Ed25519）');
  }
  const previousPublicPem = previousPrivate === undefined ? undefined : anchorPublicPemOf(previousPrivate);
  const publicPem = privateKey === undefined ? undefined : anchorPublicPemOf(privateKey);
  const signatureAlg = privateKey === undefined ? undefined : 'ed25519' as const;
  const hasPrevious = previousKey !== undefined || previousPublicPem !== undefined;
  const nowIso = (): string => options.now?.() ?? new Date().toISOString();
  const windowCache: { startedAtMs?: number } = {};
  const windowOf = () => previousKeyWindow(options.rotationStateFile, nowIso(), options.previousAnchorKeyTtlMs, windowCache);
  return {
    ...(anchorKey === undefined ? {} : { anchorKey }),
    ...(signatureAlg === undefined ? {} : { signatureAlg }),
    ...(previousKey === undefined ? {} : { previousAnchorKey: previousKey }),
    ...(previousPublicPem === undefined ? {} : { previousAnchorPublicKey: previousPublicPem }),
    read(file: string) {
      if (!hasPrevious) return readReplayAnchors(file, anchorKey, publicPem);
      const win = windowOf();
      const all = readReplayAnchors(file);
      const hasCutover = chainHasCurrentKeyAnchor(all.anchors, anchorKey, publicPem);
      const usePrev = hasCutover || !win.expired;
      const state = readReplayAnchors(
        file, anchorKey, publicPem, usePrev ? previousKey : undefined, usePrev ? previousPublicPem : undefined,
        hasCutover ? {} : { previousKeyMaxAtMs: win.startedAtMs },
      );
      return { ...state, ...(!usePrev ? { previousKeyExpired: true } : {}) };
    },
    // Archive index and offline archive audits follow pure chain-cutover rules (anchorsChained checks cutover index
    // and anchor.at <= cutover at); wall-clock TTL gates live chain reads in read() only (ADR-035).
    helperOptions() {
      return {
        ...(anchorKey === undefined ? {} : { anchorKey }),
        ...(publicPem === undefined ? {} : { anchorPublicKey: publicPem }),
        ...(previousKey !== undefined ? { previousAnchorKey: previousKey } : {}),
        ...(previousPublicPem !== undefined ? { previousAnchorPublicKey: previousPublicPem } : {}),
      };
    },
    summaryFlags() {
      return {
        ...(anchorKey === undefined ? {} : { hmac: true as const }),
        ...(privateKey === undefined ? {} : { ed25519: true as const }),
      };
    },
    seal(base) {
      const full: Omit<ReplayAnchorRecord, 'hash' | 'signature'> = signatureAlg === undefined
        ? base
        : { ...base, signatureAlg };
      const hash = anchorDigest(full);
      const signature = privateKey !== undefined
        ? signAnchorHash(hash, privateKey)
        : anchorKey !== undefined ? anchorSignature(hash, anchorKey) : undefined;
      return { ...full, hash, ...(signature === undefined ? {} : { signature }) };
    },
  };
}
