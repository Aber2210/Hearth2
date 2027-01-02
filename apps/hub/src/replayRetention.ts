// Replay archive retention (WU-136): keeps only the newest N archive segments, appends a hash-chained
// `prune` anchor recording the removed filenames, then deletes those files best-effort. Active frames keep
// their existing chain seed (see activeSeedOf), so a prune anchor never invalidates live frames.

import { appendFileSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import {
  REPLAY_CHAIN_GENESIS, archivesPrunedByAnchors, parseReplayArchiveIndex, type ReplayAnchorRecord,
} from './replayChain.ts';
import type { ReplayAnchorAuth } from './replayAnchorAuth.ts';
import { refreshReplayArchiveIndex } from './replayArchiveIndex.ts';

export interface ReplayRetentionArchive {
  file: string;
  bytes: number;
}

export interface ReplayRetentionOptions {
  dir: string;
  anchorPath: string;
  auth: ReplayAnchorAuth;
  now: () => string;
  /** Keep at most this many newest anchored archives; 0/undefined/invalid disables count pruning. */
  retainCount?: number;
  /** Prune anchored archives whose archive anchor `at` is this old relative to now; 0/undefined/invalid disables. */
  retainAgeMs?: number;
  /** Cap the total bytes of remaining archives, evicting oldest first (the newest is always kept); 0/undefined/invalid disables. */
  retainMaxBytes?: number;
  /** Archive entries known to the caller, oldest first; pruned entries are spliced out in place. */
  archives: ReplayRetentionArchive[];
  /** Hash of the last active frame when the prune anchor is written. */
  oldHead: string;
  /** Active frames in memory when the prune anchor is written. */
  keptFrames: number;
}

export interface ReplayRetentionResult {
  pruned: string[];
  /** Hash of the prune anchor appended for this cleanup, when anything was pruned. */
  anchorHash?: string;
}

const positiveFloor = (value: number | undefined): number =>
  value !== undefined && Number.isFinite(value) && value > 0 ? Math.max(1, Math.floor(value)) : 0;

/** Only a positive finite count enables retention; fractional counts are floored, everything else disables. */
export const normalizeArchiveRetainCount = (value: number | undefined): number => positiveFloor(value);
/** Only a positive finite age in ms expires archives; fractional ms are floored, everything else disables. */
export const normalizeArchiveRetainAgeMs = (value: number | undefined): number => positiveFloor(value);
/** Only a positive finite byte budget evicts archives; fractional bytes are floored, everything else disables. */
export const normalizeArchiveRetainMaxBytes = (value: number | undefined): number => positiveFloor(value);

/** Remove archive files already covered by a prune anchor (leftovers from an interrupted cleanup). */
export const removePrunedArchiveFiles = (dir: string, anchors: readonly ReplayAnchorRecord[]): void => {
  for (const file of archivesPrunedByAnchors(anchors)) {
    try {
      unlinkSync(join(dir, file));
    } catch {
      // Already gone or undeletable: nothing more to do here.
    }
  }
};

/**
 * Prune oldest anchored archives beyond `retainCount`: append one `prune` anchor (signed when a key is
 * configured), then remove the files and refresh the archive index. Invalid anchors or unanchored files
 * are left untouched for the audit to report.
 */
export function pruneArchivesToRetain(options: ReplayRetentionOptions): ReplayRetentionResult {
  const retain = normalizeArchiveRetainCount(options.retainCount);
  const retainAgeMs = normalizeArchiveRetainAgeMs(options.retainAgeMs);
  const retainMaxBytes = normalizeArchiveRetainMaxBytes(options.retainMaxBytes);
  if (retain <= 0 && retainAgeMs <= 0 && retainMaxBytes <= 0) return { pruned: [] };
  const state = options.auth.read(options.anchorPath);
  if (!state.valid) return { pruned: [] };
  const archived = new Map<string, ReplayAnchorRecord>();
  for (const anchor of state.anchors) {
    if (anchor.reason === 'archive' && anchor.archive !== undefined) archived.set(anchor.archive, anchor);
  }
  const alreadyPruned = archivesPrunedByAnchors(state.anchors);
  const candidates: { file: string; index: number; bytes: number; atMs?: number }[] = [];
  for (const entry of options.archives) {
    const index = parseReplayArchiveIndex(entry.file);
    const anchor = archived.get(entry.file);
    if (index === undefined || anchor === undefined || alreadyPruned.has(entry.file)) continue;
    const atMs = Date.parse(anchor.at);
    candidates.push({
      file: entry.file, index,
      bytes: Number.isFinite(entry.bytes) && entry.bytes >= 0 ? Math.floor(entry.bytes) : 0,
      ...(Number.isFinite(atMs) ? { atMs } : {}),
    });
  }
  if (candidates.length === 0) return { pruned: [] };
  candidates.sort((left, right) => left.index - right.index);
  const marked = new Set<string>();
  if (retain > 0 && candidates.length > retain) {
    for (const entry of candidates.slice(0, candidates.length - retain)) marked.add(entry.file);
  }
  const nowIso = options.now();
  const nowMs = Date.parse(nowIso);
  if (retainAgeMs > 0 && Number.isFinite(nowMs)) {
    for (const entry of candidates) {
      if (entry.atMs !== undefined && nowMs - entry.atMs >= retainAgeMs) marked.add(entry.file);
    }
  }
  if (retainMaxBytes > 0) {
    const alive = candidates.filter((entry) => !marked.has(entry.file));
    let total = alive.reduce((sum, entry) => sum + entry.bytes, 0);
    for (let index = 0; index < alive.length - 1 && total > retainMaxBytes; index += 1) {
      const entry = alive[index];
      if (entry === undefined) continue;
      marked.add(entry.file);
      total -= entry.bytes;
    }
  }
  const removed = candidates.filter((entry) => marked.has(entry.file)).map((entry) => entry.file);
  if (removed.length === 0) return { pruned: [] };
  const base: Omit<ReplayAnchorRecord, 'hash' | 'signature' | 'signatureAlg'> = {
    at: nowIso,
    reason: 'prune',
    pruned: removed,
    oldHead: options.oldHead,
    removedFrames: 0,
    keptFrames: options.keptFrames,
    removedRuns: 0,
    prev: state.anchors.at(-1)?.hash ?? REPLAY_CHAIN_GENESIS,
  };
  const anchor = options.auth.seal(base);
  const hash = anchor.hash;
  try {
    appendFileSync(options.anchorPath, `${JSON.stringify(anchor)}\n`);
  } catch {
    return { pruned: [] };
  }
  const removedSet = new Set(removed);
  for (const file of removed) {
    try {
      unlinkSync(join(options.dir, file));
    } catch {
      // Best effort: a leftover pruned file is removed on the next startup scan.
    }
  }
  for (let index = options.archives.length - 1; index >= 0; index -= 1) {
    const entry = options.archives[index];
    if (entry !== undefined && removedSet.has(entry.file)) options.archives.splice(index, 1);
  }
  refreshReplayArchiveIndex(options.dir, {
    ...options.auth.helperOptions(),
    now: options.now,
  });
  return { pruned: removed, anchorHash: hash };
}
