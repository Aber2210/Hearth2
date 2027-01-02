// Persisted runtime webhook signing key (WU-066): owner rotation API writes the active secret here with mode 0600.
// The file stores the current key plus at most one previous key for dual-sign rotation transitions (WU-074);
// a missing file is fine, a malformed file fails closed.

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { WEBHOOK_KEY_ID_PATTERN } from './webhookSign.ts';

export interface StoredWebhookKey {
  secret: string;
  keyId?: string;
  rotatedAt: string;
  /** Previous key kept for the dual-sign transition after a rotation (one generation). */
  previous?: { secret: string; keyId?: string };
}

interface PersistedWebhookKey extends StoredWebhookKey {
  version: 1;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

export function loadWebhookKeyFile(file: string | undefined): StoredWebhookKey | undefined {
  if (file === undefined || file === '') return undefined;
  if (!existsSync(file)) return undefined;
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    throw new Error('Webhook 密钥文件不是合法的 JSON');
  }
  if (!isRecord(raw) || raw.version !== 1 || typeof raw.secret !== 'string' || raw.secret.trim() === ''
    || typeof raw.rotatedAt !== 'string' || raw.rotatedAt === ''
    || (raw.keyId !== undefined && (typeof raw.keyId !== 'string' || !WEBHOOK_KEY_ID_PATTERN.test(raw.keyId)))) {
    throw new Error('Webhook 密钥文件结构不正确');
  }
  let previous: StoredWebhookKey['previous'];
  if (raw.previous !== undefined) {
    const prior = raw.previous;
    if (!isRecord(prior) || typeof prior.secret !== 'string' || prior.secret.trim() === ''
      || (prior.keyId !== undefined && (typeof prior.keyId !== 'string' || !WEBHOOK_KEY_ID_PATTERN.test(prior.keyId)))) {
      throw new Error('Webhook 密钥文件结构不正确');
    }
    previous = { secret: prior.secret, ...(prior.keyId === undefined ? {} : { keyId: prior.keyId }) };
  }
  return {
    secret: raw.secret,
    ...(raw.keyId === undefined ? {} : { keyId: raw.keyId }),
    rotatedAt: raw.rotatedAt,
    ...(previous === undefined ? {} : { previous }),
  };
}

export function saveWebhookKeyFile(file: string, key: StoredWebhookKey): void {
  mkdirSync(dirname(file), { recursive: true });
  const temporary = `${file}.tmp-${process.pid}-${Date.now().toString(36)}`;
  const persisted: PersistedWebhookKey = { version: 1, ...key };
  writeFileSync(temporary, JSON.stringify(persisted, null, 2), { mode: 0o600 });
  renameSync(temporary, file);
}
