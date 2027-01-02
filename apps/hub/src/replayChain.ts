// Replay frame hash chain and rewrite anchors (WU-080 / WU-081): pure helpers shared by replay.ts.
// Frames carry prev/hash linked per run; trimming and retention purge append a hash-chained anchor record to
// replay-anchors.jsonl and re-chain kept frames from the new anchor hash, so normal rewrites stay verifiable
// while silent edits or deleted anchors are detected.
import { createHash, createHmac } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { gunzipSync, gzipSync } from 'node:zlib';
import type { ReplayAnchorSummary, ReplayFrame, ReplayVerifyRun } from '@hearth/protocol';
import { parseAnchorPublicKey, verifyAnchorHash } from './replaySigning.ts';

export const REPLAY_CHAIN_GENESIS = '0'.repeat(64);
export const REPLAY_ANCHORS_FILE = 'replay-anchors.jsonl';
export const REPLAY_ARCHIVE_PREFIX = 'replay-archive-';
export const REPLAY_ARCHIVE_SUFFIX = '.jsonl';

/** Archive segment filename for a 1-based rollover index, e.g. replay-archive-0001.jsonl or .jsonl.gz (WU-127/WU-130). */
export const archiveFileName = (index: number, compressed = false): string =>
  `${REPLAY_ARCHIVE_PREFIX}${String(index).padStart(4, '0')}${REPLAY_ARCHIVE_SUFFIX}${compressed ? '.gz' : ''}`;

/** Parse the rollover index from an archive filename (plain or gzip); undefined for any other name. */
export const parseReplayArchiveIndex = (name: string): number | undefined => {
  const match = /^replay-archive-(\d{4,})\.jsonl(\.gz)?$/.exec(name);
  return match ? Number(match[1]) : undefined;
};

/** Encode archive segment text as plain UTF-8 or gzip bytes (WU-130). */
export const encodeArchive = (content: string, compressed: boolean): Buffer =>
  compressed ? gzipSync(Buffer.from(content, 'utf8')) : Buffer.from(content, 'utf8');

/** Read archive segment text, decompressing gzip files by extension (WU-130). */
export const readArchiveText = (file: string): string =>
  file.endsWith('.gz') ? gunzipSync(readFileSync(file)).toString('utf8') : readFileSync(file, 'utf8');

export type FrameBase = Omit<ReplayFrame, 'prev' | 'hash'>;

export interface ReplayVerifyResult {
  ok: boolean;
  anchors: ReplayAnchorSummary;
  runs: ReplayVerifyRun[];
  /** Non-empty lines skipped while loading replay.jsonl (bad JSON/schema/order, WU-105). */
  ignoredLines: number;
}

export interface ReplayAnchorRecord {
  at: string;
  reason: 'trim' | 'purge' | 'archive' | 'prune';
  cutoffAt?: string;
  /** Archive segment filename when reason is 'archive' (WU-127); its frames are chained from this anchor's hash. */
  archive?: string;
  /** Archive filenames intentionally deleted by a 'prune' anchor (WU-136); ordered by archive index. */
  pruned?: string[];
  /** Hash of the last frame written before this rewrite (or the chain seed when none was hashed). */
  oldHead: string;
  removedFrames: number;
  keptFrames: number;
  removedRuns: number;
  prev: string;
  hash: string;
  /** Signature algorithm; absent means legacy HMAC-SHA256 (or unsigned) (WU-140). */
  signatureAlg?: 'ed25519';
  /** Signature hex: 64 chars HMAC-SHA256 (WU-116) or 128 chars Ed25519 over the hashed anchor (WU-140). */
  signature?: string;
}

export const stableStringify = (value: unknown): string => {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map((item) => stableStringify(item)).join(',')}]`;
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).filter((key) => record[key] !== undefined).sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${stableStringify(record[key])}`).join(',')}}`;
};

export const frameBase = (frame: ReplayFrame): FrameBase => ({
  at: frame.at,
  runId: frame.runId,
  drillId: frame.drillId,
  seed: frame.seed,
  seq: frame.seq,
  t: frame.t,
  mode: frame.mode,
  drill: frame.drill,
  doors: frame.doors,
  tracks: frame.tracks,
  alerts: frame.alerts,
  deliveries: frame.deliveries,
  ...(frame.notifyPolicy === undefined ? {} : { notifyPolicy: frame.notifyPolicy }),
});

export const frameDigest = (base: FrameBase, prev: string): string =>
  createHash('sha256').update(`${prev}\n${stableStringify(base)}`).digest('hex');

export const rechainRun = (frames: readonly ReplayFrame[], seed: string = REPLAY_CHAIN_GENESIS): ReplayFrame[] => {
  let prev = seed;
  return frames.map((frame) => {
    const base = frameBase(frame);
    const hash = frameDigest(base, prev);
    const next: ReplayFrame = { ...base, prev, hash };
    prev = hash;
    return next;
  });
};

export const verifyRun = (runId: string, list: readonly ReplayFrame[], seed: string = REPLAY_CHAIN_GENESIS): ReplayVerifyRun => {
  let expectedPrev = seed;
  let chainStarted = false;
  let hashed = 0;
  let legacy = 0;
  for (let index = 0; index < list.length; index++) {
    const frame = list[index];
    if (frame === undefined) continue;
    if (frame.hash === undefined) {
      if (frame.prev !== undefined || chainStarted) {
        return { runId, ok: false, frames: list.length, hashed, legacy, brokenAt: index, reason: 'missing_hash' };
      }
      legacy += 1;
      continue;
    }
    if (frame.prev === undefined || frame.prev !== (chainStarted ? expectedPrev : seed)) {
      return { runId, ok: false, frames: list.length, hashed, legacy, brokenAt: index, reason: 'broken_link' };
    }
    if (frameDigest(frameBase(frame), frame.prev) !== frame.hash) {
      return { runId, ok: false, frames: list.length, hashed, legacy, brokenAt: index, reason: 'bad_hash' };
    }
    chainStarted = true;
    expectedPrev = frame.hash;
    hashed += 1;
  }
  return { runId, ok: true, frames: list.length, hashed, legacy };
};

export const anchorDigest = (anchor: Omit<ReplayAnchorRecord, 'hash' | 'signature'>): string =>
  createHash('sha256')
    .update(
      `${anchor.prev}\n${anchor.at}\n${anchor.reason}\n${anchor.cutoffAt ?? ''}\n${anchor.oldHead}\n${anchor.removedFrames}\n${anchor.keptFrames}\n${anchor.removedRuns}`
      + (anchor.archive === undefined ? '' : `\n${anchor.archive}`)
      + (anchor.pruned === undefined ? '' : `\npruned:${anchor.pruned.join(',')}`)
      + (anchor.signatureAlg === undefined ? '' : `\nalg:${anchor.signatureAlg}`),
    )
    .digest('hex');

/** HMAC-SHA256 over an anchor's chain hash; commits to every field through `hash`. */
export const anchorSignature = (hash: string, key: string): string =>
  createHmac('sha256', key).update(hash).digest('hex');

/** Active-frame chain seed: the latest anchor that re-chained the active log (prune anchors only delete archives). */
export const activeSeedOf = (anchors: readonly ReplayAnchorRecord[]): string => {
  for (let index = anchors.length - 1; index >= 0; index -= 1) {
    const anchor = anchors[index];
    if (anchor !== undefined && anchor.reason !== 'prune') return anchor.hash;
  }
  return REPLAY_CHAIN_GENESIS;
};

/** Archive filenames covered by prune anchors (WU-136). */
export const archivesPrunedByAnchors = (anchors: readonly ReplayAnchorRecord[]): Set<string> => {
  const pruned = new Set<string>();
  for (const anchor of anchors) {
    if (anchor.reason !== 'prune' || anchor.pruned === undefined) continue;
    for (const file of anchor.pruned) pruned.add(file);
  }
  return pruned;
};

/** Semantic problems of prune anchors: each pruned archive needs an archive anchor and may be pruned only once. */
export const pruneAnchorProblems = (anchors: readonly ReplayAnchorRecord[]): string[] => {
  const archived = new Set<string>();
  for (const anchor of anchors) if (anchor.reason === 'archive' && anchor.archive !== undefined) archived.add(anchor.archive);
  const pruned = new Set<string>();
  const problems: string[] = [];
  for (const anchor of anchors) {
    if (anchor.reason !== 'prune' || anchor.pruned === undefined) continue;
    for (const file of anchor.pruned) {
      if (!archived.has(file)) problems.push(`清理锚点指向未知归档 ${file}`);
      else if (pruned.has(file)) problems.push(`归档被重复清理 ${file}`);
      pruned.add(file);
    }
  }
  return problems;
};

const isCount = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value) && value >= 0;

/** Parse one replay-anchors.jsonl line; returns undefined when malformed. */
export function parseReplayAnchor(text: string): ReplayAnchorRecord | undefined {
  try {
    const value = JSON.parse(text) as Partial<ReplayAnchorRecord>;
    const reasonOk = value.reason === 'trim' || value.reason === 'purge' || value.reason === 'archive' || value.reason === 'prune';
    const archiveOk = value.reason === 'archive'
      ? typeof value.archive === 'string' && parseReplayArchiveIndex(value.archive) !== undefined
      : value.archive === undefined;
    const rawPruned: unknown = value.pruned;
    const prunedOk = value.reason === 'prune'
      ? Array.isArray(rawPruned) && rawPruned.length > 0
        && rawPruned.every((item: unknown) => typeof item === 'string' && parseReplayArchiveIndex(item) !== undefined)
        && new Set(rawPruned as string[]).size === rawPruned.length
      : rawPruned === undefined;
    const algOk = value.signatureAlg === undefined || value.signatureAlg === 'ed25519';
    const signatureOk = value.signatureAlg === 'ed25519'
      ? typeof value.signature === 'string' && /^[0-9a-f]{128}$/.test(value.signature)
      : value.signature === undefined || (typeof value.signature === 'string' && /^[0-9a-f]{64}$/.test(value.signature));
    if (
      typeof value.at !== 'string' || !reasonOk || !archiveOk || !prunedOk || !algOk || !signatureOk
      || (value.reason === 'prune' && value.cutoffAt !== undefined)
      || (value.cutoffAt !== undefined && typeof value.cutoffAt !== 'string')
      || typeof value.oldHead !== 'string' || typeof value.prev !== 'string' || typeof value.hash !== 'string'
      || !isCount(value.removedFrames) || !isCount(value.keptFrames) || !isCount(value.removedRuns)
    ) {
      return undefined;
    }
    return {
      at: value.at,
      reason: value.reason as ReplayAnchorRecord['reason'],
      ...(value.cutoffAt === undefined ? {} : { cutoffAt: value.cutoffAt }),
      ...(value.archive === undefined ? {} : { archive: value.archive }),
      ...(rawPruned === undefined ? {} : { pruned: rawPruned as string[] }),
      oldHead: value.oldHead,
      removedFrames: value.removedFrames,
      keptFrames: value.keptFrames,
      removedRuns: value.removedRuns,
      prev: value.prev,
      hash: value.hash,
      ...(value.signatureAlg === undefined ? {} : { signatureAlg: value.signatureAlg }),
      ...(value.signature === undefined ? {} : { signature: value.signature }),
    };
  } catch {
    return undefined;
  }
}

type ParsedVerifyKey = NonNullable<ReturnType<typeof parseAnchorPublicKey>>;

const keysOfPem = (pem: string | undefined): ParsedVerifyKey[] => {
  if (pem === undefined) return [];
  const parsed = parseAnchorPublicKey(pem);
  return parsed === undefined ? [] : [parsed];
};

const verifyWithKeys = (
  anchor: ReplayAnchorRecord, hmacKeys: readonly string[], verifyKeys: readonly ParsedVerifyKey[],
): boolean => {
  const signature = anchor.signature;
  if (signature === undefined) return false;
  if (anchor.signatureAlg === 'ed25519') {
    return verifyKeys.some((verifyKey) => verifyAnchorHash(anchor.hash, signature, verifyKey));
  }
  return hmacKeys.some((candidate) => anchorSignature(anchor.hash, candidate) === signature);
};

/** True when at least one anchor in the chain carries a valid signature under the current (post-rotation) keys. */
export const chainHasCurrentKeyAnchor = (
  anchors: readonly ReplayAnchorRecord[], key?: string, publicKey?: string,
): boolean => {
  const hmac = key !== undefined ? [key] : [];
  const verify = keysOfPem(publicKey);
  return anchors.some((anchor) => verifyWithKeys(anchor, hmac, verify));
};

/** Optional hard cap on anchor.at (ms) accepted under a previous key (WU-285). */
export interface PreviousKeyVerifyOptions {
  previousKeyMaxAtMs?: number;
}

export const anchorsChained = (
  anchors: readonly ReplayAnchorRecord[],
  key?: string,
  publicKey?: string,
  previousKey?: string,
  previousPublicKey?: string,
  options: PreviousKeyVerifyOptions = {},
): boolean => {
  // Cutover binding (D6 / N-12, ADR-035): the first current-key-signed anchor marks rotation. Previous keys may only
  // verify anchors strictly before that index whose `at` is not later than the cutover `at` — never chain extensions
  // after rotation, across restarts, and never backdating/future-dating them past cutover.
  const curHmac = key !== undefined ? [key] : [];
  const prevHmac = previousKey !== undefined ? [previousKey] : [];
  const curVerify = keysOfPem(publicKey);
  const prevVerify = keysOfPem(previousPublicKey);
  const strict = key !== undefined || previousKey !== undefined || publicKey !== undefined || previousPublicKey !== undefined;
  const foundCutover = strict ? anchors.findIndex((anchor) => verifyWithKeys(anchor, curHmac, curVerify)) : -1;
  const cutoverIndex = foundCutover >= 0 ? foundCutover : undefined;
  const cutoverAtMs = cutoverIndex !== undefined ? Date.parse(anchors[cutoverIndex]?.at ?? '') : undefined;
  let prev = REPLAY_CHAIN_GENESIS;
  for (let i = 0; i < anchors.length; i++) {
    const anchor = anchors[i] as ReplayAnchorRecord;
    if (anchor.prev !== prev || anchorDigest(anchor) !== anchor.hash) return false;
    if (strict && !verifyWithKeys(anchor, curHmac, curVerify)) {
      if (!verifyWithKeys(anchor, prevHmac, prevVerify)) return false;
      const atMs = Date.parse(anchor.at);
      if (!Number.isFinite(atMs)) return false;
      if (cutoverIndex !== undefined) {
        if (i >= cutoverIndex) return false;
        if (cutoverAtMs !== undefined && Number.isFinite(cutoverAtMs) && atMs > cutoverAtMs) return false;
      }
      if (options.previousKeyMaxAtMs !== undefined && atMs > options.previousKeyMaxAtMs) return false;
    }
    prev = anchor.hash;
  }
  return true;
};

/**
 * Read and validate replay-anchors.jsonl; a missing file is valid and empty, any bad line or broken chain is invalid.
 * When `key` (HMAC) and/or `publicKey` (Ed25519 PEM) is given every anchor must carry a valid matching signature.
 * `previousKey` / `previousPublicKey` only vouch for pre-cutover anchors bounded by `anchor.at` (WU-278, WU-285).
 */
export function readReplayAnchors(
  file: string,
  key?: string,
  publicKey?: string,
  previousKey?: string,
  previousPublicKey?: string,
  options: PreviousKeyVerifyOptions = {},
): { anchors: ReplayAnchorRecord[]; valid: boolean; signed: number } {
  if (!existsSync(file)) return { anchors: [], valid: true, signed: 0 };
  try {
    const anchors: ReplayAnchorRecord[] = [];
    for (const text of readFileSync(file, 'utf8').split('\n')) {
      if (text.trim().length === 0) continue;
      const parsed = parseReplayAnchor(text);
      if (parsed === undefined) return { anchors, valid: false, signed: anchors.filter((anchor) => anchor.signature !== undefined).length };
      anchors.push(parsed);
    }
    const signed = anchors.filter((anchor) => anchor.signature !== undefined).length;
    if (publicKey !== undefined && parseAnchorPublicKey(publicKey) === undefined) return { anchors, valid: false, signed };
    if (previousPublicKey !== undefined && parseAnchorPublicKey(previousPublicKey) === undefined) return { anchors, valid: false, signed };
    return {
      anchors,
      valid: anchorsChained(anchors, key, publicKey, previousKey, previousPublicKey, options),
      signed,
    };
  } catch {
    return { anchors: [], valid: false, signed: 0 };
  }
}
