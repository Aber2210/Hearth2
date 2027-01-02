// Two-phase commit for a data file whose rewrite an anchor declares (WU-278, audit R1-AS-04 / K10): write the
// temporary file, append the anchor, then swap the data. A crash between the last two steps leaves an anchor that
// leads the data; on restart the swap is completed while the temporary file is still there, and the anchor is
// withdrawn once it is not. A step that fails withdraws the anchor at once, so the anchor file never leads the
// data while the hub keeps running. Every write is flushed to the disk before the next step starts (WU-282, K9).

import { closeSync, existsSync, fsyncSync, openSync, readFileSync, readdirSync, renameSync, statSync, truncateSync, unlinkSync, writeSync } from 'node:fs';
import { join } from 'node:path';
import { REPLAY_ANCHORS_FILE, type ReplayAnchorRecord } from './replayChain.ts';

export interface AnchoredCommit {
  anchorPath: string;
  /** Declares the rewrite; appended once the temporary file is complete. Only ever serialized. */
  anchor: object;
  tmpPath: string;
  content: string | Buffer;
  /** The data file once swapped. */
  targetPath: string;
  /** Steps that must follow the swap for the anchor to be true, such as resetting the active file after an archive. */
  tail?: () => void;
  /** True when the swap creates a new file; a failed `tail` then removes it again. */
  createsTarget?: boolean;
  /** Temporary files a failed `tail` may leave behind. */
  leftovers?: readonly string[];
}

/** `clean` when nothing was in flight; `blocked` when the disk still refuses and the anchor keeps leading. */
export type RecoveryOutcome = 'clean' | 'rolled-forward' | 'withdrawn' | 'blocked';

const removeQuietly = (path: string): void => {
  try {
    unlinkSync(path);
  } catch {
    // Already gone, or not ours to remove.
  }
};

/** Write a file and flush it before its name is switched: a rename that outruns its data loses it on power loss. */
const writeDurable = (path: string, content: string | Buffer): void => {
  const fd = openSync(path, 'w');
  try {
    if (typeof content === 'string') writeSync(fd, content);
    else writeSync(fd, content);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
};

const appendLineDurable = (path: string, line: string): void => {
  const fd = openSync(path, 'a');
  try {
    writeSync(fd, line);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
};

const flushFile = (path: string): void => {
  const fd = openSync(path, 'r');
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
};

/**
 * Cut a half-written last line off an anchor file; true when there was one. A crash in the middle of an
 * append leaves a line without its newline, and nothing after that append can have happened.
 */
export function repairTornAnchorLine(anchorPath: string): boolean {
  let text: string;
  try {
    text = readFileSync(anchorPath, 'utf8');
  } catch {
    return false;
  }
  if (text === '' || text.endsWith('\n')) return false;
  truncateSync(anchorPath, Buffer.byteLength(text.slice(0, text.lastIndexOf('\n') + 1)));
  return true;
}

/** Write `content` to `tmpPath` and rename it onto `targetPath`; throws when either step fails. */
export function swapFileContent(targetPath: string, tmpPath: string, content: string | Buffer): void {
  writeDurable(tmpPath, content);
  renameSync(tmpPath, targetPath);
  flushFile(targetPath);
}

/**
 * Run one anchored commit, rolling back on any failure. Returns whether the commit stands; when it does not,
 * everything the commit did is undone: the anchor file is cut back to its size before the append, a target the
 * swap created is removed and the temporary files are deleted.
 */
export function commitAnchoredFile(commit: AnchoredCommit): boolean {
  return commitOrRollback(commit) === undefined;
}

/** The same commit for callers that report the failure: rolls back, then rethrows the error that stopped it. */
export function commitAnchoredFileOrThrow(commit: AnchoredCommit): void {
  const failure = commitOrRollback(commit);
  if (failure !== undefined) throw failure;
}

function commitOrRollback(commit: AnchoredCommit): unknown {
  let anchorBytes: number | undefined;
  try {
    writeDurable(commit.tmpPath, commit.content);
    anchorBytes = existsSync(commit.anchorPath) ? statSync(commit.anchorPath).size : 0;
    appendLineDurable(commit.anchorPath, `${JSON.stringify(commit.anchor)}\n`);
    renameSync(commit.tmpPath, commit.targetPath);
    flushFile(commit.targetPath);
    commit.tail?.();
    return undefined;
  } catch (error) {
    // Trimming and purging replace a file that existed before; only an archive creates one to undo.
    if (commit.createsTarget === true && commit.tail !== undefined && !existsSync(commit.tmpPath)) removeQuietly(commit.targetPath);
    if (anchorBytes !== undefined) {
      try {
        truncateSync(commit.anchorPath, anchorBytes);
      } catch {
        // Nothing more can be done here; startup recovery still sees the anchor lead the data.
      }
    }
    for (const path of [commit.tmpPath, ...(commit.leftovers ?? [])]) removeQuietly(path);
    return error;
  }
}

/** `prev` of the first frame in the active file; undefined when the file is missing or empty, '' when unreadable. */
const activeHeadOf = (activePath: string): string | undefined => {
  try {
    if (!existsSync(activePath)) return undefined;
    for (const line of readFileSync(activePath, 'utf8').split('\n')) {
      if (line.trim() === '') continue;
      const prev = (JSON.parse(line) as { prev?: unknown }).prev;
      return typeof prev === 'string' ? prev : '';
    }
    return undefined;
  } catch {
    return '';
  }
};

/** Remove the last anchor from the file; the rest of the chain is untouched. */
const withdrawLeadingAnchor = (dir: string): RecoveryOutcome => {
  const anchorPath = join(dir, REPLAY_ANCHORS_FILE);
  const text = readFileSync(anchorPath, 'utf8');
  truncateSync(anchorPath, Buffer.byteLength(text.slice(0, text.trimEnd().lastIndexOf('\n') + 1), 'utf8'));
  return 'withdrawn';
};

/**
 * Complete or withdraw the one commit a crash can have left in flight, which is always the last anchor. Call
 * before the anchors are used as the chain seed and before the active file and archives are read.
 */
export function recoverLeadingAnchor(dir: string, anchors: readonly ReplayAnchorRecord[]): RecoveryOutcome {
  const last = anchors.at(-1);
  if (last === undefined) return 'clean';
  const activePath = join(dir, 'replay.jsonl');
  try {
    const activeHead = activeHeadOf(activePath);
    if (last.reason === 'archive') {
      if (last.archive === undefined) return 'clean';
      const segmentPath = join(dir, last.archive);
      if (!existsSync(segmentPath)) {
        if (!existsSync(`${segmentPath}.tmp`)) return withdrawLeadingAnchor(dir);
        renameSync(`${segmentPath}.tmp`, segmentPath);
      }
      // The segment is in place: the frames it holds must not stay in the active file as well.
      if (activeHead !== undefined && activeHead !== last.hash) swapFileContent(activePath, `${activePath}.archive.tmp`, '');
      return 'rolled-forward';
    }
    if (last.reason !== 'trim' && last.reason !== 'purge') return 'clean';
    // Empty means a purge that kept nothing; a head equal to the anchor means the new chain is already there.
    if (activeHead === undefined || activeHead === last.hash) return 'clean';
    const tmpPath = `${activePath}.${last.reason}.tmp`;
    if (!existsSync(tmpPath)) return withdrawLeadingAnchor(dir);
    renameSync(tmpPath, activePath);
    flushFile(activePath);
    return 'rolled-forward';
  } catch {
    // The disk still refuses: the anchor keeps leading and the next start tries again.
    return 'blocked';
  }
}

/** Temporary files a crash left behind. Safe once no commit is in flight, i.e. after `recoverLeadingAnchor`. */
export function removeReplayTempFiles(dir: string): void {
  try {
    for (const name of readdirSync(dir)) {
      if (/^replay-.*\.tmp$/.test(name)) removeQuietly(join(dir, name));
    }
  } catch {
    // Missing directory: nothing to clean.
  }
}
