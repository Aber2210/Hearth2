// Retention policy store and purge (F12-07 / NFR-V4): configurable durations persisted through the audit journal;
// purgeExpired physically removes expired audit trail, closed alerts and replay frames, keeping durable state
// (policy, consent ledger, revoked tokens, active alerts) and writing anchors so the audit/alerts chains still verify.
import { DEFAULT_RETENTION, RetentionPolicy, retentionCutoffIso, type RetentionPolicyValue } from '@hearth/spec';
import { AlertRecordSchema, type AlertRecord } from '@hearth/protocol';
import type { Journal } from './journal.ts';
import type { ReplayLog, ReplayPurgeResult } from './replay.ts';

export interface RetentionStore {
  policy(): RetentionPolicyValue;
  update(patch: Partial<RetentionPolicyValue>): RetentionPolicyValue;
}

export interface PurgeSummary {
  at: string;
  cutoffs: { audit: string; events: string };
  audit: { removed: number; kept: number; anchorHash?: string };
  alerts: { removed: number; kept: number; anchorHash?: string };
  replay: ReplayPurgeResult;
}

/** Audit lines that carry durable state rather than an expiring trail: never purged by age. */
export const DURABLE_AUDIT_KINDS: ReadonlySet<string> = new Set([
  'retention.updated', 'token.revoked', 'consent.granted', 'consent.revoked', 'consent.gate_closed', 'consent.gate_opened', 'notify.policy_updated',
]);

export function createRetentionStore(journal: Journal, initial: Partial<RetentionPolicyValue> = {}): RetentionStore {
  let current: RetentionPolicyValue = RetentionPolicy.parse({ ...DEFAULT_RETENTION, ...initial });
  for (const line of journal.read('audit')) {
    if (line.kind !== 'retention.updated') continue;
    const parsed = RetentionPolicy.safeParse(line.data.policy);
    if (parsed.success) current = parsed.data;
  }
  return {
    policy() {
      return { ...current };
    },
    update(patch) {
      const next = RetentionPolicy.parse({ ...current, ...patch });
      current = next;
      journal.audit('retention.updated', { policy: next });
      return { ...current };
    },
  };
}

/**
 * Enforce the current retention policy at `atIso`: purge expired audit trail (except durable state), fully purge
 * closed alerts older than the event window while keeping every line of alerts that are still open/acknowledged,
 * and drop expired replay frames. Records one `retention.purged` audit entry.
 */
export function purgeExpired(journal: Journal, replay: ReplayLog, store: RetentionStore, atIso: string): PurgeSummary {
  const policy = store.policy();
  const auditCutoff = retentionCutoffIso(atIso, policy.auditDays);
  const eventsCutoff = retentionCutoffIso(atIso, policy.eventDays);

  const audit = journal.purge('audit', auditCutoff, {
    at: atIso,
    keep: (line) => DURABLE_AUDIT_KINDS.has(line.kind),
  });

  const latest = new Map<string, AlertRecord>();
  for (const line of journal.read('alerts')) {
    const parsed = AlertRecordSchema.safeParse(line.data);
    if (parsed.success) latest.set(parsed.data.id, parsed.data);
  }
  const activeIds = new Set(
    [...latest.values()].filter((record) => record.status !== 'closed').map((record) => record.id),
  );
  const alerts = journal.purge('alerts', eventsCutoff, {
    at: atIso,
    keep: (line) => {
      const parsed = AlertRecordSchema.safeParse(line.data);
      return parsed.success && activeIds.has(parsed.data.id);
    },
  });

  const replayPurge = replay.purgeBefore(eventsCutoff);
  const summary: PurgeSummary = {
    at: atIso,
    cutoffs: { audit: auditCutoff, events: eventsCutoff },
    audit: {
      removed: audit.removed,
      kept: audit.kept,
      ...(audit.anchorHash === undefined ? {} : { anchorHash: audit.anchorHash }),
    },
    alerts: {
      removed: alerts.removed,
      kept: alerts.kept,
      ...(alerts.anchorHash === undefined ? {} : { anchorHash: alerts.anchorHash }),
    },
    replay: replayPurge,
  };
  journal.audit('retention.purged', summary as unknown as Record<string, unknown>);
  return summary;
}
