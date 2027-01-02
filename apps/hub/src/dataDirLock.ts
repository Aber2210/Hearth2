// Single-instance data-directory lock (WU-085): one hub process at a time owns a dataDir so auth-state.json,
// credentials.json, notify-*.json, replay.jsonl and the journal are never written concurrently by two instances.
// This is mutual exclusion, not shared storage: stale locks from the same host with a dead pid (or malformed
// lock files) are replaced; locks held on another host fail closed because liveness cannot be checked remotely.

import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { hostname as osHostname } from 'node:os';
import { join } from 'node:path';

export const DATA_DIR_LOCK_FILE = '.hearth.lock';

export interface DataDirLockInfo {
  pid: number;
  hostname: string;
  /** Random per-acquisition token so a lock owner never deletes a lock another process acquired later. */
  token: string;
  startedAt: string;
}

export interface DataDirLock {
  readonly path: string;
  readonly info: DataDirLockInfo;
  /** True when an unusable/expired lock file was removed before this acquisition succeeded. */
  readonly staleRemoved: boolean;
  /** Remove the lock file only when it still carries this acquisition's token; false when gone/replaced. */
  release(): boolean;
}

export type AcquireDataDirLockResult =
  | { ok: true; lock: DataDirLock; path: string; staleRemoved: boolean }
  | { ok: false; reason: 'locked' | 'error'; message: string; holder?: DataDirLockInfo };

const parseLock = (text: string): DataDirLockInfo | undefined => {
  try {
    const value: unknown = JSON.parse(text);
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined;
    const record = value as Record<string, unknown>;
    if (typeof record.pid !== 'number' || !Number.isInteger(record.pid) || record.pid <= 0) return undefined;
    if (typeof record.hostname !== 'string' || record.hostname === '') return undefined;
    if (typeof record.token !== 'string' || record.token === '') return undefined;
    if (typeof record.startedAt !== 'string') return undefined;
    return { pid: record.pid, hostname: record.hostname, token: record.token, startedAt: record.startedAt };
  } catch {
    return undefined;
  }
};

const pidAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // ESRCH means no such process; EPERM (or anything else) is treated as alive to stay fail-closed.
    return (error as NodeJS.ErrnoException).code !== 'ESRCH';
  }
};

const lockMessage = (path: string, holder: DataDirLockInfo | undefined): string => {
  const who = holder === undefined ? '未知持有者' : `${holder.hostname} pid=${holder.pid}`;
  return `数据目录已被另一个网关进程占用（${who}，锁文件 ${path}）；如确认无进程使用可删除该锁文件，或使用 --no-data-lock 关闭数据目录锁`;
};

export type DataDirLockInspection =
  | { state: 'absent'; path: string }
  | { state: 'unreadable'; path: string }
  | { state: 'malformed'; path: string }
  | {
    state: 'held'; path: string; holder: DataDirLockInfo;
    /** Same host and the pid still exists. */
    alive: boolean;
    sameHost: boolean;
  };

/** Read the lock file without modifying it (used by install preflight and diagnostics). */
export function inspectDataDirLock(dataDir: string): DataDirLockInspection {
  const lockPath = join(dataDir, DATA_DIR_LOCK_FILE);
  let text: string;
  try {
    text = readFileSync(lockPath, 'utf8');
  } catch (error) {
    return {
      state: (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'absent' : 'unreadable',
      path: lockPath,
    };
  }
  const holder = parseLock(text);
  if (holder === undefined) return { state: 'malformed', path: lockPath };
  const sameHost = holder.hostname === osHostname();
  return { state: 'held', path: lockPath, holder, sameHost, alive: sameHost ? pidAlive(holder.pid) : true };
}

export function acquireDataDirLock(dataDir: string): AcquireDataDirLockResult {
  try {
    mkdirSync(dataDir, { recursive: true });
  } catch (error) {
    return {
      ok: false, reason: 'error',
      message: `无法创建数据目录：${error instanceof Error ? error.message : '未知错误'}`,
    };
  }
  const lockPath = join(dataDir, DATA_DIR_LOCK_FILE);
  const info: DataDirLockInfo = {
    pid: process.pid,
    hostname: osHostname(),
    token: randomBytes(16).toString('hex'),
    startedAt: new Date().toISOString(),
  };
  let staleRemoved = false;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      writeFileSync(lockPath, JSON.stringify(info), { mode: 0o600, flag: 'wx' });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') {
        return {
          ok: false, reason: 'error',
          message: `无法写入数据目录锁文件 ${lockPath}：${error instanceof Error ? error.message : '未知错误'}`,
        };
      }
      let holder: DataDirLockInfo | undefined;
      try {
        holder = parseLock(readFileSync(lockPath, 'utf8'));
      } catch {
        holder = undefined;
      }
      if (holder !== undefined && (holder.hostname !== info.hostname || pidAlive(holder.pid))) {
        return { ok: false, reason: 'locked', message: lockMessage(lockPath, holder), holder };
      }
      try {
        unlinkSync(lockPath);
        staleRemoved = true;
      } catch (unlinkError) {
        if ((unlinkError as NodeJS.ErrnoException).code !== 'ENOENT') {
          return {
            ok: false, reason: 'locked', message: lockMessage(lockPath, holder),
            ...(holder === undefined ? {} : { holder }),
          };
        }
      }
      continue;
    }
    let released = false;
    const lock: DataDirLock = {
      path: lockPath,
      info,
      staleRemoved,
      release() {
        if (released) return false;
        try {
          const current = parseLock(readFileSync(lockPath, 'utf8'));
          if (current === undefined || current.token !== info.token || current.pid !== info.pid || current.hostname !== info.hostname) {
            return false;
          }
          unlinkSync(lockPath);
          released = true;
          return true;
        } catch {
          return false;
        }
      },
    };
    return { ok: true, lock, path: lockPath, staleRemoved };
  }
  return { ok: false, reason: 'locked', message: lockMessage(lockPath, undefined) };
}
