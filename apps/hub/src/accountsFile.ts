// Shared parser for the hub's accounts JSON file (F12-03 / F13-06): the hub reads it at startup and the
// install preflight validates the same file before startup, so both apply identical shape rules.
// Cross-account rules (unique ids/tokens, base32 TOTP secrets, at least one owner) live in auth.ts and the preflight.

import { readFileSync } from 'node:fs';
import { Role } from '@hearth/protocol';
import type { AccountConfig } from './auth.ts';

export function parseAccountsConfig(raw: unknown): AccountConfig[] {
  if (!Array.isArray(raw) || raw.length === 0) throw new Error('accounts 文件必须是非空 JSON 数组');
  return raw.map((entry, index) => {
    if (typeof entry !== 'object' || entry === null) throw new Error(`accounts[${index}] 必须是对象`);
    const item = entry as Record<string, unknown>;
    if (typeof item.id !== 'string' || typeof item.token !== 'string') {
      throw new Error(`accounts[${index}] 需要 id 与 token 字符串`);
    }
    const role = Role.safeParse(item.role);
    if (!role.success) throw new Error(`accounts[${index}].role 只能是 owner/caregiver/guest`);
    return {
      id: item.id,
      ...(typeof item.name === 'string' ? { name: item.name } : {}),
      role: role.data,
      token: item.token,
      ...(typeof item.totpSecret === 'string' ? { totpSecret: item.totpSecret } : {}),
    };
  });
}

export function loadAccountsFile(path: string): AccountConfig[] {
  return parseAccountsConfig(JSON.parse(readFileSync(path, 'utf8')));
}
