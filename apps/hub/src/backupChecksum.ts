// Config backup integrity (F13-05): canonical JSON digest so accidental edits or corruption are detected.
// This is a checksum, not a signature or encryption; it does not authenticate the source.

import { createHash } from 'node:crypto';

export interface BackupDigestInput {
  format: 1;
  exportedAt: string;
  retention: unknown;
  notifyPolicy: unknown;
  consents: unknown;
}

export const BACKUP_CHECKSUM_PATTERN = /^[0-9a-f]{64}$/;

/** Deterministic JSON for checksumming: object keys sorted, undefined-valued keys skipped. */
export function stableJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map((item) => stableJson(item === undefined ? null : item)).join(',')}]`;
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).filter((key) => record[key] !== undefined).sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${stableJson(record[key])}`).join(',')}}`;
}

export function computeBackupChecksum(backup: BackupDigestInput): string {
  const canonical = stableJson({
    format: backup.format,
    exportedAt: backup.exportedAt,
    retention: backup.retention,
    notifyPolicy: backup.notifyPolicy,
    consents: backup.consents,
  });
  return createHash('sha256').update(canonical).digest('hex');
}

export function backupChecksumMatches(backup: BackupDigestInput, checksum: string): boolean {
  return computeBackupChecksum(backup) === checksum;
}
