// F12-03 / NFR-S 数据目录单实例锁（WU-085）：.hearth.lock 独占创建、存活持有者与异主机 fail-closed、
// 死 PID/非法锁失效清理、token 安全释放，以及 main.ts 进程层同一 dataDir 第二实例拒绝启动与 --no-data-lock。
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { hostname as osHostname, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { acquireDataDirLock, DATA_DIR_LOCK_FILE, type DataDirLockInfo } from '../src/dataDirLock.ts';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const freshDir = (): string => mkdtempSync(join(tmpdir(), 'hearth-f12-lock-'));
const lockPathOf = (dir: string): string => join(dir, DATA_DIR_LOCK_FILE);
const lockInfo = (dir: string): DataDirLockInfo => JSON.parse(readFileSync(lockPathOf(dir), 'utf8')) as DataDirLockInfo;
const writeLock = (dir: string, value: unknown): void => {
  writeFileSync(lockPathOf(dir), typeof value === 'string' ? value : JSON.stringify(value), 'utf8');
};
const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

test('F12-03 data-dir lock acquires exclusively, reports the holder and releases only its own lock', () => {
  const dir = freshDir();
  const first = acquireDataDirLock(dir);
  assert.equal(first.ok, true);
  assert.ok(first.ok);
  assert.equal(first.staleRemoved, false);
  assert.equal(first.path, lockPathOf(dir));
  assert.equal(existsSync(first.path), true);
  const stored = lockInfo(dir);
  assert.equal(stored.pid, process.pid);
  assert.equal(stored.hostname, osHostname());
  assert.match(stored.token, /^[0-9a-f]{32}$/);
  assert.equal(typeof stored.startedAt, 'string');

  const second = acquireDataDirLock(dir);
  assert.equal(second.ok, false);
  if (!second.ok) {
    assert.equal(second.reason, 'locked');
    assert.equal(second.holder?.pid, process.pid);
    assert.equal(second.holder?.token, stored.token);
    assert.match(second.message, /数据目录已被另一个网关进程占用/);
    assert.match(second.message, /--no-data-lock/);
  }
  assert.equal(first.lock.release(), true);
  assert.equal(existsSync(first.path), false);
  assert.equal(first.lock.release(), false, 'releasing twice returns false');
  const third = acquireDataDirLock(dir);
  assert.equal(third.ok, true);
  if (third.ok) {
    assert.notEqual(third.lock.info.token, stored.token);
    assert.equal(third.lock.release(), true);
  }

  const dir2 = freshDir();
  const lock = acquireDataDirLock(dir2);
  assert.equal(lock.ok, true);
  if (lock.ok) {
    writeLock(dir2, { pid: 123, hostname: osHostname(), token: 'someone-else', startedAt: '2026-12-17T00:00:00.000Z' });
    assert.equal(lock.lock.release(), false, 'a replaced lock is never deleted');
    assert.equal(existsSync(lockPathOf(dir2)), true);
    unlinkSync(lockPathOf(dir2));
  }
});

test('F12-03 data-dir lock fails closed for live or remote holders and clears stale or malformed locks', async () => {
  const aliveDir = freshDir();
  writeLock(aliveDir, { pid: process.pid, hostname: osHostname(), token: 'alive', startedAt: '2026-12-17T00:00:00.000Z' });
  const alive = acquireDataDirLock(aliveDir);
  assert.equal(alive.ok, false);
  if (!alive.ok) {
    assert.equal(alive.reason, 'locked');
    assert.equal(alive.holder?.token, 'alive');
  }
  assert.equal(lockInfo(aliveDir).token, 'alive', 'a live holder lock is never replaced');

  const remoteDir = freshDir();
  writeLock(remoteDir, { pid: 1, hostname: 'other-host.example', token: 'remote', startedAt: '2026-12-17T00:00:00.000Z' });
  const remote = acquireDataDirLock(remoteDir);
  assert.equal(remote.ok, false);
  if (!remote.ok) {
    assert.equal(remote.reason, 'locked');
    assert.equal(remote.holder?.hostname, 'other-host.example');
    assert.match(remote.message, /other-host\.example/);
  }
  assert.equal(lockInfo(remoteDir).token, 'remote', 'remote-host locks are not removed');

  const child = spawn(process.execPath, ['-e', 'process.exit(0)'], { stdio: 'ignore' });
  await new Promise<void>((resolve) => child.once('exit', () => resolve()));
  const deadPid = child.pid;
  assert.ok(deadPid !== undefined);
  await wait(50);
  const staleDir = freshDir();
  writeLock(staleDir, { pid: deadPid, hostname: osHostname(), token: 'dead', startedAt: '2026-12-17T00:00:00.000Z' });
  const stale = acquireDataDirLock(staleDir);
  assert.equal(stale.ok, true);
  if (stale.ok) {
    assert.equal(stale.staleRemoved, true);
    assert.equal(stale.lock.info.pid, process.pid);
    assert.notEqual(stale.lock.info.token, 'dead');
    assert.equal(lockInfo(staleDir).pid, process.pid);
    assert.equal(stale.lock.release(), true);
  }

  const malformedDir = freshDir();
  writeLock(malformedDir, 'not json');
  const malformed = acquireDataDirLock(malformedDir);
  assert.equal(malformed.ok, true);
  if (malformed.ok) {
    assert.equal(malformed.staleRemoved, true);
    assert.equal(lockInfo(malformedDir).pid, process.pid);
    assert.equal(malformed.lock.release(), true);
  }

  const partialDir = freshDir();
  writeLock(partialDir, { pid: 'nope', hostname: osHostname(), token: '', startedAt: 1 });
  const partial = acquireDataDirLock(partialDir);
  assert.equal(partial.ok, true);
  if (partial.ok) {
    assert.equal(partial.staleRemoved, true);
    assert.equal(partial.lock.release(), true);
  }
});

interface HubProc {
  child: ChildProcess;
  output: () => { out: string; err: string };
  waitFor: (text: string, timeoutMs?: number) => Promise<void>;
  waitExit: (timeoutMs?: number) => Promise<{ code: number | null; signal: NodeJS.Signals | null }>;
  stop: () => Promise<void>;
}

const spawnMain = (args: string[], env: NodeJS.ProcessEnv = {}): HubProc => {
  const child = spawn(process.execPath, ['apps/hub/src/main.ts', ...args], {
    cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, ...env },
  });
  let out = '';
  let err = '';
  child.stdout?.setEncoding('utf8');
  child.stdout?.on('data', (chunk: string) => { out += chunk; });
  child.stderr?.setEncoding('utf8');
  child.stderr?.on('data', (chunk: string) => { err += chunk; });
  let exitInfo: { code: number | null; signal: NodeJS.Signals | null } | undefined;
  const exitPromise = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) => {
    child.once('exit', (code, signal) => { exitInfo = { code, signal }; resolve(exitInfo); });
  });
  return {
    child,
    output: () => ({ out, err }),
    async waitFor(text, timeoutMs = 20000) {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        if (out.includes(text)) return;
        if (exitInfo !== undefined) throw new Error(`进程提前退出（code=${exitInfo.code}）：${err || out}`);
        await wait(25);
      }
      throw new Error(`等待输出超时「${text}」：out=${out.slice(-400)} err=${err.slice(-400)}`);
    },
    waitExit(timeoutMs = 20000) {
      return Promise.race([
        exitPromise,
        new Promise<never>((_, reject) => setTimeout(() => reject(new Error(`等待退出超时：${out} ${err}`)), timeoutMs)),
      ]);
    },
    async stop() {
      if (exitInfo === undefined) child.kill();
      await Promise.race([exitPromise, wait(5000)]);
    },
  };
};

test('F12-03 main.ts refuses a second hub on the same data directory, recovers after exit and honours --no-data-lock', async () => {
  const dir = freshDir();
  const baseArgs = ['--port', '0', '--host', '127.0.0.1', '--token', 'lock-token', '--drill', 'none', '--data', dir];
  const first = spawnMain(baseArgs);
  try {
    await first.waitFor('Hearth 网关已启动');
    await first.waitFor('数据目录锁：已获取');
    assert.equal(existsSync(lockPathOf(dir)), true);
    assert.equal(lockInfo(dir).pid, first.child.pid);

    const second = spawnMain(baseArgs);
    const secondExit = await second.waitExit();
    assert.equal(secondExit.code, 1);
    assert.match(second.output().err, /数据目录已被另一个网关进程占用/);
    assert.match(second.output().err, /--no-data-lock/);
    assert.equal(second.output().out.includes('Hearth 网关已启动'), false, 'the second hub does not start');
  } finally {
    await first.stop();
  }

  const third = spawnMain(baseArgs);
  try {
    await third.waitFor('Hearth 网关已启动');
    assert.equal(lockInfo(dir).pid, third.child.pid, 'a new hub can start after the previous one exits');
  } finally {
    await third.stop();
  }
  // On POSIX SIGTERM runs the stop handler and removes the lock; on Windows kill terminates without handlers,
  // leaving a stale lock that the next hub must recognize and replace.
  const fourth = spawnMain(baseArgs);
  try {
    await fourth.waitFor('Hearth 网关已启动');
    assert.equal(lockInfo(dir).pid, fourth.child.pid, 'stale locks after an abrupt exit are replaced');
  } finally {
    await fourth.stop();
  }

  const unlockedDir = freshDir();
  writeLock(unlockedDir, { pid: process.pid, hostname: osHostname(), token: 'kept', startedAt: '2026-12-17T00:00:00.000Z' });
  const unlocked = spawnMain([
    '--port', '0', '--host', '127.0.0.1', '--token', 'lock-token', '--drill', 'none', '--data', unlockedDir, '--no-data-lock',
  ]);
  try {
    await unlocked.waitFor('Hearth 网关已启动');
    assert.equal(unlocked.output().out.includes('数据目录锁：已获取'), false);
    assert.equal(lockInfo(unlockedDir).token, 'kept', '--no-data-lock neither checks nor rewrites the lock file');
  } finally {
    await unlocked.stop();
  }

  const envDir = freshDir();
  const envUnlocked = spawnMain([
    '--port', '0', '--host', '127.0.0.1', '--token', 'lock-token', '--drill', 'none', '--data', envDir,
  ], { HEARTH_NO_DATA_LOCK: '1' });
  try {
    await envUnlocked.waitFor('Hearth 网关已启动');
    assert.equal(existsSync(lockPathOf(envDir)), false, 'HEARTH_NO_DATA_LOCK=1 disables the lock file');
  } finally {
    await envUnlocked.stop();
  }
});
