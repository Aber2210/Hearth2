// Replay event log (F8-06): every state frame the hub publishes while a drill runs is appended to disk so any
// moment can be rebuilt. Each wrap or new drill starts a new run; lookup is a binary search over in-memory frames.

import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { Mode } from '@hearth/spec';
import {
  ReplayFrameSchema, type AlertRecord, type DrillStatus, type NotifyDelivery, type NotifyPolicy, type ReplayFrame, type ReplayRun,
  type ReplayVerifyRun, type TrackView,
} from '@hearth/protocol';
import {
  REPLAY_ANCHORS_FILE, REPLAY_CHAIN_GENESIS, activeSeedOf, archiveFileName, encodeArchive,
  frameDigest, parseReplayArchiveIndex, readArchiveText, rechainRun, verifyRun,
  type FrameBase, type ReplayAnchorRecord, type ReplayVerifyResult,
} from './replayChain.ts';
import { createReplayAnchorAuth } from './replayAnchorAuth.ts';
import type { ReplayPreviousKeyOptions } from './replayKeyRotation.ts';
import { commitAnchoredFile, recoverLeadingAnchor, removeReplayTempFiles, repairTornAnchorLine, swapFileContent, type RecoveryOutcome } from './replayCommit.ts';
import { auditReplayDir, type ReplayAuditReceipt } from './replayAudit.ts';
import { refreshReplayArchiveIndex } from './replayArchiveIndex.ts';
import { pruneArchivesToRetain, removePrunedArchiveFiles } from './replayRetention.ts';
import { dropUnwrittenFrames, newestFramesWithin } from './replayMemoryBound.ts';

export { REPLAY_CHAIN_GENESIS } from './replayChain.ts';
export type { ReplayVerifyResult } from './replayChain.ts';

export interface ReplayFrameInput {
  at: string;
  seq: number;
  t: number;
  mode: Mode;
  drill: DrillStatus | null;
  doors: readonly string[];
  tracks: readonly TrackView[];
  alerts?: readonly AlertRecord[];
  deliveries?: readonly NotifyDelivery[];
  notifyPolicy?: NotifyPolicy;
}

export const DEFAULT_REPLAY_MAX_BYTES = 64 * 1024 * 1024;
/** Fraction of the cap a trim cuts down to, so the next frames do not cross the cap again at once (WU-278). */
export const TRIM_LOW_WATER = 0.8;

export interface ReplayOptions extends ReplayPreviousKeyOptions {
  /** Maximum replay.jsonl size in bytes (default 64 MiB; 0 disables the cap). A single oversized frame may exceed it. */
  maxBytes?: number;
  now?: () => string;
  /** Told at start when a half-written anchor line was cut off, or a rewrite in flight was finished, withdrawn or left blocked (WU-282). */
  onRecovery?: (outcome: RecoveryOutcome, torn: boolean, anchorHash: string | undefined) => void;
  /** Optional shared secret: new rewrite anchors are HMAC-SHA256 signed and verification requires signatures (WU-116). */
  anchorKey?: string;
  /** Optional PKCS8 PEM Ed25519 private key: anchors are Ed25519 signed and verified with the derived public key (WU-140; exclusive with anchorKey). */
  anchorPrivateKey?: string;
  /** Roll the active replay.jsonl into replay-archive-NNNN.jsonl when a new run begins at least this many ms after the active segment's first frame (WU-127; default 0 disables). */
  archiveMaxAgeMs?: number;
  /** Write new archive segments as gzip replay-archive-NNNN.jsonl.gz (WU-130; default false keeps plain .jsonl). */
  archiveCompress?: boolean;
  /** Keep at most this many newest archive segments; older ones are pruned with a `prune` anchor (WU-136; default 0 disables). */
  archiveRetainCount?: number;
  /** Prune archives whose archive anchor is at least this many ms old (WU-137; default 0 disables). */
  archiveRetainAgeMs?: number;
  /** Evict oldest archives while their total bytes exceed this cap, keeping the newest (WU-137; default 0 disables). */
  archiveRetainMaxBytes?: number;
}

export interface ReplayArchiveInfo { file: string; bytes: number; }

export interface ReplayPurgeResult {
  removedFrames: number;
  keptFrames: number;
  removedRuns: number;
}

const cloneAlert = (alert: AlertRecord): AlertRecord => ({ ...alert, evidence: [...alert.evidence], modalities: [...alert.modalities], ...(alert.pos === undefined ? {} : { pos: [alert.pos[0], alert.pos[1]] }) });

export interface ReplayLog {
  /** The run currently being recorded, if any. */
  readonly runId: string | undefined;
  /** Start a new run for a drill (or a looping wrap) and return its id. */
  begin(drillId: string, seed: number, at: string): string;
  /** Append one state frame to the active run; ignored when no run is active. */
  record(input: ReplayFrameInput): void;
  /** Stop recording until the next `begin`. */
  end(): void;
  /** All runs that have at least one frame, oldest first. */
  runs(): ReplayRun[];
  /** The last frame at or before `t`; before the first frame, the first frame; undefined for an unknown run. */
  at(runId: string, t: number): ReplayFrame | undefined;
  /** Physically drop frames written before `cutoffIso` (and runs left empty) from memory and disk. */
  purgeBefore(cutoffIso: string): ReplayPurgeResult;
  /** Current replay.jsonl size in bytes (in-memory accounting, including frames not yet written when the disk rejects writes). */
  bytes(): number;
  /** Archived replay segments in the data directory, oldest first (WU-127). */
  archives(): ReplayArchiveInfo[];
  /** Audit active + archived replay files from disk using the configured anchor keys (WU-261). */ auditArchives(): ReplayAuditReceipt;
  /** Verify every in-memory frame's hash and link within its run (WU-080); legacy unhashed frames are counted, not verified. */
  verify(): ReplayVerifyResult;
}

export function createReplay(dir: string, options: ReplayOptions = {}): ReplayLog {
  try {
    mkdirSync(dir, { recursive: true });
  } catch {
    // Read-only or missing disk: the replay log then keeps frames in memory only.
  }
  const path = join(dir, 'replay.jsonl');
  const anchorPath = join(dir, REPLAY_ANCHORS_FILE);
  const now = options.now ?? (() => new Date().toISOString());
  const auth = createReplayAnchorAuth({ ...options, rotationStateFile: join(dir, 'replay-key-rotation.json') });
  // Finish or withdraw the rewrite a crash left between its anchor and its data before anything reads them (WU-278);
  // a half-written last anchor line is cut off first (WU-282); anything but a clean start is reported to the hub.
  const torn = repairTornAnchorLine(anchorPath);
  let initialAnchors = auth.read(anchorPath);
  const recovery: RecoveryOutcome = initialAnchors.valid ? recoverLeadingAnchor(dir, initialAnchors.anchors) : 'clean';
  if (recovery !== 'clean') initialAnchors = auth.read(anchorPath);
  if (torn || recovery !== 'clean') options.onRecovery?.(recovery, torn, initialAnchors.anchors.at(-1)?.hash);
  removeReplayTempFiles(dir);
  let chainSeed = initialAnchors.valid ? activeSeedOf(initialAnchors.anchors) : REPLAY_CHAIN_GENESIS;
  const framesByRun = new Map<string, ReplayFrame[]>();
  const heads = new Map<string, string>();
  // Frames per run that are on disk. While the disk refuses writes the rest live only in memory, capped at maxBytes.
  const onDisk = new Map<string, number>();
  let unwrittenBytes = 0;
  const frameBytes = new WeakMap<ReplayFrame, number>();
  let ignoredLines = 0;
  const configuredMax = options.maxBytes;
  const maxBytes = configuredMax !== undefined && Number.isFinite(configuredMax)
    ? Math.max(0, Math.floor(configuredMax))
    : DEFAULT_REPLAY_MAX_BYTES;
  const configuredAge = options.archiveMaxAgeMs;
  const archiveMaxAgeMs = configuredAge !== undefined && Number.isFinite(configuredAge) && configuredAge > 0
    ? Math.max(1, Math.floor(configuredAge))
    : 0;
  const archiveCompress = options.archiveCompress === true;
  const archives: ReplayArchiveInfo[] = [];
  let nextArchiveIndex = 1;
  let archivedMaxRun = 0;
  if (initialAnchors.valid) removePrunedArchiveFiles(dir, initialAnchors.anchors);
  try {
    for (const name of readdirSync(dir)) {
      const index = parseReplayArchiveIndex(name);
      if (index === undefined) continue;
      nextArchiveIndex = Math.max(nextArchiveIndex, index + 1);
      let bytes = 0;
      try {
        bytes = statSync(join(dir, name)).size;
      } catch {
        // Keep a zero size when the file disappears; the listing still reflects the segment name.
      }
      archives.push({ file: name, bytes });
      try {
        for (const match of readArchiveText(join(dir, name)).matchAll(/"runId"\s*:\s*"run-(\d+)"/g)) {
          archivedMaxRun = Math.max(archivedMaxRun, Number(match[1]));
        }
      } catch {
        // An unreadable archive still occupies its filename; the run counter simply ignores it here.
      }
    }
  } catch {
    // Missing directory: no archives to scan.
  }
  archives.sort((left, right) => (parseReplayArchiveIndex(left.file) ?? 0) - (parseReplayArchiveIndex(right.file) ?? 0));
  if (archives.length > 0) refreshReplayArchiveIndex(dir, { ...auth.helperOptions(), now });
  let fileBytes = 0;
  if (existsSync(path)) {
    try {
      const loadedText = readFileSync(path, 'utf8');
      fileBytes = Buffer.byteLength(loadedText, 'utf8');
      for (const text of loadedText.split('\n')) {
        if (text.trim().length === 0) continue;
        let raw: unknown;
        try {
          raw = JSON.parse(text);
        } catch {
          ignoredLines += 1;
          continue;
        }
        const parsed = ReplayFrameSchema.safeParse(raw);
        if (!parsed.success) {
          ignoredLines += 1;
          continue;
        }
        const frame = parsed.data;
        const list = framesByRun.get(frame.runId);
        if (!list) framesByRun.set(frame.runId, [frame]);
        else if (frame.t >= (list.at(-1)?.t ?? 0)) list.push(frame);
        else ignoredLines += 1;
      }
    } catch {
      // An unreadable file starts empty rather than taking the hub down.
    }
  }
  for (const [runId, list] of framesByRun) {
    heads.set(runId, list.at(-1)?.hash ?? chainSeed);
    onDisk.set(runId, list.length);
  }
  const minFrameAtMs = (): number | undefined => {
    let min: number | undefined;
    for (const list of framesByRun.values()) for (const frame of list) {
      const ms = Date.parse(frame.at);
      if (Number.isFinite(ms) && (min === undefined || ms < min)) min = ms;
    }
    return min;
  };
  let segmentStartMs = minFrameAtMs();
  const lastFrameHash = (): string => {
    let last: ReplayFrame | undefined;
    for (const list of framesByRun.values()) {
      const candidate = list.at(-1);
      if (candidate !== undefined) last = candidate;
    }
    return last?.hash ?? chainSeed;
  };
  const nextAnchor = (reason: ReplayAnchorRecord['reason'], cutoffAt: string | undefined, oldHead: string, removedFrames: number, keptFrames: number, removedRuns: number, archive?: string): ReplayAnchorRecord | undefined => {
    const state = auth.read(anchorPath);
    if (!state.valid) return undefined;
    return auth.seal({
      at: now(), reason, ...(cutoffAt === undefined ? {} : { cutoffAt }), ...(archive === undefined ? {} : { archive }), oldHead,
      removedFrames, keptFrames, removedRuns, prev: state.anchors.at(-1)?.hash ?? REPLAY_CHAIN_GENESIS,
    });
  };
  /** After a rewrite every frame of `frames` is on disk. */
  const markWritten = (frames: ReadonlyMap<string, ReplayFrame[]>): void => {
    onDisk.clear();
    for (const [runId, list] of frames) onDisk.set(runId, list.length);
    unwrittenBytes = 0;
  };
  const trimToMaxBytes = (): void => {
    if (maxBytes <= 0 || fileBytes <= maxBytes) return;
    // Cut below the cap so the next frames do not exceed it at once and rewrite the whole file every time.
    const targetBytes = Math.max(1, Math.floor(maxBytes * TRIM_LOW_WATER));
    const { kept: grouped, removed, keptFrames } = newestFramesWithin(
      framesByRun, targetBytes, (frame) => Buffer.byteLength(`${JSON.stringify(frame)}\n`, 'utf8'),
    );
    if (removed === 0) return;
    const removedRuns = Math.max(0, framesByRun.size - grouped.size);
    const anchor = nextAnchor('trim', undefined, lastFrameHash(), removed, keptFrames, removedRuns);
    if (anchor === undefined) return;
    const next = new Map<string, ReplayFrame[]>();
    for (const [runId, list] of grouped) next.set(runId, rechainRun(list, anchor.hash));
    const content = [...next.values()].flat().map((frame) => `${JSON.stringify(frame)}\n`).join('');
    if (!commitAnchoredFile({ anchorPath, anchor, tmpPath: `${path}.trim.tmp`, content, targetPath: path })) return;
    framesByRun.clear();
    for (const [runId, list] of next) {
      framesByRun.set(runId, list);
      heads.set(runId, list.at(-1)?.hash ?? anchor.hash);
    }
    chainSeed = anchor.hash;
    fileBytes = Buffer.byteLength(content, 'utf8');
    markWritten(next);
    ignoredLines = 0;
    segmentStartMs = minFrameAtMs();
  };
  const rollArchive = (): boolean => {
    const frameCount = [...framesByRun.values()].reduce((sum, list) => sum + list.length, 0);
    if (frameCount === 0) return false;
    const file = archiveFileName(nextArchiveIndex, archiveCompress);
    const anchor = nextAnchor('archive', undefined, lastFrameHash(), 0, frameCount, 0, file);
    if (anchor === undefined) return false;
    const rechained = new Map<string, ReplayFrame[]>();
    for (const [runId, list] of framesByRun) rechained.set(runId, rechainRun(list, anchor.hash));
    const content = [...rechained.values()].flat().map((frame) => `${JSON.stringify(frame)}\n`).join('');
    const payload = encodeArchive(content, archiveCompress);
    const emptyTmp = `${path}.archive.tmp`;
    const committed = commitAnchoredFile({
      anchorPath, anchor, tmpPath: join(dir, `${file}.tmp`), content: payload, targetPath: join(dir, file),
      createsTarget: true, leftovers: [emptyTmp],
      tail: () => swapFileContent(path, emptyTmp, ''),
    });
    if (!committed) return false;
    framesByRun.clear();
    heads.clear();
    onDisk.clear();
    unwrittenBytes = 0;
    chainSeed = anchor.hash;
    fileBytes = 0;
    ignoredLines = 0;
    nextArchiveIndex += 1;
    segmentStartMs = undefined;
    archives.push({ file, bytes: payload.byteLength });
    pruneArchives();
    refreshReplayArchiveIndex(dir, { ...auth.helperOptions(), now });
    return true;
  };
  let counter = archivedMaxRun;
  for (const runId of framesByRun.keys()) {
    const match = /^run-(\d+)$/.exec(runId);
    if (match) counter = Math.max(counter, Number(match[1]));
  }
  let active: { runId: string; drillId: string; seed: number } | undefined;
  /** The disk refused a frame: keep memory to one cap's worth by cutting what is not on disk (WU-278, CA4). */
  const boundUnwrittenMemory = (): void => {
    if (maxBytes <= 0 || unwrittenBytes <= maxBytes) return;
    const outcome = dropUnwrittenFrames({
      framesByRun, onDisk, activeRunId: active?.runId, heads, seed: chainSeed, sizeOf: (frame) => frameBytes.get(frame) ?? 0,
    }, maxBytes);
    unwrittenBytes = outcome.unwrittenBytes;
    for (const runId of outcome.emptied) {
      if (runId === active?.runId) heads.set(runId, chainSeed);
      else {
        framesByRun.delete(runId);
        heads.delete(runId);
      }
    }
  };
  trimToMaxBytes();
  const pruneArchives = (): void => { pruneArchivesToRetain({
    dir, anchorPath, auth, now, archives, oldHead: lastFrameHash(),
    retainCount: options.archiveRetainCount, retainAgeMs: options.archiveRetainAgeMs, retainMaxBytes: options.archiveRetainMaxBytes, keptFrames: [...framesByRun.values()].reduce((sum, list) => sum + list.length, 0),
  }); };
  pruneArchives();
  return {
    get runId() {
      return active?.runId;
    },
    begin(drillId, seed, at) {
      const atMs = Date.parse(at);
      if (
        archiveMaxAgeMs > 0 && framesByRun.size > 0 && segmentStartMs !== undefined
        && Number.isFinite(atMs) && atMs - segmentStartMs >= archiveMaxAgeMs
      ) {
        rollArchive();
      }
      if (framesByRun.size === 0) segmentStartMs = Number.isFinite(atMs) ? atMs : undefined;
      counter += 1;
      const runId = `run-${counter}`;
      framesByRun.set(runId, []);
      heads.set(runId, chainSeed);
      onDisk.set(runId, 0);
      active = { runId, drillId, seed };
      return runId;
    },
    record(input) {
      if (!active) return;
      const base: FrameBase = {
        at: input.at,
        runId: active.runId,
        drillId: active.drillId,
        seed: active.seed,
        seq: input.seq,
        t: input.t,
        mode: input.mode,
        drill: input.drill ? { ...input.drill } : null,
        doors: [...input.doors],
        tracks: input.tracks.map((track) => ({ ...track })),
        alerts: (input.alerts ?? []).map(cloneAlert),
        deliveries: (input.deliveries ?? []).map((delivery) => ({ ...delivery })),
        ...(input.notifyPolicy === undefined
          ? {}
          : { notifyPolicy: JSON.parse(JSON.stringify(input.notifyPolicy)) as NotifyPolicy }),
      };
      const prev = heads.get(active.runId) ?? chainSeed;
      const hash = frameDigest(base, prev);
      const frame: ReplayFrame = { ...base, prev, hash };
      heads.set(active.runId, hash);
      const list = framesByRun.get(active.runId);
      if (list) list.push(frame);
      else framesByRun.set(active.runId, [frame]);
      if (segmentStartMs === undefined) {
        const frameMs = Date.parse(input.at);
        if (Number.isFinite(frameMs)) segmentStartMs = frameMs;
      }
      const line = `${JSON.stringify(frame)}\n`;
      const bytes = Buffer.byteLength(line, 'utf8');
      frameBytes.set(frame, bytes);
      try {
        appendFileSync(path, line);
        fileBytes += bytes;
        onDisk.set(active.runId, (onDisk.get(active.runId) ?? 0) + 1);
        trimToMaxBytes();
      } catch {
        // Keep the frame in memory while the disk refuses it, but never more than one cap's worth (WU-278, CA4).
        unwrittenBytes += bytes;
        boundUnwrittenMemory();
      }
    },
    end() {
      active = undefined;
    },
    runs() {
      const out: ReplayRun[] = [];
      for (const [runId, list] of framesByRun) {
        const first = list[0];
        const last = list.at(-1);
        if (!first || !last) continue;
        out.push({
          runId,
          drillId: last.drillId,
          seed: last.seed,
          startedAt: first.at,
          endedAt: last.at,
          durationS: last.t,
          frames: list.length,
        });
      }
      return out;
    },
    at(runId, t) {
      const list = framesByRun.get(runId);
      if (!list || list.length === 0) return undefined;
      let lo = 0;
      let hi = list.length - 1;
      let found = 0;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        const frame = list[mid];
        if (frame && frame.t <= t) {
          found = mid;
          lo = mid + 1;
        } else {
          hi = mid - 1;
        }
      }
      return list[found];
    },
    purgeBefore(cutoffIso) {
      const cutoffMs = Date.parse(cutoffIso);
      if (!Number.isFinite(cutoffMs)) throw new Error('cutoffIso 必须是有效的 ISO 时间');
      const next = new Map<string, ReplayFrame[]>();
      let removedFrames = 0;
      let keptFrames = 0;
      let removedRuns = 0;
      for (const [runId, list] of framesByRun) {
        const kept: ReplayFrame[] = [];
        let removedHere = 0;
        for (const frame of list) {
          const atMs = Date.parse(frame.at);
          if (Number.isFinite(atMs) && atMs < cutoffMs) removedHere++;
          else kept.push(frame);
        }
        if (removedHere > 0) {
          removedFrames += removedHere;
          if (kept.length === 0) {
            removedRuns++;
            continue;
          }
        }
        keptFrames += kept.length;
        next.set(runId, kept);
      }
      if (removedFrames === 0) return { removedFrames: 0, keptFrames, removedRuns: 0 };
      const anchor = nextAnchor('purge', cutoffIso, lastFrameHash(), removedFrames, keptFrames, removedRuns);
      if (anchor === undefined) throw new Error('回放锚点文件已损坏，拒绝清除');
      const rechained = new Map<string, ReplayFrame[]>();
      for (const [runId, list] of next) rechained.set(runId, rechainRun(list, anchor.hash));
      const allKept = [...rechained.values()].flat();
      const content = allKept.length === 0 ? '' : `${allKept.map((frame) => JSON.stringify(frame)).join('\n')}\n`;
      const committed = commitAnchoredFile({ anchorPath, anchor, tmpPath: `${path}.purge.tmp`, content, targetPath: path });
      if (!committed) return { removedFrames: 0, keptFrames: [...framesByRun.values()].reduce((sum, list) => sum + list.length, 0), removedRuns: 0 };
      framesByRun.clear();
      for (const [runId, list] of rechained) {
        framesByRun.set(runId, list);
        heads.set(runId, list.at(-1)?.hash ?? anchor.hash);
      }
      chainSeed = anchor.hash;
      fileBytes = Buffer.byteLength(content, 'utf8');
      markWritten(rechained);
      ignoredLines = 0;
      segmentStartMs = minFrameAtMs();
      return { removedFrames, keptFrames, removedRuns };
    },
    bytes() {
      return fileBytes + unwrittenBytes;
    },
    archives() { return archives.map((entry) => ({ ...entry })); },
    auditArchives() { return auditReplayDir({ dir, ...auth.helperOptions(), now }); },
    verify() {
      const state = auth.read(anchorPath);
      if (!state.valid) {
        return {
          ok: false,
          anchors: {
            count: state.anchors.length, valid: false,
            ...(state.signed > 0 ? { signed: state.signed } : {}),
            ...auth.summaryFlags(),
          },
          runs: [], ignoredLines,
        };
      }
      const seed = activeSeedOf(state.anchors);
      const runs: ReplayVerifyRun[] = [];
      for (const [runId, list] of framesByRun) runs.push(verifyRun(runId, list, seed));
      const head = state.anchors.at(-1)?.hash;
      return {
        ok: runs.every((run) => run.ok),
        anchors: {
          count: state.anchors.length, valid: true,
          ...(head === undefined ? {} : { head }),
          ...(state.signed > 0 ? { signed: state.signed } : {}),
          ...auth.summaryFlags(),
        },
        runs,
        ignoredLines,
      };
    },
  };
}
