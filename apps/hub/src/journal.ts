// Append-only records on disk (F8-07, F9-03, F12-04, F12-07): who looked and what they did, and every change to an
// alert. Each line carries the hash of the line before it, so that one removed or rewritten in the middle breaks
// the chain. Retention can physically purge expired lines: that writes an anchor record to anchors.jsonl (itself a
// hash chain), re-chains the kept lines from the anchor hash, and `verify` starts from the latest anchor for the log.
// Writing never throws: a log must not take the home down.

import { mkdirSync, appendFileSync, readFileSync, existsSync, renameSync, truncateSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { AlertRecordSchema, type AlertRecord } from '@hearth/protocol';
import { commitAnchoredFileOrThrow, repairTornAnchorLine } from './replayCommit.ts';

export interface LogLine {
  at: string;
  kind: string;
  data: Record<string, unknown>;
  prev: string;
  hash: string;
}

export type LogName = 'audit' | 'alerts';

/** A purge boundary: records what was removed and seeds the re-chained kept lines. */
export interface AnchorRecord {
  at: string;
  name: LogName;
  cutoffAt: string;
  removed: number;
  kept: number;
  /** Hash of the last line in the log before this purge (for audit trail). */
  oldHead: string;
  prev: string;
  hash: string;
}

export interface PurgeOptions {
  /** ISO time written to the anchor; defaults to the journal clock. */
  at?: string;
  /** Keep a line even when it is older than the cutoff (its hash is kept as part of durable state). */
  keep?: (line: LogLine) => boolean;
}

export interface PurgeResult {
  name: LogName;
  cutoffAt: string;
  removed: number;
  kept: number;
  /** The anchor hash that seeds the re-chained kept lines; present only when something was removed. */
  anchorHash?: string;
}

export interface Journal {
  /** Record who did what; false when the line could not be written. */
  audit(action: string, detail: Record<string, unknown>): boolean;
  /** Record a change to an alert. */
  alert(record: AlertRecord): void;
  /** The latest state of every alert ever recorded (still present in the log). */
  alerts(): AlertRecord[];
  read(name: LogName): LogLine[];
  /** False once a line, an anchor, or the link between them has been removed or rewritten. */
  verify(name: LogName): boolean;
  /** Physically remove expired lines, write an anchor and re-chain the kept lines from the anchor hash. */
  purge(name: LogName, cutoffIso: string, options?: PurgeOptions): PurgeResult;
  anchors(name?: LogName): AnchorRecord[];
}

const GENESIS = '0'.repeat(64);

const digest = (line: Omit<LogLine, 'hash'>): string =>
  createHash('sha256').update(`${line.prev}\n${line.at}\n${line.kind}\n${JSON.stringify(line.data)}`).digest('hex');

const anchorDigest = (anchor: Omit<AnchorRecord, 'hash'>): string =>
  createHash('sha256')
    .update(`${anchor.prev}\n${anchor.at}\n${anchor.name}\n${anchor.cutoffAt}\n${anchor.removed}\n${anchor.kept}\n${anchor.oldHead}`)
    .digest('hex');

const parse = (text: string): LogLine | undefined => {
  try {
    const value = JSON.parse(text) as Partial<LogLine>;
    if (typeof value.at !== 'string' || typeof value.kind !== 'string' || typeof value.prev !== 'string' || typeof value.hash !== 'string' || value.data === undefined) {
      return undefined;
    }
    return { at: value.at, kind: value.kind, data: value.data, prev: value.prev, hash: value.hash };
  } catch {
    return undefined;
  }
};

const parseAnchor = (text: string): AnchorRecord | undefined => {
  try {
    const value = JSON.parse(text) as Partial<AnchorRecord>;
    if (
      typeof value.at !== 'string' || (value.name !== 'audit' && value.name !== 'alerts') ||
      typeof value.cutoffAt !== 'string' || typeof value.prev !== 'string' || typeof value.hash !== 'string' ||
      typeof value.oldHead !== 'string' ||
      typeof value.removed !== 'number' || !Number.isInteger(value.removed) || value.removed < 0 ||
      typeof value.kept !== 'number' || !Number.isInteger(value.kept) || value.kept < 0
    ) {
      return undefined;
    }
    return {
      at: value.at, name: value.name, cutoffAt: value.cutoffAt, removed: value.removed, kept: value.kept,
      oldHead: value.oldHead, prev: value.prev, hash: value.hash,
    };
  } catch {
    return undefined;
  }
};

export function createJournal(dir: string, clock: () => string = () => new Date().toISOString()): Journal {
  try {
    mkdirSync(dir, { recursive: true });
  } catch {
    // Read-only or missing disk: the journal then keeps nothing, and says so by verifying empty.
  }
  const file = (name: LogName): string => join(dir, `${name}.jsonl`);
  const anchorFile = join(dir, 'anchors.jsonl');

  const lines = (name: LogName): LogLine[] => {
    const path = file(name);
    if (!existsSync(path)) return [];
    return readFileSync(path, 'utf8').split('\n').filter((l) => l.trim().length > 0).map(parse).filter((l): l is LogLine => l !== undefined);
  };

  const readAnchors = (): { anchors: AnchorRecord[]; valid: boolean } => {
    if (!existsSync(anchorFile)) return { anchors: [], valid: true };
    try {
      const anchors: AnchorRecord[] = [];
      for (const text of readFileSync(anchorFile, 'utf8').split('\n')) {
        if (text.trim().length === 0) continue;
        const parsed = parseAnchor(text);
        if (!parsed) return { anchors, valid: false };
        anchors.push(parsed);
      }
      return { anchors, valid: true };
    } catch {
      return { anchors: [], valid: false };
    }
  };

  const anchorsChained = (anchors: readonly AnchorRecord[]): boolean => {
    let prev = GENESIS;
    for (const anchor of anchors) {
      if (anchor.prev !== prev || anchorDigest(anchor) !== anchor.hash) return false;
      prev = anchor.hash;
    }
    return true;
  };

  const latestAnchorFor = (anchors: readonly AnchorRecord[], name: LogName): AnchorRecord | undefined => {
    let found: AnchorRecord | undefined;
    for (const anchor of anchors) if (anchor.name === name) found = anchor;
    return found;
  };

  /** Hash of the last line written, per file: the next line is chained to it. */
  const last: Record<LogName, string> = { audit: GENESIS, alerts: GENESIS };
  /**
   * Finish or withdraw the purge a crash left between its anchor and its data (WU-282, K9). The temporary
   * file still being there completes the swap; otherwise the leading anchor is cut back, the log keeps its old
   * lines and the next retention run purges again. A half-written last anchor line is cut off first.
   */
  const recoverLeadingPurge = (): { outcome: 'clean' | 'rolled-forward' | 'withdrawn' | 'blocked'; torn: boolean; anchorHash?: string } => {
    const torn = repairTornAnchorLine(anchorFile);
    const state = readAnchors();
    const leading = state.anchors.at(-1);
    if (!state.valid || leading === undefined) return { outcome: 'clean', torn };
    const path = file(leading.name);
    const kept = lines(leading.name);
    const swapped = leading.kept === 0 ? kept.length === 0 : kept[0]?.prev === leading.hash;
    if (swapped) return { outcome: 'clean', torn };
    try {
      const tmpPath = `${path}.purge.tmp`;
      if (existsSync(tmpPath)) {
        renameSync(tmpPath, path);
        return { outcome: 'rolled-forward', torn, anchorHash: leading.hash };
      }
      const text = readFileSync(anchorFile, 'utf8');
      const lastLine = text.split('\n').at(-2) ?? '';
      truncateSync(anchorFile, Buffer.byteLength(text) - Buffer.byteLength(lastLine) - 1);
      return { outcome: 'withdrawn', torn, anchorHash: leading.hash };
    } catch {
      // The disk still refuses: the anchor keeps leading and verify keeps saying so.
      return { outcome: 'blocked', torn, anchorHash: leading.hash };
    }
  };
  const recovery = recoverLeadingPurge();
  const initialAnchors = readAnchors();
  const usableAnchors = initialAnchors.valid && anchorsChained(initialAnchors.anchors) ? initialAnchors.anchors : [];
  for (const name of ['audit', 'alerts'] as const) {
    last[name] = lines(name).at(-1)?.hash ?? latestAnchorFor(usableAnchors, name)?.hash ?? GENESIS;
  }

  const append = (name: LogName, kind: string, data: Record<string, unknown>): boolean => {
    try {
      const line = { at: clock(), kind, data, prev: last[name] };
      const hash = digest(line);
      appendFileSync(file(name), `${JSON.stringify({ ...line, hash })}\n`);
      last[name] = hash;
      return true;
    } catch {
      // Nothing more can be done about a log that will not write, but the caller can learn of it.
      return false;
    }
  };
  if (recovery.outcome !== 'clean' || recovery.torn) {
    append('audit', 'journal.recovered', { outcome: recovery.outcome, torn: recovery.torn, ...(recovery.anchorHash === undefined ? {} : { anchorHash: recovery.anchorHash }) });
  }

  return {
    audit(action, detail) {
      return append('audit', action, detail);
    },
    alert(record) {
      append('alerts', 'alert', record as unknown as Record<string, unknown>);
    },
    alerts() {
      const latest = new Map<string, AlertRecord>();
      for (const line of lines('alerts')) {
        const record = AlertRecordSchema.safeParse(line.data);
        if (record.success) latest.set(record.data.id, record.data);
      }
      return [...latest.values()];
    },
    read: lines,
    purge(name, cutoffIso, options = {}) {
      const cutoffMs = Date.parse(cutoffIso);
      if (!Number.isFinite(cutoffMs)) throw new Error('cutoffIso 必须是有效的 ISO 时间');
      const list = lines(name);
      const keptLines: LogLine[] = [];
      let removed = 0;
      for (const line of list) {
        const atMs = Date.parse(line.at);
        const expired = Number.isFinite(atMs) && atMs < cutoffMs;
        if (expired && !(options.keep?.(line) ?? false)) removed++;
        else keptLines.push(line);
      }
      if (removed === 0) return { name, cutoffAt: cutoffIso, removed: 0, kept: list.length };

      const anchorState = readAnchors();
      if (!anchorState.valid || !anchorsChained(anchorState.anchors)) {
        throw new Error('锚点文件已损坏，拒绝清除');
      }
      const oldHead = list.at(-1)?.hash ?? GENESIS;
      const anchorBase: Omit<AnchorRecord, 'hash'> = {
        at: options.at ?? clock(),
        name,
        cutoffAt: cutoffIso,
        removed,
        kept: keptLines.length,
        oldHead,
        prev: anchorState.anchors.at(-1)?.hash ?? GENESIS,
      };
      const anchor: AnchorRecord = { ...anchorBase, hash: anchorDigest(anchorBase) };

      // Re-chain the kept lines with the anchor hash as the new segment start.
      let prev = anchor.hash;
      const rechained: LogLine[] = keptLines.map((line) => {
        const base: Omit<LogLine, 'hash'> = { at: line.at, kind: line.kind, data: line.data, prev };
        const hash = digest(base);
        prev = hash;
        return { ...base, hash };
      });
      const path = file(name);
      const content = rechained.length === 0 ? '' : `${rechained.map((line) => JSON.stringify(line)).join('\n')}\n`;
      // A failed swap withdraws the anchor this purge appended (WU-278); the error still reaches the caller.
      commitAnchoredFileOrThrow({ anchorPath: anchorFile, anchor, tmpPath: `${path}.purge.tmp`, content, targetPath: path });
      last[name] = rechained.at(-1)?.hash ?? anchor.hash;
      return { name, cutoffAt: cutoffIso, removed, kept: keptLines.length, anchorHash: anchor.hash };
    },
    anchors(name) {
      const state = readAnchors();
      if (!state.valid) return [];
      const list = name === undefined ? state.anchors : state.anchors.filter((anchor) => anchor.name === name);
      return list.map((anchor) => ({ ...anchor }));
    },
    verify(name) {
      const anchorState = readAnchors();
      if (!anchorState.valid || !anchorsChained(anchorState.anchors)) return false;
      let prev = latestAnchorFor(anchorState.anchors, name)?.hash ?? GENESIS;
      for (const line of lines(name)) {
        if (line.prev !== prev || digest(line) !== line.hash) return false;
        prev = line.hash;
      }
      return true;
    },
  };
}
