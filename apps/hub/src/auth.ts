// Accounts, roles, TOTP second factor, short-lived sessions and token revocation for the hub (F12-03 / NFR-S3).
// TOTP accounts exchange token + current code once (POST /api/session or WebSocket hello) for an in-memory session
// token; reuse of the same time step is rejected and repeated failures lock the account for a while.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { Role } from '@hearth/protocol';
import type { Journal } from './journal.ts';
import { createAuthStateStore } from './authState.ts';
import { base32Decode, base32Encode, verifyTotpStep } from './totp.ts';
import {
  hashCredential, isRole, loadCredentials, mergeAccounts, parseCredentialsKey, persistAccounts, tokenMatches, type AccountRecord,
} from './accountStore.ts';
export interface AccountConfig {
  id: string;
  name?: string;
  role: Role;
  token: string;
  /** Base32 TOTP secret; when present, login needs the current code once to get a session token. */
  totpSecret?: string;
}

export interface AccountSummary {
  id: string;
  name?: string;
  role: Role;
  totpRequired: boolean;
  revoked: boolean;
  revokedAt?: string;
  revokedBy?: string;
}

export type AuthFailureReason = 'unauthorized' | 'totp_required' | 'totp_invalid' | 'revoked' | 'locked';

export type AuthResult =
  | { ok: true; role: Role; accountId?: string; legacy?: boolean; session?: string; sessionExpiresAt?: string }
  | { ok: false; reason: AuthFailureReason; message: string };

export type AccountError = 'unavailable' | 'invalid' | 'exists' | 'not_found' | 'persist_failed' | 'last_owner';

export type AccountMutationResult =
  | { ok: true; account: AccountSummary; token?: string; totpSecret?: string }
  | { ok: false; error: AccountError; message: string };

export interface AccountCreateInput {
  id: string;
  name?: string;
  role: Role;
  totpEnabled?: boolean;
}

export interface AccountUpdatePatch {
  name?: string | null;
  role?: Role;
}

export type AccountTotpAction = 'enable' | 'rotate' | 'disable';

export interface AuthService {
  /** Authenticate a request: an active session token (TOTP accounts), a no-TOTP account token or a legacy token. */
  authenticate(token: string | undefined, code: string | undefined, atIso?: string): AuthResult;
  /** Authenticate a login / WebSocket hello and issue a session token when the account uses TOTP. */
  startSession(token: string | undefined, code: string | undefined, atIso?: string): AuthResult;
  accounts(): AccountSummary[];
  /** Create an account online (multi-account mode); returns its generated token and TOTP secret once. */
  createAccount(input: AccountCreateInput, by?: string, atIso?: string): AccountMutationResult;
  /** Change an account's name and/or role; refuses to demote the last active owner. */
  updateAccount(id: string, patch: AccountUpdatePatch, by?: string, atIso?: string): AccountMutationResult;
  /** Replace an account's token (old token and sessions stop working); returns the new token once. */
  rotateAccountToken(id: string, by?: string, atIso?: string): AccountMutationResult;
  /** Enable/rotate/disable an account's TOTP second factor; enable/rotate returns the new secret once. */
  setAccountTotp(id: string, action: AccountTotpAction, by?: string, atIso?: string): AccountMutationResult;
  revokeAccount(id: string, by: string): boolean;
  isRevoked(id: string): boolean;
}

export interface AuthOptions {
  accounts?: readonly AccountConfig[];
  /** Legacy single shared token when no accounts are configured. */
  token?: string;
  now?: () => string;
  /** How long a TOTP-issued session token stays valid, in ms (default 8 hours). */
  sessionTtlMs?: number;
  /** Failed attempts per account before lockout (default 5). */
  maxFailures?: number;
  /** Sliding window for counting failures, in ms (default 5 minutes). */
  failureWindowMs?: number;
  /** How long an account stays locked after too many failures, in ms (default 5 minutes). */
  lockoutMs?: number;
  /** Path of the persisted account store (multi-account mode); tokens stored as salted hashes. */
  credentialsFile?: string;
  /** 32-byte key (hex, base64url or Buffer) used to encrypt TOTP secrets at rest in the credential store. */
  credentialsKey?: string | Buffer;
  /** Previous 32-byte keys allowed only to decrypt existing TOTP secrets at startup (requires credentialsKey). */
  credentialsOldKeys?: readonly (string | Buffer)[];
  /** Path of the persisted auth state (session hashes, consumed TOTP steps, failure counters); multi-account mode. */
  authStateFile?: string;
}

/** Role → allowed actions. Owner may do everything; caregiver only acknowledges alerts; guest only reads. */
export function allowed(role: Role, action: string): boolean {
  if (role === 'owner') return true;
  if (role === 'caregiver') return action === 'alert.ack';
  return false;
}

const DEFAULT_PERIOD_S = 30;
// Fixed-length digests keep the comparison constant-time for any input. A padded byte compare threw on
// multi-byte tokens (more UTF-8 bytes than UTF-16 units), which crashed the gateway from an unauthenticated hello.
const digest = (text: string): Buffer => createHash('sha256').update(text, 'utf8').digest();
const sameSecret = (given: string, expected: string): boolean => timingSafeEqual(digest(given), digest(expected));
const hashToken = (token: string): string => createHash('sha256').update(token).digest('hex');
const isoOf = (ms: number): string => new Date(ms).toISOString();

export function createAuth(journal: Journal, options: AuthOptions = {}): AuthService {
  const configAccounts = options.accounts ?? [];
  const accountsMode = configAccounts.length > 0;
  if (accountsMode && options.token !== undefined && options.token !== '') {
    throw new Error('不能同时配置 accounts 与共享 token');
  }
  const ids = new Set<string>();
  const tokens = new Set<string>();
  for (const account of configAccounts) {
    if (account.id.trim() === '') throw new Error('账号 id 不能为空');
    if (account.token === '') throw new Error(`账号 ${account.id} 的 token 不能为空`);
    if (ids.has(account.id)) throw new Error(`账号 id 重复：${account.id}`);
    if (tokens.has(account.token)) throw new Error(`账号 token 重复：${account.id}`);
    ids.add(account.id);
    tokens.add(account.token);
    if (account.totpSecret !== undefined) {
      try {
        base32Decode(account.totpSecret);
      } catch {
        throw new Error(`账号 ${account.id} 的 TOTP 密钥不是合法 base32`);
      }
    }
  }
  const now = options.now ?? (() => new Date().toISOString());
  const sessionTtlMs = Math.max(1000, options.sessionTtlMs ?? 8 * 60 * 60 * 1000);
  const maxFailures = Math.max(1, options.maxFailures ?? 5);
  const failureWindowMs = Math.max(1000, options.failureWindowMs ?? 5 * 60 * 1000);
  const lockoutMs = Math.max(1000, options.lockoutMs ?? 5 * 60 * 1000);
  const credentialsFile = accountsMode ? options.credentialsFile : undefined;
  const credentialsKey = accountsMode && options.credentialsKey !== undefined
    ? parseCredentialsKey(options.credentialsKey)
    : undefined;
  const oldKeys = accountsMode && options.credentialsOldKeys !== undefined
    ? options.credentialsOldKeys.map(parseCredentialsKey)
    : [];
  const revoked = new Map<string, { at: string; by: string }>();
  for (const line of journal.read('audit')) {
    if (line.kind !== 'token.revoked') continue;
    const id = typeof line.data.id === 'string' ? line.data.id : '';
    const at = typeof line.data.at === 'string' ? line.data.at : '';
    const by = typeof line.data.by === 'string' ? line.data.by : 'unknown';
    if (id !== '' && at !== '' && !revoked.has(id)) revoked.set(id, { at, by });
  }
  const stored = credentialsFile === undefined ? [] : loadCredentials(credentialsFile);
  const merged = mergeAccounts(configAccounts, stored, credentialsKey, oldKeys);
  const accounts: AccountRecord[] = merged.accounts;
  // Rotation / plaintext migration: rewrite the store once with the current key so old keys are no longer needed.
  if (credentialsFile !== undefined && credentialsKey !== undefined && merged.needsReencrypt) {
    persistAccounts(credentialsFile, accounts, now(), credentialsKey);
  }
  let byId = new Map(accounts.map((account) => [account.id, account] as const));
  const rebuild = (): void => { byId = new Map(accounts.map((account) => [account.id, account] as const)); };
  const authState = createAuthStateStore(
    accountsMode ? options.authStateFile : undefined,
    (message) => journal.audit('auth.state_persist_failed', { message }),
  );
  const { sessions, usedSteps, failures } = authState;

  const actorOf = (by: string | undefined): string => (by === undefined || by.trim() === '' ? 'unknown' : by.trim());
  const summaryOf = (account: AccountRecord): AccountSummary => {
    const rev = revoked.get(account.id);
    return {
      id: account.id, ...(account.name === undefined ? {} : { name: account.name }), role: account.role,
      totpRequired: account.totpSecret !== undefined, revoked: rev !== undefined,
      ...(rev === undefined ? {} : { revokedAt: rev.at, revokedBy: rev.by }),
    };
  };
  const findAccount = (id: string): AccountRecord | undefined => accounts.find((account) => account.id === id);
  const activeOwners = (): number => accounts.filter((account) => account.role === 'owner' && !revoked.has(account.id)).length;
  const invalidateSessions = (accountId: string): void => {
    for (const [hash, session] of sessions) if (session.accountId === accountId) sessions.delete(hash);
    authState.save();
  };
  const restoreAccounts = (snapshot: AccountRecord[]): void => { accounts.splice(0, accounts.length, ...snapshot); rebuild(); };
  const commit = (change: () => void, audit: () => void): { ok: true } | { ok: false; error: 'persist_failed'; message: string } => {
    const snapshot = accounts.map((account) => ({ ...account }));
    try {
      change();
      if (credentialsFile === undefined) throw new Error('未配置凭据存储文件');
      persistAccounts(credentialsFile, accounts, now(), credentialsKey);
      rebuild(); audit();
      return { ok: true };
    } catch (error) {
      restoreAccounts(snapshot);
      const message = error instanceof Error ? error.message : '凭据存储写入失败';
      return { ok: false, error: 'persist_failed', message };
    }
  };
  const unavailable = (): AccountMutationResult => ({ ok: false, error: 'unavailable', message: '当前未启用多账号模式，不能在线管理账号' });
  const invalid = (message: string): AccountMutationResult => ({ ok: false, error: 'invalid', message });
  const newSecret = (): string => base32Encode(randomBytes(20));

  const resolveSession = (rawToken: string, atIso: string):
    | { status: 'none' }
    | { status: 'expired' }
    | { status: 'ok'; accountId: string; expiresAtMs: number } => {
    const hash = hashToken(rawToken);
    const session = sessions.get(hash);
    if (session === undefined) return { status: 'none' };
    const at = Date.parse(atIso);
    if (!Number.isFinite(at) || at >= session.expiresAtMs) {
      sessions.delete(hash);
      authState.save();
      return { status: 'expired' };
    }
    return { status: 'ok', accountId: session.accountId, expiresAtMs: session.expiresAtMs };
  };

  const lockedFor = (accountId: string, atMs: number): number | undefined => {
    const state = failures.get(accountId);
    if (state?.lockedUntilMs === undefined) return undefined;
    if (state.lockedUntilMs > atMs) return state.lockedUntilMs - atMs;
    failures.delete(accountId);
    authState.save();
    return undefined;
  };

  const recordFailure = (accountId: string, atMs: number): void => {
    if (!Number.isFinite(atMs)) return;
    const state = failures.get(accountId);
    if (state === undefined || atMs - state.windowStartMs > failureWindowMs) {
      failures.set(accountId, { count: 1, windowStartMs: atMs });
      authState.save();
      return;
    }
    state.count += 1;
    if (state.count >= maxFailures) state.lockedUntilMs = atMs + lockoutMs;
    authState.save();
  };

  const stepAlreadyUsed = (accountId: string, step: number, atMs: number): boolean => {
    const set = usedSteps.get(accountId);
    if (set === undefined) return false;
    const current = Math.floor(atMs / 1000 / DEFAULT_PERIOD_S);
    for (const used of set) if (used < current - 2) set.delete(used);
    return set.has(step);
  };

  const consumeStep = (accountId: string, step: number): void => {
    const set = usedSteps.get(accountId) ?? new Set<number>();
    set.add(step);
    usedSteps.set(accountId, set);
  };

  return {
    authenticate(rawToken, _code, atIso = now()) {
      if (accounts.length > 0) {
        const given = rawToken ?? '';
        const session = resolveSession(given, atIso);
        if (session.status === 'expired') return { ok: false, reason: 'unauthorized', message: '会话已过期，请重新登录' };
        if (session.status === 'ok') {
          const account = byId.get(session.accountId);
          if (account === undefined) return { ok: false, reason: 'unauthorized', message: '口令不对' };
          if (revoked.has(account.id)) return { ok: false, reason: 'revoked', message: '令牌已吊销' };
          return { ok: true, role: account.role, accountId: account.id };
        }
        const account = accounts.find((candidate) => tokenMatches(candidate, given));
        if (!account) return { ok: false, reason: 'unauthorized', message: '口令不对' };
        if (revoked.has(account.id)) return { ok: false, reason: 'revoked', message: '令牌已吊销' };
        if (account.totpSecret !== undefined) {
          return { ok: false, reason: 'totp_required', message: '请先通过 POST /api/session 或 WebSocket 登录换取会话令牌' };
        }
        return { ok: true, role: account.role, accountId: account.id };
      }
      if (options.token === undefined || options.token === '') {
        return { ok: true, role: 'owner', legacy: true };
      }
      if (rawToken === undefined || !sameSecret(rawToken, options.token)) {
        return { ok: false, reason: 'unauthorized', message: '口令不对' };
      }
      return { ok: true, role: 'owner', legacy: true };
    },
    startSession(rawToken, code, atIso = now()) {
      if (accounts.length > 0) {
        const given = rawToken ?? '';
        const session = resolveSession(given, atIso);
        if (session.status === 'expired') return { ok: false, reason: 'unauthorized', message: '会话已过期，请重新登录' };
        if (session.status === 'ok') {
          const account = byId.get(session.accountId);
          if (account === undefined) return { ok: false, reason: 'unauthorized', message: '口令不对' };
          if (revoked.has(account.id)) return { ok: false, reason: 'revoked', message: '令牌已吊销' };
          return {
            ok: true, role: account.role, accountId: account.id,
            session: given, sessionExpiresAt: isoOf(session.expiresAtMs),
          };
        }
        const account = accounts.find((candidate) => tokenMatches(candidate, given));
        if (!account) return { ok: false, reason: 'unauthorized', message: '口令不对' };
        if (revoked.has(account.id)) return { ok: false, reason: 'revoked', message: '令牌已吊销' };
        if (account.totpSecret === undefined) {
          return { ok: true, role: account.role, accountId: account.id };
        }
        const at = Date.parse(atIso);
        const atMs = Number.isFinite(at) ? at : Date.parse(now());
        const remaining = lockedFor(account.id, atMs);
        if (remaining !== undefined) return { ok: false, reason: 'locked', message: `尝试过于频繁，请 ${Math.ceil(remaining / 1000)} 秒后再试` };
        if (code === undefined || code.trim() === '') return { ok: false, reason: 'totp_required', message: '需要动态验证码' };
        const invalidCode = (): { ok: false; reason: 'totp_invalid'; message: string } => {
          recordFailure(account.id, atMs); return { ok: false, reason: 'totp_invalid', message: '动态验证码不正确或已过期' };
        };
        if (!Number.isFinite(at)) return invalidCode();
        const step = verifyTotpStep(account.totpSecret, code, at);
        if (step === undefined) return invalidCode();
        if (stepAlreadyUsed(account.id, step, atMs)) {
          recordFailure(account.id, atMs);
          return { ok: false, reason: 'totp_invalid', message: '动态验证码已使用，请等待下一个验证码' };
        }
        consumeStep(account.id, step);
        failures.delete(account.id);
        const sessionToken = randomBytes(32).toString('base64url');
        const expiresAtMs = at + sessionTtlMs;
        sessions.set(hashToken(sessionToken), { accountId: account.id, expiresAtMs });
        for (const [hash, entry] of sessions) if (entry.expiresAtMs <= atMs) sessions.delete(hash);
        authState.save();
        return {
          ok: true, role: account.role, accountId: account.id,
          session: sessionToken, sessionExpiresAt: isoOf(expiresAtMs),
        };
      }
      if (options.token === undefined || options.token === '') {
        return { ok: true, role: 'owner', legacy: true };
      }
      if (rawToken === undefined || !sameSecret(rawToken, options.token)) {
        return { ok: false, reason: 'unauthorized', message: '口令不对' };
      }
      return { ok: true, role: 'owner', legacy: true };
    },
    createAccount(input, by, atIso = now()) {
      if (!accountsMode || credentialsFile === undefined) return unavailable();
      const id = input.id.trim();
      if (!/^\S{1,64}$/.test(id)) return invalid('账号 id 需为 1–64 个非空白字符');
      if (!isRole(input.role)) return invalid('角色只能是 owner/caregiver/guest');
      let name: string | undefined;
      if (input.name !== undefined) {
        const trimmed = input.name.trim();
        if (trimmed.length > 64) return invalid('账号名称不能超过 64 个字符');
        if (trimmed !== '') name = trimmed;
      }
      if (accounts.some((account) => account.id === id)) return { ok: false, error: 'exists', message: `账号 ${id} 已存在` };
      const token = randomBytes(32).toString('base64url');
      const tokenSalt = randomBytes(16).toString('hex');
      const totpSecret = input.totpEnabled === true ? newSecret() : undefined;
      const record: AccountRecord = {
        id, ...(name === undefined ? {} : { name }), role: input.role,
        tokenHash: hashCredential(tokenSalt, token), tokenSalt,
        ...(totpSecret === undefined ? {} : { totpSecret }),
      };
      const result = commit(() => {
        accounts.push(record);
      }, () => {
        journal.audit('account.created', {
          id, by: actorOf(by), role: record.role, totpRequired: record.totpSecret !== undefined, at: atIso,
        });
      });
      if (!result.ok) return result;
      return { ok: true, account: summaryOf(record), token, ...(totpSecret === undefined ? {} : { totpSecret }) };
    },
    updateAccount(id, patch, by, atIso = now()) {
      if (!accountsMode || credentialsFile === undefined) return unavailable();
      const account = findAccount(id);
      if (account === undefined) return { ok: false, error: 'not_found', message: `没有账号 ${id}` };
      const hasName = Object.prototype.hasOwnProperty.call(patch, 'name');
      let nextName: string | undefined = account.name;
      if (hasName) {
        if (patch.name === null || patch.name === undefined) nextName = undefined;
        else {
          const trimmed = patch.name.trim();
          if (trimmed.length > 64) return invalid('账号名称不能超过 64 个字符');
          nextName = trimmed === '' ? undefined : trimmed;
        }
      }
      let nextRole = account.role;
      if (patch.role !== undefined) {
        if (!isRole(patch.role)) return invalid('角色只能是 owner/caregiver/guest');
        nextRole = patch.role;
      }
      if (nextRole !== 'owner' && account.role === 'owner' && !revoked.has(id) && activeOwners() <= 1) {
        return { ok: false, error: 'last_owner', message: '不能降级最后一个有效所有者' };
      }
      const nameChanged = hasName && nextName !== account.name;
      const roleChanged = nextRole !== account.role;
      if (!nameChanged && !roleChanged) return { ok: true, account: summaryOf(account) };
      const result = commit(() => {
        if (nameChanged) {
          if (nextName === undefined) delete account.name;
          else account.name = nextName;
        }
        account.role = nextRole;
      }, () => {
        journal.audit('account.updated', {
          id, by: actorOf(by),
          ...(roleChanged ? { role: nextRole } : {}),
          ...(nameChanged ? { name: nextName ?? null } : {}),
          at: atIso,
        });
      });
      if (!result.ok) return result;
      return { ok: true, account: summaryOf(account) };
    },
    rotateAccountToken(id, by, atIso = now()) {
      if (!accountsMode || credentialsFile === undefined) return unavailable();
      const account = findAccount(id);
      if (account === undefined) return { ok: false, error: 'not_found', message: `没有账号 ${id}` };
      const token = randomBytes(32).toString('base64url');
      const tokenSalt = randomBytes(16).toString('hex');
      const tokenHash = hashCredential(tokenSalt, token);
      const result = commit(() => {
        account.tokenSalt = tokenSalt;
        account.tokenHash = tokenHash;
        delete account.token;
        invalidateSessions(id);
      }, () => {
        journal.audit('account.token_rotated', { id, by: actorOf(by), at: atIso });
      });
      if (!result.ok) return result;
      return { ok: true, account: summaryOf(account), token };
    },
    setAccountTotp(id, action, by, atIso = now()) {
      if (!accountsMode || credentialsFile === undefined) return unavailable();
      const account = findAccount(id);
      if (account === undefined) return { ok: false, error: 'not_found', message: `没有账号 ${id}` };
      if (action === 'enable') {
        if (account.totpSecret !== undefined) return invalid('该账号已启用动态验证码；如需更换请重新生成');
        const totpSecret = newSecret();
        const result = commit(() => {
          account.totpSecret = totpSecret;
          invalidateSessions(id);
        }, () => {
          journal.audit('account.totp_enabled', { id, by: actorOf(by), at: atIso });
        });
        if (!result.ok) return result;
        return { ok: true, account: summaryOf(account), totpSecret };
      }
      if (action === 'rotate') {
        if (account.totpSecret === undefined) return invalid('该账号尚未启用动态验证码');
        const totpSecret = newSecret();
        const result = commit(() => {
          account.totpSecret = totpSecret;
          invalidateSessions(id);
        }, () => {
          journal.audit('account.totp_rotated', { id, by: actorOf(by), at: atIso });
        });
        if (!result.ok) return result;
        return { ok: true, account: summaryOf(account), totpSecret };
      }
      if (action === 'disable') {
        if (account.totpSecret === undefined) return invalid('该账号尚未启用动态验证码');
        const result = commit(() => {
          delete account.totpSecret;
          invalidateSessions(id);
        }, () => {
          journal.audit('account.totp_disabled', { id, by: actorOf(by), at: atIso });
        });
        if (!result.ok) return result;
        return { ok: true, account: summaryOf(account) };
      }
      return invalid('动态验证码操作只能是 enable/rotate/disable');
    },
    accounts() {
      return accounts.map(summaryOf);
    },
    revokeAccount(id, by) {
      if (!accounts.some((account) => account.id === id)) return false;
      if (revoked.has(id)) return true;
      const entry = { at: now(), by: by.trim() || 'unknown' };
      revoked.set(id, entry);
      // The revocation stands even without its audit line; the caller is told that the line is missing.
      return journal.audit('token.revoked', { id, by: entry.by, at: entry.at });
    },
    isRevoked(id) {
      return revoked.has(id);
    },
  };
}
