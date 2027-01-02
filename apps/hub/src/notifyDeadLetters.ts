// Dead-letter store for exhausted webhook deliveries (WU-062): entries persist to a local JSON file so an owner
// can inspect and manually replay them. Malformed files/entries are ignored; writes are atomic and best-effort.

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { NotifyDeliverySchema, type NotifyDeadLetterView, type NotifyDelivery } from '@hearth/protocol';
import type { NotifyMessage } from './notify.ts';

export const DEFAULT_MAX_DEAD_LETTERS = 100;
export const DEFAULT_MAX_DEAD_LETTER_REPLAYS = 3;
export const DEAD_LETTER_REPLAY_LIMIT_DETAIL = '重放次数已达上限';

/** Clamp the per-entry manual replay limit to 0–100; missing or non-finite values fall back to the default (3). */
export function normalizeMaxDeadLetterReplays(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) return DEFAULT_MAX_DEAD_LETTER_REPLAYS;
  return Math.max(0, Math.min(100, Math.floor(value)));
}

export interface NotifyDeadLetter {
  id: string;
  deadLetteredAt: string;
  message: NotifyMessage;
  base: NotifyDelivery;
  policyHosts: string[];
  attempts: number;
  /** How many manual replays have been attempted (WU-065). */
  replayCount: number;
  lastDelivery: NotifyDelivery;
}

/** Public API view of a dead-lettered delivery (no alert body/contact/target payload); the response snippet only when `receipts`. */
export function deadLetterView(entry: NotifyDeadLetter, maxReplays = DEFAULT_MAX_DEAD_LETTER_REPLAYS, receipts = true): NotifyDeadLetterView {
  const last = entry.lastDelivery;
  return {
    id: entry.id,
    deadLetteredAt: entry.deadLetteredAt,
    at: entry.base.at,
    alertId: entry.base.alertId,
    type: entry.base.type,
    severity: entry.base.severity,
    channelId: entry.base.channelId,
    kind: entry.base.kind,
    escalation: entry.base.escalation,
    attempts: entry.attempts,
    lastAttempt: last.attempt ?? entry.attempts,
    replayCount: entry.replayCount ?? 0,
    maxReplays,
    policyHosts: [...entry.policyHosts],
    outcome: last.outcome,
    ...(last.detail === undefined ? {} : { detail: last.detail }),
    ...(last.responseStatus === undefined ? {} : { responseStatus: last.responseStatus }),
    ...(last.responseBody === undefined || !receipts ? {} : { responseBody: last.responseBody }),
  };
}

export interface DeadLetterStore {
  /** Stored entries, oldest first. */
  list(): NotifyDeadLetter[];
  /** One entry without removing it or changing order. */
  get(id: string): NotifyDeadLetter | undefined;
  /** Insert or replace an entry; evicts oldest entries beyond the capacity. */
  put(entry: NotifyDeadLetter): void;
  /** Remove and return one entry (for replay). */
  take(id: string): NotifyDeadLetter | undefined;
  /** Remove an entry if present (e.g. the same delivery later succeeded). */
  remove(id: string): void;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isStringArray = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((item) => typeof item === 'string');

const isEntry = (value: unknown): value is NotifyDeadLetter => {
  if (!isRecord(value)) return false;
  const { id, deadLetteredAt, message, base, policyHosts, attempts, replayCount, lastDelivery } = value;
  if (typeof id !== 'string' || typeof deadLetteredAt !== 'string') return false;
  if (!Number.isInteger(attempts) || (attempts as number) < 1 || !isStringArray(policyHosts)) return false;
  if (replayCount !== undefined && (!Number.isInteger(replayCount) || (replayCount as number) < 0)) return false;
  if (!NotifyDeliverySchema.safeParse(base).success || !NotifyDeliverySchema.safeParse(lastDelivery).success) return false;
  if (!isRecord(message) || typeof message.at !== 'string' || typeof message.escalation !== 'number') return false;
  if (!isRecord(message.alert) || typeof message.alert.id !== 'string' || typeof message.alert.type !== 'string') return false;
  if (!isRecord(message.channel) || typeof message.channel.id !== 'string' || message.channel.kind !== 'webhook') return false;
  if (typeof message.channel.target !== 'string') return false;
  if (message.contact !== undefined && (!isRecord(message.contact) || typeof message.contact.id !== 'string')) return false;
  if (message.target !== undefined && typeof message.target !== 'string') return false;
  return true;
};

export function createDeadLetterStore(
  file: string | undefined, maxEntries = DEFAULT_MAX_DEAD_LETTERS,
): DeadLetterStore | undefined {
  if (file === undefined || file === '') return undefined;
  const capacity = Number.isFinite(maxEntries) ? Math.max(1, Math.floor(maxEntries)) : DEFAULT_MAX_DEAD_LETTERS;
  const entries = new Map<string, NotifyDeadLetter>();
  try {
    if (existsSync(file)) {
      const parsed: unknown = JSON.parse(readFileSync(file, 'utf8'));
      if (Array.isArray(parsed)) {
        for (const item of parsed) if (isEntry(item)) entries.set(item.id, { ...item, replayCount: item.replayCount ?? 0 });
      }
    }
  } catch {
    // A corrupt dead-letter file starts empty.
  }
  const persist = (): void => {
    try {
      mkdirSync(dirname(file), { recursive: true });
      const tmp = `${file}.tmp`;
      writeFileSync(tmp, `${JSON.stringify([...entries.values()])}\n`, 'utf8');
      renameSync(tmp, file);
    } catch {
      // Best-effort: failing to persist dead letters must not break live notifications.
    }
  };
  return {
    list() {
      return [...entries.values()];
    },
    get(id) {
      return entries.get(id);
    },
    put(entry) {
      entries.delete(entry.id);
      entries.set(entry.id, entry);
      while (entries.size > capacity) {
        const oldest = entries.keys().next().value;
        if (oldest === undefined) break;
        entries.delete(oldest);
      }
      persist();
    },
    take(id) {
      const entry = entries.get(id);
      if (entry === undefined) return undefined;
      entries.delete(id);
      persist();
      return entry;
    },
    remove(id) {
      if (entries.delete(id)) persist();
    },
  };
}
