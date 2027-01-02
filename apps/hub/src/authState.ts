// Persisted authentication state for multi-account hubs (F12-03 / NFR-S3): session token hashes (never raw tokens),
// consumed TOTP steps and login failure/lockout counters in dataDir/auth-state.json. Malformed state fails closed.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

export interface SessionRecord {
  accountId: string;
  expiresAtMs: number;
}

export interface FailureRecord {
  count: number;
  windowStartMs: number;
  lockedUntilMs?: number;
}

interface PersistedState {
  version: 1;
  sessions: Array<{ hash: string; accountId: string; expiresAtMs: number }>;
  usedSteps: Record<string, number[]>;
  failures: Record<string, FailureRecord>;
}

export interface AuthStateStore {
  readonly sessions: Map<string, SessionRecord>;
  readonly usedSteps: Map<string, Set<number>>;
  readonly failures: Map<string, FailureRecord>;
  /** Atomically write the current state; write errors are reported once via onError and never interrupt auth. */
  save(): void;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const isFiniteNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
const isAccountId = (value: unknown): value is string => typeof value === 'string' && value.trim() !== '';

function loadFile(file: string): PersistedState {
  if (!existsSync(file)) return { version: 1, sessions: [], usedSteps: {}, failures: {} };
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    throw new Error('认证状态文件不是合法的 JSON');
  }
  if (!isRecord(raw) || raw.version !== 1 || !Array.isArray(raw.sessions) || !isRecord(raw.usedSteps) || !isRecord(raw.failures)) {
    throw new Error('认证状态文件版本或结构不正确');
  }
  const sessions = raw.sessions.map((entry, index) => {
    if (!isRecord(entry) || typeof entry.hash !== 'string' || !/^[0-9a-f]{64}$/.test(entry.hash)
      || !isAccountId(entry.accountId) || !isFiniteNumber(entry.expiresAtMs)) {
      throw new Error(`认证状态文件 sessions[${index}] 不合法`);
    }
    return { hash: entry.hash, accountId: entry.accountId, expiresAtMs: entry.expiresAtMs };
  });
  const usedSteps: Record<string, number[]> = {};
  for (const [accountId, value] of Object.entries(raw.usedSteps)) {
    if (!isAccountId(accountId) || !Array.isArray(value) || !value.every((step) => Number.isInteger(step))) {
      throw new Error(`认证状态文件 usedSteps.${accountId} 不合法`);
    }
    usedSteps[accountId] = value as number[];
  }
  const failures: Record<string, FailureRecord> = {};
  for (const [accountId, value] of Object.entries(raw.failures)) {
    if (!isAccountId(accountId) || !isRecord(value) || !Number.isInteger(value.count) || (value.count as number) < 1
      || !isFiniteNumber(value.windowStartMs)
      || (value.lockedUntilMs !== undefined && !isFiniteNumber(value.lockedUntilMs))) {
      throw new Error(`认证状态文件 failures.${accountId} 不合法`);
    }
    failures[accountId] = {
      count: value.count as number,
      windowStartMs: value.windowStartMs,
      ...(value.lockedUntilMs === undefined ? {} : { lockedUntilMs: value.lockedUntilMs }),
    };
  }
  return { version: 1, sessions, usedSteps, failures };
}

export function createAuthStateStore(file: string | undefined, onError?: (message: string) => void): AuthStateStore {
  const sessions = new Map<string, SessionRecord>();
  const usedSteps = new Map<string, Set<number>>();
  const failures = new Map<string, FailureRecord>();
  if (file !== undefined) {
    const loaded = loadFile(file);
    for (const entry of loaded.sessions) sessions.set(entry.hash, { accountId: entry.accountId, expiresAtMs: entry.expiresAtMs });
    for (const [accountId, steps] of Object.entries(loaded.usedSteps)) usedSteps.set(accountId, new Set(steps));
    for (const [accountId, record] of Object.entries(loaded.failures)) failures.set(accountId, record);
  }
  let failed = false;
  let counter = 0;
  const save = (): void => {
    if (file === undefined) return;
    try {
      const snapshot: PersistedState = {
        version: 1,
        sessions: [...sessions].map(([hash, session]) => ({ hash, ...session })),
        usedSteps: Object.fromEntries([...usedSteps].map(([accountId, steps]) => [accountId, [...steps]])),
        failures: Object.fromEntries(failures),
      };
      mkdirSync(dirname(file), { recursive: true });
      counter += 1;
      const temporary = `${file}.tmp-${process.pid}-${Date.now().toString(36)}-${counter}`;
      writeFileSync(temporary, JSON.stringify(snapshot, null, 2), { mode: 0o600 });
      renameSync(temporary, file);
      failed = false;
    } catch (error) {
      if (failed) return;
      failed = true;
      onError?.(error instanceof Error ? error.message : '认证状态写入失败');
    }
  };
  return { sessions, usedSteps, failures, save };
}
