// Per-account relay token identities (WU-141). Accounts bind a bearer token to an opaque id and a role;
// tokens are presented in the existing `key` query parameter so hub tunnels and browsers need no protocol
// change. Matching only identifies the connection for per-account quotas and counters.

import { timingSafeEqual } from 'node:crypto';
import type { RelayAccount } from './relayOptions.ts';

/** Account id allowed characters/length (1–64 of [A-Za-z0-9_-]). */
export const RELAY_ACCOUNT_ID = /^[A-Za-z0-9_-]{1,64}$/;

const invalid = (reason: string): never => {
  throw new Error(`中继账号配置无效：${reason}`);
};

const sameSecret = (given: string, expected: string): boolean => {
  const a = Buffer.from(given, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
};

/** Validate and copy account definitions; duplicate ids or tokens fail closed. */
export function normalizeRelayAccounts(accounts: readonly RelayAccount[] | undefined): RelayAccount[] {
  if (accounts === undefined) return [];
  const ids = new Set<string>();
  const tokens = new Set<string>();
  const out: RelayAccount[] = [];
  for (const account of accounts) {
    if (typeof account?.id !== 'string' || !RELAY_ACCOUNT_ID.test(account.id)) {
      invalid('账号 ID 须为 1–64 位字母、数字、下划线或连字符');
    }
    if (account.role !== 'hub' && account.role !== 'viewer') invalid('角色须为 hub 或 viewer');
    if (typeof account.token !== 'string' || account.token === '') invalid('令牌不能为空');
    if (ids.has(account.id)) invalid(`账号 ID 重复：${account.id}`);
    if (tokens.has(account.token)) invalid('令牌与其他账号重复');
    ids.add(account.id);
    tokens.add(account.token);
    out.push({ id: account.id, role: account.role, token: account.token });
  }
  return out;
}

/** Return the account whose token matches `presented` for `role` (constant-time per candidate), if any. */
export function matchRelayAccount(
  accounts: readonly RelayAccount[],
  role: 'hub' | 'viewer',
  presented: string,
): RelayAccount | undefined {
  if (presented === '') return undefined;
  let found: RelayAccount | undefined;
  for (const account of accounts) {
    if (account.role !== role) continue;
    if (sameSecret(presented, account.token) && found === undefined) found = account;
  }
  return found;
}

/** Parse `id:role:token` specs (CLI `--account` / `HEARTH_RELAY_ACCOUNTS` entries); the token may contain colons. */
export function parseRelayAccountSpecs(specs: readonly string[]): RelayAccount[] {
  const parsed: RelayAccount[] = [];
  for (const raw of specs) {
    const first = raw.indexOf(':');
    const second = first < 0 ? -1 : raw.indexOf(':', first + 1);
    if (first < 0 || second < 0) invalid('格式须为 账号:角色:令牌');
    const role = raw.slice(first + 1, second);
    parsed.push({ id: raw.slice(0, first), role: role as RelayAccount['role'], token: raw.slice(second + 1) });
  }
  return normalizeRelayAccounts(parsed);
}
