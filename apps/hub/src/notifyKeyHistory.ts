// Webhook signing key rotation history parsed from the audit journal (WU-068): metadata only, never the secret.
// Each accepted line is a `notify.webhook_key_rotated` audit record written by `setWebhookSecret`.

import type { NotifyWebhookKeyHistoryEntry } from '@hearth/protocol';
import type { Journal, LogLine } from './journal.ts';

export const KEY_ROTATED_AUDIT_KIND = 'notify.webhook_key_rotated';
export const DEFAULT_KEY_HISTORY_LIMIT = 20;
const MAX_KEY_HISTORY_LIMIT = 100;

const parseRotation = (line: LogLine): NotifyWebhookKeyHistoryEntry | undefined => {
  const rotatedAt = line.data.rotatedAt;
  if (typeof rotatedAt !== 'string' || rotatedAt.trim() === '' || !Number.isFinite(Date.parse(rotatedAt))) return undefined;
  const keyId = line.data.keyId;
  if (keyId !== undefined && (typeof keyId !== 'string' || keyId.trim() === '')) return undefined;
  return { at: line.at, rotatedAt, ...(keyId === undefined ? {} : { keyId }) };
};

/** Recent valid webhook key rotation audit entries, oldest first (newest last, limit clamped to 1–100). */
export function extractWebhookKeyHistory(journal: Journal, limit = DEFAULT_KEY_HISTORY_LIMIT): NotifyWebhookKeyHistoryEntry[] {
  const bounded = Math.max(1, Math.min(MAX_KEY_HISTORY_LIMIT, Number.isFinite(limit) ? Math.floor(limit) : DEFAULT_KEY_HISTORY_LIMIT));
  const out: NotifyWebhookKeyHistoryEntry[] = [];
  for (const line of journal.read('audit')) {
    if (line.kind !== KEY_ROTATED_AUDIT_KIND) continue;
    const entry = parseRotation(line);
    if (entry !== undefined) out.push(entry);
  }
  return out.slice(-bounded);
}
