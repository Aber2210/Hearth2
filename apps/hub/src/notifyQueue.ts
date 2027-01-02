// Durable webhook retry queue (WU-053): pending retries survive a hub restart. Entries are small JSON records
// written atomically to a local file; malformed files or entries are ignored so a broken queue never blocks alerts.

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { NotifyDelivery } from '@hearth/protocol';
import type { NotifyMessage } from './notify.ts';

export interface RetryQueueEntry {
  /** Stable key for this alert/channel/escalation delivery. */
  id: string;
  message: NotifyMessage;
  /** Delivery metadata shared by every attempt (outcome is overwritten per attempt). */
  base: NotifyDelivery;
  /** 1-based attempt number to perform next. */
  nextAttempt: number;
  /** Total attempts allowed (1 + configured retries). */
  maxAttempts: number;
  /** Epoch ms before which the next attempt should not run. */
  nextAttemptAt: number;
  /** Policy-level webhook allowlist snapshot at enqueue time (WU-056); absent on older entries. */
  policyHosts?: string[];
}

export interface RetryQueueStore {
  read(): RetryQueueEntry[];
  write(entries: readonly RetryQueueEntry[]): void;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

const isEntry = (value: unknown): value is RetryQueueEntry => {
  if (!isObject(value)) return false;
  const { id, message, base, nextAttempt, maxAttempts, nextAttemptAt, policyHosts } = value;
  if (typeof id !== 'string' || typeof nextAttempt !== 'number' || !Number.isInteger(nextAttempt) || nextAttempt < 1) return false;
  if (typeof maxAttempts !== 'number' || !Number.isInteger(maxAttempts) || nextAttempt > maxAttempts) return false;
  if (typeof nextAttemptAt !== 'number' || !Number.isFinite(nextAttemptAt)) return false;
  if (policyHosts !== undefined && (!Array.isArray(policyHosts) || !policyHosts.every((host) => typeof host === 'string'))) return false;
  if (!isObject(message) || typeof message.at !== 'string' || typeof message.escalation !== 'number') return false;
  if (!isObject(message.alert) || typeof message.alert.id !== 'string' || typeof message.alert.type !== 'string') return false;
  if (!isObject(message.channel) || typeof message.channel.id !== 'string' || typeof message.channel.kind !== 'string') return false;
  if (message.channel.kind !== 'webhook' || typeof message.channel.target !== 'string') return false;
  if (message.contact !== undefined && (!isObject(message.contact) || typeof message.contact.id !== 'string')) return false;
  if (message.target !== undefined && typeof message.target !== 'string') return false;
  if (!isObject(base) || typeof base.at !== 'string' || typeof base.alertId !== 'string' || typeof base.channelId !== 'string') return false;
  if (base.kind !== 'webhook' || typeof base.escalation !== 'number') return false;
  return true;
};

export function createRetryQueueStore(file: string | undefined): RetryQueueStore | undefined {
  if (file === undefined || file === '') return undefined;
  return {
    read() {
      try {
        if (!existsSync(file)) return [];
        const parsed: unknown = JSON.parse(readFileSync(file, 'utf8'));
        if (!Array.isArray(parsed)) return [];
        return parsed.filter(isEntry);
      } catch {
        return [];
      }
    },
    write(entries) {
      try {
        mkdirSync(dirname(file), { recursive: true });
        const tmp = `${file}.tmp`;
        writeFileSync(tmp, `${JSON.stringify(entries)}\n`, 'utf8');
        renameSync(tmp, file);
      } catch {
        // Best-effort: a failed queue write must not break live alert delivery.
      }
    },
  };
}
