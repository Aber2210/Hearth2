// Automatic dead-letter replay helper (WU-083): a bounded round picks dead letters still under their replay cap
// and calls the service's manual replay path with `auto: true` in the audit record. The caller owns the timer;
// the default is disabled, rounds never throw, and a declined round never exceeds the configured batch limit.

import type { NotifyDeadLetterView } from '@hearth/protocol';
import type { NotifyService } from './notifyTypes.ts';

export const MIN_AUTO_REPLAY_INTERVAL_MS = 50;
export const AUTO_REPLAY_BATCH_LIMIT = 10;

export interface AutoReplayRoundResult {
  attempted: number;
  delivered: number;
  failed: number;
  skipped: number;
}

export type AutoReplayService = Pick<NotifyService, 'deadLetters' | 'replayDeadLetter'>;

/** Missing/non-finite/<=0 disables auto replay (0); positive values are floored and clamped to >= 50 ms. */
export function normalizeAutoReplayIntervalMs(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value) || value <= 0) return 0;
  return Math.max(MIN_AUTO_REPLAY_INTERVAL_MS, Math.floor(value));
}

const isDue = (entry: NotifyDeadLetterView): boolean => entry.maxReplays > 0 && entry.replayCount < entry.maxReplays;

/** Try up to AUTO_REPLAY_BATCH_LIMIT due dead letters once; skipped/errored entries do not fail the round,
 * and a running drill leaves every entry alone. */
export async function runDeadLetterAutoReplayRound(service: AutoReplayService, drill = false): Promise<AutoReplayRoundResult> {
  const result: AutoReplayRoundResult = { attempted: 0, delivered: 0, failed: 0, skipped: 0 };
  if (drill) return result;
  let due: NotifyDeadLetterView[];
  try {
    due = service.deadLetters().filter(isDue).slice(0, AUTO_REPLAY_BATCH_LIMIT);
  } catch {
    return result;
  }
  for (const entry of due) {
    let outcome: boolean | undefined;
    try {
      outcome = await service.replayDeadLetter(entry.id, { auto: true });
    } catch {
      outcome = undefined;
    }
    if (outcome === undefined) {
      result.skipped += 1;
      continue;
    }
    result.attempted += 1;
    if (outcome) result.delivered += 1;
    else result.failed += 1;
  }
  return result;
}
