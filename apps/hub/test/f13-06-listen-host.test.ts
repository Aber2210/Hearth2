// F13-06 listen address (WU-274, updated WU-285 D11 / ADR-035, N-09): the gateway and install preflight share one
// default rule — loopback 127.0.0.1 unless --host / HEARTH_HOST is explicitly given. URL helpers bracket IPv6
// literals and map wildcard binds to loopback so hub.url / wsUrl stay legal URLs. CLI --host overrides HEARTH_HOST.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { demoPlan, demoScene } from '../src/demo.ts';
import { runInstallPreflight } from '../src/installPreflight.ts';
import { describeListenHost, listenHost, localHostOf } from '../src/listenHost.ts';
import { createHubWithFixtureConsent as createHub } from './hubConsentFixture.ts';

const scene = demoScene();
const plan = demoPlan(scene);
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const freshDir = (): string => mkdtempSync(join(tmpdir(), 'hearth-f13-listen-'));

const freePort = (): Promise<number> => new Promise((done, reject) => {
  const server = createServer();
  server.once('error', reject);
  server.listen(0, '127.0.0.1', () => {
    const address = server.address();
    const port = typeof address === 'object' && address !== null ? address.port : 0;
    server.close(() => done(port));
  });
});

test('F13-06 listenHost defaults to 127.0.0.1 regardless of credentials; explicit host and IPv6 brackets normalized', () => {
  assert.equal(listenHost(undefined, true), '127.0.0.1');
  assert.equal(listenHost(undefined, false), '127.0.0.1');
  assert.equal(listenHost('', true), '127.0.0.1');
  assert.equal(listenHost('   ', false), '127.0.0.1');
  assert.equal(listenHost('0.0.0.0', true), '0.0.0.0', '显式 --host 0.0.0.0 仍可对外监听');
  assert.equal(listenHost('127.0.0.1', true), '127.0.0.1');
  assert.equal(listenHost('::1', false), '::1');
  assert.equal(listenHost('[::1]', false), '::1', '带括号 IPv6 输入归一化为可绑定的裸地址');

  // N-09: localHostOf produces legal URL host parts for every bind form and is idempotent on brackets.
  assert.equal(localHostOf('0.0.0.0'), '127.0.0.1');
  assert.equal(localHostOf('::'), '[::1]');
  assert.equal(localHostOf('::1'), '[::1]');
  assert.equal(localHostOf('2001:db8::1'), '[2001:db8::1]');
  assert.equal(localHostOf('[::1]'), '[::1]');
  assert.equal(localHostOf('127.0.0.1'), '127.0.0.1');

  assert.equal(describeListenHost('0.0.0.0', 'http://127.0.0.1:8787'), 'http://127.0.0.1:8787 (监听全部接口 0.0.0.0)');
  assert.equal(describeListenHost('::', 'http://[::1]:8787'), 'http://[::1]:8787 (监听全部接口 ::)');
  assert.equal(describeListenHost('127.0.0.1', 'http://127.0.0.1:8787'), 'http://127.0.0.1:8787');
});

test('F13-06 hub binds 127.0.0.1 by default even with a token, supports explicit 0.0.0.0 and IPv6 URL URLs', async () => {
  const byDefault = await createHub({ scene, plan, dataDir: freshDir(), port: 0, clock: false, token: 'shared-token' });
  try {
    assert.equal(byDefault.host, '127.0.0.1', '配置了凭据但未指定 host 时默认也只监听回环');
    assert.match(byDefault.url, /^http:\/\/127\.0\.0\.1:\d+$/);
    assert.match(byDefault.wsUrl, /^ws:\/\/127\.0\.0\.1:\d+\//);
  } finally {
    await byDefault.close();
  }

  const all = await createHub({ scene, plan, dataDir: freshDir(), port: 0, clock: false, token: 'shared-token', host: '0.0.0.0' });
  try {
    assert.equal(all.host, '0.0.0.0');
    assert.match(all.url, /^http:\/\/127\.0\.0\.1:\d+$/);
    assert.equal((await fetch(`${all.url}/api/health`, { headers: { authorization: 'Bearer shared-token' } })).status, 200);
  } finally {
    await all.close();
  }

  const v6 = await createHub({ scene, plan, dataDir: freshDir(), port: 0, clock: false, token: 'shared-token', host: '::1' });
  try {
    assert.equal(v6.host, '::1');
    assert.ok(v6.url.startsWith('http://[::1]:'), `IPv6 监听 URL 带方括号：${v6.url}`);
    assert.equal(new URL(v6.url).protocol, 'http:');
    assert.equal((await fetch(`${v6.url}/api/health`, { headers: { authorization: 'Bearer shared-token' } })).status, 200, 'IPv6 URL 可直接发起请求');
  } finally {
    await v6.close();
  }
});

test('F13-06 install preflight derives default loopback and warns only for non-loopback plaintext binds', async () => {
  const derived = await runInstallPreflight({ dataDir: freshDir(), port: 0, token: 'shared-token' });
  const tls = derived.checks.find((item) => item.id === 'tls');
  assert.equal(derived.host, '127.0.0.1');
  assert.equal(tls?.status, 'pass', '默认回环监听不做非本机明文告警');

  const external = await runInstallPreflight({ dataDir: freshDir(), port: 0, token: 'shared-token', host: '0.0.0.0' });
  assert.equal(external.host, '0.0.0.0');
  assert.equal(external.checks.find((item) => item.id === 'tls')?.status, 'warn');

  const v6 = await runInstallPreflight({ dataDir: freshDir(), port: 0, token: 'shared-token', host: '::1' });
  assert.equal(v6.host, '::1');
  assert.equal(v6.checks.find((item) => item.id === 'tls')?.status, 'pass');
});

const runMainSubprocess = async (
  extraArgs: string[], extraEnv: Record<string, string>, port: number, expectUrlPrefix: string,
): Promise<{ stdout: string; stderr: string }> => {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const key of Object.keys(env)) if (key.startsWith('HEARTH_')) delete env[key];
  Object.assign(env, extraEnv);
  const child = spawn(process.execPath, [
    'apps/hub/src/main.ts', '--port', String(port), '--data', freshDir(), '--token', 'sub-token', ...extraArgs,
  ], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', (c: string) => { stdout += c; });
  child.stderr.on('data', (c: string) => { stderr += c; });
  try {
    const deadline = Date.now() + 30_000;
    while (!stdout.includes('Hearth 网关已启动')) {
      if (child.exitCode !== null) throw new Error(`子进程提前退出 ${child.exitCode}：${stderr}\n${stdout}`);
      if (stderr.includes('网关启动失败')) throw new Error(`网关启动失败：${stderr}`);
      if (Date.now() > deadline) throw new Error(`等待启动超时：${stdout}\n${stderr}`);
      await new Promise((r) => setTimeout(r, 50));
    }
    assert.ok(stdout.includes(`${expectUrlPrefix}${port}`), `启动日志含预期地址 ${expectUrlPrefix}${port}：${stdout.split('\n')[0]}`);
    const health = await fetch(`http://127.0.0.1:${port}/api/health`, { headers: { authorization: 'Bearer sub-token' } });
    assert.equal(health.status, 200, '子进程网关回环健康检查可达');
    return { stdout, stderr };
  } finally {
    if (child.exitCode === null) {
      child.kill('SIGKILL');
      await new Promise((resolve) => child.once('close', resolve));
    }
  }
};

test('F13-06 main.ts subprocess: default binds loopback and CLI --host overrides HEARTH_HOST', { timeout: 60_000 }, async () => {
  const p1 = await freePort();
  await runMainSubprocess([], {}, p1, 'http://127.0.0.1:');

  const p2 = await freePort();
  const overridden = await runMainSubprocess(['--host', '127.0.0.1'], { HEARTH_HOST: '0.0.0.0' }, p2, 'http://127.0.0.1:');
  assert.equal(overridden.stdout.includes('监听全部接口 0.0.0.0'), false, '显式 CLI --host 127.0.0.1 覆盖 HEARTH_HOST=0.0.0.0');
});
