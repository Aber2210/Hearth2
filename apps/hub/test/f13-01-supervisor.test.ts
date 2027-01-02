// F13-01 process supervisor: restart crashed children with bounded backoff, stop cleanly, and wire `--watchdog`
// so a killed gateway child comes back automatically (audited) while an orphaned child stops with its parent.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { startSupervisor, type SupervisorEvent } from '../src/supervisor.ts';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
const freshDir = (): string => mkdtempSync(join(tmpdir(), 'hearth-f13-01-sup-'));
const lines = (file: string): string[] => (existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter((line) => line.length > 0) : []);
const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const until = async <T>(check: () => T | undefined | Promise<T | undefined>, timeoutMs: number, label: string): Promise<T> => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await check();
    if (value !== undefined) return value;
    await wait(25);
  }
  throw new Error(`timeout waiting for ${label}`);
};
const freePort = (): Promise<number> => new Promise((resolve, reject) => {
  const server = createServer();
  server.once('error', reject);
  server.listen(0, '127.0.0.1', () => {
    const address = server.address();
    const port = typeof address === 'object' && address !== null ? address.port : 0;
    server.close(() => resolve(port));
  });
});

const childScript = (alwaysCrash: boolean): string => `const { appendFileSync, readFileSync } = require('node:fs');
const file = process.env.COUNTER_FILE;
let n = 0;
try { n = Number(readFileSync(file, 'utf8').trim().split('\\n').pop()) || 0; } catch {}
appendFileSync(file, String(n + 1) + '\\n');
if (${alwaysCrash ? 'true' : 'n + 1 < 2'}) process.exit(1);
setInterval(() => {}, 1000);`;

test('F13-01 supervisor restarts a crashed child once, reports events and stops a healthy child', async () => {
  const dir = freshDir();
  const counter = join(dir, 'counter.txt');
  const events: SupervisorEvent[] = [];
  const supervisor = startSupervisor({
    command: process.execPath,
    args: ['-e', childScript(false)],
    env: { ...process.env, COUNTER_FILE: counter },
    restartDelayMs: 20,
    maxRestartDelayMs: 40,
    handleSignals: false,
    onEvent: (event) => events.push(event),
  });
  try {
    await until(() => (lines(counter).length === 2 && supervisor.restarts === 1 && supervisor.pid !== undefined ? true : undefined), 15000, 'child restart');
    assert.deepEqual(events.filter((event) => event.kind === 'child_started').map((event) => event.attempt), [1, 2]);
    const exited = events.find((event) => event.kind === 'child_exited');
    assert.equal(exited?.attempt, 1);
    assert.equal(exited?.code, 1);
    const scheduled = events.find((event) => event.kind === 'restart_scheduled');
    assert.equal(scheduled?.attempt, 2);
    assert.equal(scheduled?.delayMs, 20);
    assert.ok(supervisor.pid !== undefined && supervisor.pid > 0);
    await supervisor.stop();
    const summary = await supervisor.wait();
    assert.equal(summary.reason, 'stopped');
    assert.equal(summary.restarts, 1);
    assert.equal(events.filter((event) => event.kind === 'supervisor_stopped').length, 1);
  } finally {
    await supervisor.stop();
  }
});

test('F13-01 supervisor honours maxRestarts and stops restarting a crash loop', async () => {
  const dir = freshDir();
  const counter = join(dir, 'counter.txt');
  const events: SupervisorEvent[] = [];
  const supervisor = startSupervisor({
    command: process.execPath,
    args: ['-e', childScript(true)],
    env: { ...process.env, COUNTER_FILE: counter },
    restartDelayMs: 5,
    maxRestartDelayMs: 10,
    maxRestarts: 2,
    handleSignals: false,
    onEvent: (event) => events.push(event),
  });
  const summary = await supervisor.wait();
  assert.equal(summary.reason, 'max_restarts');
  assert.equal(summary.restarts, 2);
  assert.equal(summary.lastExitCode, 1);
  await until(() => (lines(counter).length === 3 ? true : undefined), 5000, 'three child launches');
  assert.equal(events.filter((event) => event.kind === 'child_started').length, 3);
  assert.equal(events.filter((event) => event.kind === 'restart_scheduled').length, 2);
  assert.deepEqual(events.filter((event) => event.kind === 'restart_scheduled').map((event) => event.delayMs), [5, 10]);
});

test('F13-01 --watchdog revives a killed gateway child, audits the restart, verifies the chain and leaves no orphan', async () => {
  const port = await freePort();
  const dataDir = freshDir();
  const lockFile = join(dataDir, '.hearth.lock');
  const seen = new Set<number>();
  let out = '';
  let err = '';
  const parent = spawn(process.execPath, [
    'apps/hub/src/main.ts', '--watchdog', '--port', String(port), '--data', dataDir, '--token', 'wd-token', '--drill', 'none',
  ], { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env } });
  parent.stdout.setEncoding('utf8');
  parent.stdout.on('data', (chunk: string) => { out += chunk; });
  parent.stderr.setEncoding('utf8');
  parent.stderr.on('data', (chunk: string) => { err += chunk; });
  const lockPid = (): number | undefined => {
    try {
      const parsed = JSON.parse(readFileSync(lockFile, 'utf8')) as { pid?: unknown };
      return typeof parsed.pid === 'number' ? parsed.pid : undefined;
    } catch {
      return undefined;
    }
  };
  const health = async (): Promise<boolean> => {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/api/health`, { headers: { authorization: 'Bearer wd-token' } });
      if (response.status !== 200) return false;
      const body = await response.json() as { ok?: boolean };
      return body.ok === true;
    } catch {
      return false;
    }
  };
  try {
    await until(async () => ((await health()) && lockPid() !== undefined ? true : undefined), 20000, 'first gateway child');
    const firstPid = lockPid();
    assert.ok(firstPid !== undefined && firstPid > 0);
    seen.add(firstPid);
    assert.match(out, /看门狗：已启用进程级 supervisor/);
    assert.equal(err.includes('看门狗：'), false, err);

    process.kill(firstPid, 'SIGKILL');
    const secondPid = await until(async () => {
      const pid = lockPid();
      if (pid === undefined || pid === firstPid) return undefined;
      return (await health()) ? pid : undefined;
    }, 20000, 'restarted gateway child');
    seen.add(secondPid);
    assert.notEqual(secondPid, firstPid);
    assert.match(out, /看门狗：.*重启子进程/);

    const verify = await fetch(`http://127.0.0.1:${port}/api/audit/verify`, { headers: { authorization: 'Bearer wd-token' } });
    assert.equal(verify.status, 200);
    assert.equal(((await verify.json()) as { ok: boolean }).ok, true);
    const logs = await fetch(`http://127.0.0.1:${port}/api/ops/logs?kind=audit&limit=50`, { headers: { authorization: 'Bearer wd-token' } });
    assert.equal(logs.status, 200);
    const body = await logs.json() as { lines: Array<{ kind: string; data: Record<string, unknown> }> };
    const restartAudit = body.lines.find((line) => line.kind === 'ops.supervisor_restart');
    assert.ok(restartAudit);
    assert.equal(restartAudit.data.attempt, 2);
    assert.equal(restartAudit.data.delayMs, 500);

    // Abruptly killing the supervisor must not leave the child running: it watches the parent PID.
    parent.kill('SIGKILL');
    await until(async () => {
      if (alive(secondPid)) return undefined;
      if (!existsSync(lockFile)) return true;
      // If the platform kills the grandchild abruptly with the parent, only a stale lock may remain.
      try {
        const holder = JSON.parse(readFileSync(lockFile, 'utf8')) as { pid?: unknown };
        return typeof holder.pid === 'number' && !alive(holder.pid) ? true : undefined;
      } catch {
        return true;
      }
    }, 10000, 'child self-stop after parent death');
  } finally {
    try {
      parent.kill('SIGKILL');
    } catch {
      // already gone
    }
    const last = lockPid();
    if (last !== undefined) seen.add(last);
    for (const pid of seen) {
      if (alive(pid)) {
        try {
          process.kill(pid, 'SIGKILL');
        } catch {
          // already gone
        }
      }
    }
    await wait(100);
  }
});
