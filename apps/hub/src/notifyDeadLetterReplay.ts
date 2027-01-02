// Dead-letter replay (R1-AS-07 / ADR-035): the durable entry is never taken before delivery. It stays on disk
// until delivery succeeds (deliver removes it on success and rewrites it on final failure), so a process crash
// during delivery cannot lose the dead letter. An in-memory in-flight set prevents concurrent duplicate replays.

import type { NotifyDelivery } from '@hearth/protocol';
import type { Journal } from './journal.ts';
import { DEAD_LETTER_REPLAY_LIMIT_DETAIL, type DeadLetterStore, type NotifyDeadLetter } from './notifyDeadLetters.ts';
import type { NotifyTransport } from './notifyTypes.ts';

export interface DeadLetterReplayDeps {
  deadLetterStore: DeadLetterStore;
  inFlight: Set<string>;
  journal: Pick<Journal, 'audit'>;
  maxDeadLetterReplays: number;
  recordDelivery(delivery: NotifyDelivery): void;
  /** Pre-delivery guard (signature secret / SSRF allowlist); returns a failure detail when delivery must not run. */
  guardFailure(entry: NotifyDeadLetter): Promise<string | undefined>;
  transport(): NotifyTransport | undefined;
  /** Runs the real transport loop; owns durable removal on success and store rewrite on final failure. */
  deliver(entry: NotifyDeadLetter, transport: NotifyTransport, replayCount: number): Promise<boolean>;
}

export async function replayStoredDeadLetter(
  deps: DeadLetterReplayDeps,
  id: string,
  replayOptions?: { auto?: boolean; drill?: boolean },
): Promise<boolean | undefined> {
  const existing = deps.deadLetterStore.get(id);
  if (existing === undefined) return undefined;
  const auto = replayOptions?.auto === true ? { auto: true } : {};
  const used = existing.replayCount ?? 0;
  const blockedDetail = used >= deps.maxDeadLetterReplays
    ? DEAD_LETTER_REPLAY_LIMIT_DETAIL
    : replayOptions?.drill === true
      ? '演练中不重放死信'
      : deps.inFlight.has(id)
        ? '死信重放正在进行中'
        : undefined;
  if (blockedDetail !== undefined) {
    deps.journal.audit('notify.dead_letter_replay', {
      id, alertId: existing.base.alertId, channelId: existing.base.channelId,
      escalation: existing.base.escalation, replayCount: used, delivered: false, blocked: true, detail: blockedDetail, ...auto,
    });
    return false;
  }

  deps.inFlight.add(id);
  try {
    // Re-read from the store so we never remove a concurrent removal; entry stays persisted throughout await.
    const entry = deps.deadLetterStore.get(id) ?? existing;
    const replayCount = (entry.replayCount ?? 0) + 1;
    const baseAudit = {
      id, alertId: entry.base.alertId, channelId: entry.base.channelId, escalation: entry.base.escalation, replayCount, ...auto,
    };
    const failBeforeDelivery = (detail: string): false => {
      const failed: NotifyDelivery = { ...entry.base, outcome: 'failed', detail };
      deps.recordDelivery(failed);
      deps.deadLetterStore.put({ ...entry, replayCount, lastDelivery: failed });
      deps.journal.audit('notify.dead_letter_replay', { ...baseAudit, delivered: false, blocked: true, detail });
      return false;
    };

    const guardDetail = await deps.guardFailure(entry);
    if (guardDetail !== undefined) return failBeforeDelivery(guardDetail);
    const transport = deps.transport();
    if (transport === undefined) return failBeforeDelivery('未配置通道适配器');

    // deliver() removes on success and puts a fresh failed entry (with replayCount) on exhaustion — never taken early.
    const delivered = await deps.deliver(entry, transport, replayCount);
    deps.journal.audit('notify.dead_letter_replay', { ...baseAudit, delivered });
    return delivered;
  } catch (error) {
    // Unexpected throw outside deliver()'s own error handling: keep the persisted entry with its failure record.
    const detail = error instanceof Error ? error.message : String(error);
    const stillThere = deps.deadLetterStore.get(id);
    if (stillThere !== undefined) {
      const failed: NotifyDelivery = { ...stillThere.base, outcome: 'failed', detail };
      deps.recordDelivery(failed);
      deps.deadLetterStore.put({ ...stillThere, lastDelivery: failed });
    }
    deps.journal.audit('notify.dead_letter_replay', { id, delivered: false, blocked: true, detail, ...auto });
    return false;
  } finally {
    deps.inFlight.delete(id);
  }
}
