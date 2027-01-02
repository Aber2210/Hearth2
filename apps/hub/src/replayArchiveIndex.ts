// Replay archive index (WU-131): a small JSON catalogue of rolled archive segments built from
// replay-anchors.jsonl and replay-archive-*.jsonl[.gz]; refreshed by the hub and rebuildable offline.

import { readdirSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ReplayFrameSchema, type ReplayFrame } from '@hearth/protocol';
import {
  REPLAY_ANCHORS_FILE, archivesPrunedByAnchors, parseReplayArchiveIndex, pruneAnchorProblems, readArchiveText, readReplayAnchors,
  verifyRun, type ReplayAnchorRecord,
} from './replayChain.ts';

export const REPLAY_ARCHIVE_INDEX_FILE = 'replay-archive-index.json';

export interface ReplayArchiveIndexRun {
  runId: string;
  frames: number;
  startedAt: string;
  endedAt: string;
  durationS: number;
  ok: boolean;
}

export interface ReplayArchiveIndexEntry {
  file: string;
  index: number;
  compressed: boolean;
  bytes: number;
  anchor?: string;
  ok: boolean;
  frames: number;
  ignoredLines: number;
  startedAt?: string;
  endedAt?: string;
  missing?: boolean;
  runs: ReplayArchiveIndexRun[];
}

export interface ReplayArchiveIndex {
  format: 1;
  generatedAt: string;
  anchorsValid: boolean;
  /** Hash of the latest archive anchor, when any archive anchor exists. */
  head?: string;
  archives: ReplayArchiveIndexEntry[];
  runs: number;
  frames: number;
}

export interface ReplayArchiveIndexOptions {
  anchorKey?: string;
  /** Optional Ed25519 SPKI PEM public key for verifying Ed25519-signed anchors (WU-140). */
  anchorPublicKey?: string;
  /** HMAC key used before a rotation; anchors it signed stay verifiable (WU-278). */
  previousAnchorKey?: string;
  /** Ed25519 SPKI PEM public key used before a rotation (WU-278). */
  previousAnchorPublicKey?: string;
  /** Optional upper bound (ms) on anchor.at accepted under a previous key (WU-285). */
  previousAnchorKeyMaxAtMs?: number;
  now?: () => string;
}

const runOrder = (runId: string): number => {
  const match = /^run-(\d+)$/.exec(runId);
  return match ? Number(match[1]) : Number.MAX_SAFE_INTEGER;
};

const parseArchiveFrames = (file: string): { byRun: Map<string, ReplayFrame[]>; ignored: number } => {
  const byRun = new Map<string, ReplayFrame[]>();
  let ignored = 0;
  for (const line of readArchiveText(file).split('\n')) {
    if (line.trim().length === 0) continue;
    let raw: unknown;
    try {
      raw = JSON.parse(line);
    } catch {
      ignored += 1;
      continue;
    }
    const parsed = ReplayFrameSchema.safeParse(raw);
    if (!parsed.success) {
      ignored += 1;
      continue;
    }
    const frame = parsed.data;
    const list = byRun.get(frame.runId);
    if (!list) byRun.set(frame.runId, [frame]);
    else if (frame.t >= (list.at(-1)?.t ?? 0)) list.push(frame);
    else ignored += 1;
  }
  return { byRun, ignored };
};

/** Build the archive catalogue from anchors and archive files on disk (pure read, deterministic with `now`). */
export function buildReplayArchiveIndex(dir: string, options: ReplayArchiveIndexOptions = {}): ReplayArchiveIndex {
  const key = options.anchorKey !== undefined && options.anchorKey.length > 0 ? options.anchorKey : undefined;
  const publicKey = options.anchorPublicKey !== undefined && options.anchorPublicKey.length > 0
    ? options.anchorPublicKey
    : undefined;
  const previousKey = options.previousAnchorKey !== undefined && options.previousAnchorKey.length > 0 ? options.previousAnchorKey : undefined;
  const previousPublicKey = options.previousAnchorPublicKey !== undefined && options.previousAnchorPublicKey.length > 0
    ? options.previousAnchorPublicKey
    : undefined;
  const anchorState = readReplayAnchors(
    join(dir, REPLAY_ANCHORS_FILE), key, publicKey, previousKey, previousPublicKey,
    { ...(options.previousAnchorKeyMaxAtMs === undefined ? {} : { previousKeyMaxAtMs: options.previousAnchorKeyMaxAtMs }) },
  );
  const anchorsValid = anchorState.valid
    && !(key === undefined && publicKey === undefined && previousKey === undefined && previousPublicKey === undefined && anchorState.signed > 0)
    && pruneAnchorProblems(anchorState.anchors).length === 0;
  const prunedArchives = archivesPrunedByAnchors(anchorState.anchors);
  const archiveAnchors = new Map<string, ReplayAnchorRecord>();
  let archiveHead: string | undefined;
  for (const anchor of anchorState.anchors) {
    if (anchor.reason !== 'archive' || anchor.archive === undefined) continue;
    archiveAnchors.set(anchor.archive, anchor);
    archiveHead = anchor.hash;
  }
  let files: string[] = [];
  try {
    files = readdirSync(dir).filter((name) => parseReplayArchiveIndex(name) !== undefined && !prunedArchives.has(name));
  } catch {
    // Missing directory: empty index.
  }
  const indexOf = (name: string): number => parseReplayArchiveIndex(name) ?? Number.MAX_SAFE_INTEGER;
  files.sort((left, right) => indexOf(left) - indexOf(right));
  const archives: ReplayArchiveIndexEntry[] = [];
  for (const file of files) {
    const index = parseReplayArchiveIndex(file) ?? 0;
    const compressed = file.endsWith('.gz');
    let bytes = 0;
    try {
      bytes = statSync(join(dir, file)).size;
    } catch {
      // Keep zero bytes when the file vanished between listing and stat.
    }
    const anchor = archiveAnchors.get(file);
    if (anchor === undefined) {
      archives.push({ file, index, compressed, bytes, ok: false, frames: 0, ignoredLines: 0, runs: [] });
      continue;
    }
    let parsed: { byRun: Map<string, ReplayFrame[]>; ignored: number };
    try {
      parsed = parseArchiveFrames(join(dir, file));
    } catch {
      archives.push({ file, index, compressed, bytes, anchor: anchor.hash, ok: false, frames: 0, ignoredLines: 0, runs: [] });
      continue;
    }
    const runs: ReplayArchiveIndexRun[] = [];
    let frames = 0;
    const runIds = [...parsed.byRun.keys()].sort((left, right) => runOrder(left) - runOrder(right) || left.localeCompare(right));
    for (const runId of runIds) {
      const list = parsed.byRun.get(runId);
      const first = list?.[0];
      const last = list?.at(-1);
      if (list === undefined || first === undefined || last === undefined) continue;
      const verified = verifyRun(runId, list, anchor.hash);
      frames += list.length;
      runs.push({ runId, frames: list.length, startedAt: first.at, endedAt: last.at, durationS: last.t, ok: verified.ok });
    }
    const lastRun = runs.at(-1);
    archives.push({
      file, index, compressed, bytes, anchor: anchor.hash,
      ok: anchorsValid && parsed.ignored === 0 && runs.every((run) => run.ok),
      frames, ignoredLines: parsed.ignored,
      ...(runs[0] === undefined || lastRun === undefined ? {} : { startedAt: runs[0].startedAt, endedAt: lastRun.endedAt }),
      runs,
    });
  }
  for (const [file, anchor] of archiveAnchors) {
    if (files.includes(file) || prunedArchives.has(file)) continue;
    archives.push({
      file, index: parseReplayArchiveIndex(file) ?? 0, compressed: file.endsWith('.gz'), bytes: 0,
      anchor: anchor.hash, ok: false, frames: 0, ignoredLines: 0, missing: true, runs: [],
    });
  }
  archives.sort((left, right) => left.index - right.index || left.file.localeCompare(right.file));
  const generatedAt = (options.now ?? (() => new Date().toISOString()))();
  return {
    format: 1, generatedAt, anchorsValid,
    ...(archiveHead === undefined ? {} : { head: archiveHead }),
    archives,
    runs: archives.reduce((sum, item) => sum + item.runs.length, 0),
    frames: archives.reduce((sum, item) => sum + item.frames, 0),
  };
}

/** Atomically write the archive index (temp file + rename) to `<dir>/replay-archive-index.json` or `file`. */
export function writeReplayArchiveIndex(
  dir: string,
  options: ReplayArchiveIndexOptions & { file?: string } = {},
): ReplayArchiveIndex {
  const index = buildReplayArchiveIndex(dir, options);
  const path = options.file ?? join(dir, REPLAY_ARCHIVE_INDEX_FILE);
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(index, null, 2)}\n`, 'utf8');
  renameSync(tmp, path);
  return index;
}

/** Best-effort index refresh for the hub; a read/write failure never blocks replay logging. */
export function refreshReplayArchiveIndex(dir: string, options: ReplayArchiveIndexOptions = {}): boolean {
  try {
    writeReplayArchiveIndex(dir, options);
    return true;
  } catch {
    return false;
  }
}
