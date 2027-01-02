// Frame selection for the replay cap, shared by trimming and by the memory bound (WU-278, CA4):
// - trimming keeps the newest frames that fit a byte budget;
// - while the disk refuses writes, frames that never reached the file are dropped oldest run first and the
//   recording run last, down to what is on disk: a run keeps its start so its chain stays verifiable, and later
//   frames chain from the last frame on disk.

import type { ReplayFrame } from '@hearth/protocol';

export interface UnwrittenFramesInput {
  framesByRun: ReadonlyMap<string, ReplayFrame[]>;
  /** Frames per run that are on disk; a run without an entry has none on disk. */
  onDisk: ReadonlyMap<string, number>;
  /** The run being recorded; it is cut last and keeps its entry even when it loses every frame. */
  activeRunId: string | undefined;
  /** Chain heads, rewritten for runs that lost frames. */
  heads: Map<string, string>;
  /** Seed for a run that lost every frame. */
  seed: string;
  sizeOf: (frame: ReplayFrame) => number;
}

export interface UnwrittenFramesOutcome {
  dropped: number;
  unwrittenBytes: number;
  /** Runs that lost every frame. */
  emptied: string[];
}

/** Drop unwritten frames until what is left unwritten fits `budgetBytes`; report what is still unwritten. */
export function dropUnwrittenFrames(input: UnwrittenFramesInput, budgetBytes: number): UnwrittenFramesOutcome {
  const pending: Array<{ runId: string; frames: ReplayFrame[]; keep: number; bytes: number; at: number }> = [];
  for (const [runId, frames] of input.framesByRun) {
    const keep = Math.min(input.onDisk.get(runId) ?? 0, frames.length);
    if (frames.length <= keep) continue;
    let bytes = 0;
    for (const frame of frames.slice(keep)) bytes += input.sizeOf(frame);
    const at = Date.parse(frames[keep]?.at ?? '');
    pending.push({ runId, frames, keep, bytes, at: Number.isFinite(at) ? at : 0 });
  }
  const recordingLast = (runId: string): number => (runId === input.activeRunId ? 1 : 0);
  pending.sort((left, right) => recordingLast(left.runId) - recordingLast(right.runId) || left.at - right.at);
  let unwrittenBytes = pending.reduce((sum, entry) => sum + entry.bytes, 0);
  let dropped = 0;
  const emptied: string[] = [];
  for (const entry of pending) {
    if (unwrittenBytes <= budgetBytes) break;
    dropped += entry.frames.length - entry.keep;
    entry.frames.splice(entry.keep);
    unwrittenBytes -= entry.bytes;
    if (entry.keep === 0) emptied.push(entry.runId);
    else input.heads.set(entry.runId, entry.frames[entry.keep - 1]?.hash ?? input.seed);
  }
  return { dropped, unwrittenBytes, emptied };
}

/** The newest frames that fit `targetBytes`, grouped by run in order; the newest frame is always kept. */
export function newestFramesWithin(
  framesByRun: ReadonlyMap<string, ReplayFrame[]>, targetBytes: number, sizeOf: (frame: ReplayFrame) => number,
): { kept: Map<string, ReplayFrame[]>; removed: number; keptFrames: number } {
  const flat: Array<{ runId: string; frame: ReplayFrame; bytes: number }> = [];
  for (const [runId, list] of framesByRun) for (const frame of list) flat.push({ runId, frame, bytes: sizeOf(frame) });
  const chosen: typeof flat = [];
  let total = 0;
  for (let index = flat.length - 1; index >= 0; index -= 1) {
    const item = flat[index];
    if (item === undefined) continue;
    if (chosen.length > 0 && total + item.bytes > targetBytes) break;
    chosen.push(item);
    total += item.bytes;
  }
  const kept = new Map<string, ReplayFrame[]>();
  for (let index = chosen.length - 1; index >= 0; index -= 1) {
    const item = chosen[index];
    if (item === undefined) continue;
    const list = kept.get(item.runId);
    if (list === undefined) kept.set(item.runId, [item.frame]);
    else list.push(item.frame);
  }
  return { kept, removed: flat.length - chosen.length, keptFrames: chosen.length };
}
