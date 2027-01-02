// Credential store for online account lifecycle (F12-03 / NFR-S3): salted SHA-256 token hashes and TOTP secrets
// in a JSON file under the hub's data directory. Tokens are never written in plaintext; TOTP secrets are stored
// in the file (mode 0600 where the platform supports it) because verification needs them.
import { createCipheriv, createDecipheriv, createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { ROLES, type Role } from '@hearth/protocol';
import { base32Decode } from './totp.ts';

export interface AccountRecord {
  id: string;
  name?: string;
  role: Role;
  /** Plaintext token from startup config until the first persistence; never persisted. */
  token?: string;
  tokenHash?: string;
  tokenSalt?: string;
  totpSecret?: string;
}

export interface EncryptedSecret {
  alg: 'aes-256-gcm';
  iv: string;
  tag: string;
  ct: string;
}

export interface StoredAccount {
  id: string;
  name?: string;
  role: Role;
  tokenHash: string;
  tokenSalt: string;
  /** Legacy plaintext TOTP secret (no credentials key was configured). */
  totpSecret?: string;
  /** AES-256-GCM encrypted TOTP secret when a credentials key is configured. */
  totpSecretEnc?: EncryptedSecret;
  updatedAt?: string;
}

/** Parse a 32-byte credentials key from 64 hex chars or 43 base64url chars (or accept a 32-byte Buffer). */
export function parseCredentialsKey(input: string | Buffer): Buffer {
  if (Buffer.isBuffer(input)) {
    if (input.length !== 32) throw new Error('凭据密钥必须是 32 字节');
    return input;
  }
  const text = input.trim();
  if (/^[0-9a-fA-F]{64}$/.test(text)) return Buffer.from(text, 'hex');
  const unpadded = text.replace(/=+$/, '');
  if (/^[A-Za-z0-9_-]+$/.test(unpadded)) {
    const decoded = Buffer.from(unpadded, 'base64url');
    if (decoded.length === 32 && decoded.toString('base64url') === unpadded) return decoded;
  }
  throw new Error('凭据密钥必须是 32 字节：64 位十六进制或 43 位 base64url');
}

export function encryptTotpSecret(key: Buffer, secret: string): EncryptedSecret {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const ct = Buffer.concat([cipher.update(secret, 'utf8'), cipher.final()]);
  return {
    alg: 'aes-256-gcm', iv: iv.toString('base64url'), tag: cipher.getAuthTag().toString('base64url'), ct: ct.toString('base64url'),
  };
}

export function decryptTotpSecret(key: Buffer, encrypted: EncryptedSecret): string {
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(encrypted.iv, 'base64url'));
    decipher.setAuthTag(Buffer.from(encrypted.tag, 'base64url'));
    return Buffer.concat([decipher.update(Buffer.from(encrypted.ct, 'base64url')), decipher.final()]).toString('utf8');
  } catch {
    throw new Error('TOTP 密钥解密失败：凭据密钥不匹配或凭据文件被篡改');
  }
}

/** Try each key in order (current first, then old rotation keys); returns the key that authenticated. */
export function decryptTotpSecretWithKeys(
  keys: readonly Buffer[], encrypted: EncryptedSecret,
): { secret: string; keyIndex: number } | undefined {
  for (let index = 0; index < keys.length; index++) {
    const key = keys[index];
    if (key === undefined) continue;
    try {
      return { secret: decryptTotpSecret(key, encrypted), keyIndex: index };
    } catch {
      // Wrong key: GCM authentication failed; try the next rotation key.
    }
  }
  return undefined;
}

export interface ConfigAccountLike {
  id: string;
  name?: string;
  role: Role;
  token: string;
  totpSecret?: string;
}

export interface MergedAccounts {
  accounts: AccountRecord[];
  /** True when at least one stored secret used an old key or was plaintext and should be re-encrypted with the current key. */
  needsReencrypt: boolean;
}

/**
 * Merge startup config accounts with the persisted store (stored entries override config by id) and resolve every
 * stored TOTP secret with the current key and optional old rotation keys. Throws fail-closed on missing/bad keys.
 */
export function mergeAccounts(
  configAccounts: readonly ConfigAccountLike[],
  stored: readonly StoredAccount[],
  currentKey: Buffer | undefined,
  oldKeys: readonly Buffer[],
): MergedAccounts {
  if (currentKey === undefined && oldKeys.length > 0) {
    throw new Error('使用旧凭据密钥轮换时必须同时提供新凭据密钥（HEARTH_CREDENTIAL_KEY 或 --credentials-key）');
  }
  const merged = new Map<string, AccountRecord>();
  for (const account of configAccounts) {
    merged.set(account.id, {
      id: account.id,
      ...(account.name === undefined ? {} : { name: account.name }),
      role: account.role, token: account.token,
      ...(account.totpSecret === undefined ? {} : { totpSecret: account.totpSecret }),
    });
  }
  const keys = currentKey === undefined ? [] : [currentKey, ...oldKeys];
  let needsReencrypt = false;
  for (const entry of stored) {
    let totpSecret: string | undefined;
    if (entry.totpSecretEnc !== undefined) {
      if (keys.length === 0) {
        throw new Error(`账号 ${entry.id} 的 TOTP 密钥已加密：请提供凭据密钥（HEARTH_CREDENTIAL_KEY 或 --credentials-key）`);
      }
      const decrypted = decryptTotpSecretWithKeys(keys, entry.totpSecretEnc);
      if (decrypted === undefined) {
        throw new Error(`账号 ${entry.id} 的 TOTP 密钥解密失败：凭据密钥不匹配或凭据文件被篡改`);
      }
      totpSecret = decrypted.secret;
      if (currentKey !== undefined && decrypted.keyIndex > 0) needsReencrypt = true;
    } else if (entry.totpSecret !== undefined) {
      totpSecret = entry.totpSecret;
      if (currentKey !== undefined) needsReencrypt = true;
    }
    if (totpSecret !== undefined) {
      try {
        base32Decode(totpSecret);
      } catch {
        throw new Error(`凭据存储账号 ${entry.id} 的 TOTP 密钥不是合法 base32`);
      }
    }
    merged.set(entry.id, {
      id: entry.id,
      ...(entry.name === undefined ? {} : { name: entry.name }),
      role: entry.role, tokenHash: entry.tokenHash, tokenSalt: entry.tokenSalt,
      ...(totpSecret === undefined ? {} : { totpSecret }),
    });
  }
  return { accounts: [...merged.values()], needsReencrypt };
}

const isEncryptedSecret = (value: unknown): value is EncryptedSecret => {
  if (typeof value !== 'object' || value === null) return false;
  const item = value as Record<string, unknown>;
  return item.alg === 'aes-256-gcm'
    && typeof item.iv === 'string' && item.iv.length > 0
    && typeof item.tag === 'string' && item.tag.length > 0
    && typeof item.ct === 'string';
};

export const isRole = (value: unknown): value is Role =>
  typeof value === 'string' && (ROLES as readonly string[]).includes(value);

export const hashCredential = (salt: string, token: string): string =>
  createHash('sha256').update(salt).update(token).digest('hex');

/** Compare a presented token against a record's hashed (or still-plaintext config) credential. */
export function tokenMatches(account: AccountRecord, given: string): boolean {
  if (account.tokenHash !== undefined && account.tokenSalt !== undefined) {
    const digest = createHash('sha256').update(account.tokenSalt).update(given).digest();
    let expected: Buffer;
    try {
      expected = Buffer.from(account.tokenHash, 'hex');
    } catch {
      return false;
    }
    return expected.length === digest.length && timingSafeEqual(expected, digest);
  }
  if (account.token === undefined) return false;
  const a = Buffer.from(given.padEnd(512, '\0').slice(0, 512), 'utf8');
  const b = Buffer.from(account.token.padEnd(512, '\0').slice(0, 512), 'utf8');
  return timingSafeEqual(a, b);
}

const isHex = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f]+$/.test(value);

/** Read and validate the credentials file; a malformed file fails closed with an error. */
export function loadCredentials(file: string): StoredAccount[] {
  if (!existsSync(file)) return [];
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    throw new Error('凭据存储文件不是合法的 JSON');
  }
  if (typeof raw !== 'object' || raw === null) throw new Error('凭据存储文件格式不正确');
  const document = raw as { version?: unknown; accounts?: unknown };
  if (document.version !== 1 || !Array.isArray(document.accounts)) throw new Error('凭据存储文件版本或结构不正确');
  const out: StoredAccount[] = [];
  const seen = new Set<string>();
  for (const [index, entry] of document.accounts.entries()) {
    if (typeof entry !== 'object' || entry === null) throw new Error(`凭据存储 accounts[${index}] 必须是对象`);
    const item = entry as Record<string, unknown>;
    if (typeof item.id !== 'string' || item.id.trim() === '') throw new Error(`凭据存储 accounts[${index}].id 不合法`);
    if (seen.has(item.id)) throw new Error(`凭据存储账号 id 重复：${item.id}`);
    if (!isRole(item.role)) throw new Error(`凭据存储账号 ${item.id} 角色不合法`);
    if (!isHex(item.tokenHash) || !isHex(item.tokenSalt)) throw new Error(`凭据存储账号 ${item.id} 缺少令牌哈希`);
    if (item.name !== undefined && typeof item.name !== 'string') throw new Error(`凭据存储账号 ${item.id} 名称不合法`);
    if (item.totpSecret !== undefined && typeof item.totpSecret !== 'string') throw new Error(`凭据存储账号 ${item.id} TOTP 密钥不合法`);
    if (item.totpSecret !== undefined && item.totpSecretEnc !== undefined) throw new Error(`凭据存储账号 ${item.id} 同时包含明文与加密 TOTP 密钥`);
    if (item.totpSecretEnc !== undefined && !isEncryptedSecret(item.totpSecretEnc)) throw new Error(`凭据存储账号 ${item.id} 加密 TOTP 密钥不合法`);
    const encrypted = item.totpSecretEnc as EncryptedSecret | undefined;
    seen.add(item.id);
    out.push({
      id: item.id,
      ...(item.name === undefined ? {} : { name: item.name }),
      role: item.role,
      tokenHash: item.tokenHash,
      tokenSalt: item.tokenSalt,
      ...(item.totpSecret === undefined ? {} : { totpSecret: item.totpSecret }),
      ...(encrypted === undefined ? {} : { totpSecretEnc: encrypted }),
      ...(typeof item.updatedAt === 'string' ? { updatedAt: item.updatedAt } : {}),
    });
  }
  return out;
}

/**
 * Atomically write every account to the credentials file, converting any still-plaintext config token to a salted
 * hash in place (the runtime record then keeps only the hash). Throws on failure; callers restore their snapshot.
 */
export function persistAccounts(file: string, accounts: AccountRecord[], atIso: string, key?: Buffer): void {
  const entries = accounts.map((account): StoredAccount => {
    if (account.tokenHash === undefined || account.tokenSalt === undefined) {
      if (account.token === undefined) throw new Error(`账号 ${account.id} 缺少令牌`);
      const tokenSalt = randomBytes(16).toString('hex');
      account.tokenSalt = tokenSalt;
      account.tokenHash = hashCredential(tokenSalt, account.token);
      delete account.token;
    }
    const secret = account.totpSecret === undefined
      ? {}
      : key === undefined
        ? { totpSecret: account.totpSecret }
        : { totpSecretEnc: encryptTotpSecret(key, account.totpSecret) };
    return {
      id: account.id,
      ...(account.name === undefined ? {} : { name: account.name }),
      role: account.role,
      tokenHash: account.tokenHash,
      tokenSalt: account.tokenSalt,
      ...secret,
      updatedAt: atIso,
    };
  });
  mkdirSync(dirname(file), { recursive: true });
  const temporary = `${file}.tmp-${process.pid}-${Date.now().toString(36)}`;
  writeFileSync(temporary, JSON.stringify({ version: 1, accounts: entries }, null, 2), { mode: 0o600 });
  renameSync(temporary, file);
}
