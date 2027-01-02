// F13-06 install guidance preflight: environment/config checks, guide report formatting and CLI exit codes.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { hostname, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { loadAccountsFile, parseAccountsConfig } from '../src/accountsFile.ts';
import {
  formatPreflightReport, INSTALL_GUIDE, runInstallPreflight,
  type InstallPreflightOptions, type InstallPreflightReport, type PreflightStatus,
} from '../src/installPreflight.ts';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const CLI = join(ROOT, 'tools', 'install', 'preflight.mjs');

const OWNER_TOKEN = 'owner-secret-token-0123456789';
const CARE_TOKEN = 'care-secret-token-abcdefghij';
const TOTP_SECRET = 'JBSWY3DPEHPK3PXP';
const CREDENTIALS_KEY = 'ab'.repeat(32);
const OLD_CREDENTIALS_KEY = 'cd'.repeat(32);
const WEBHOOK_SECRET = 'webhook-secret-value-123456';
const REPLAY_ANCHOR_KEY = 'replay-anchor-secret-7890';
const RELAY_KEY = 'relay-secret-key-0000';
const SECRETS = [OWNER_TOKEN, CARE_TOKEN, TOTP_SECRET, CREDENTIALS_KEY, OLD_CREDENTIALS_KEY, WEBHOOK_SECRET, REPLAY_ANCHOR_KEY, RELAY_KEY];

const tempDir = (): string => mkdtempSync(join(tmpdir(), 'hearth-f13-06-'));
const freePort = (): Promise<number> => new Promise((done, reject) => {
  const server = createServer();
  server.once('error', reject);
  server.listen(0, '127.0.0.1', () => {
    const address = server.address();
    const port = typeof address === 'object' && address !== null ? address.port : 0;
    server.close(() => done(port));
  });
});
const deadPid = (): Promise<number> => new Promise((done, reject) => {
  const child = spawn(process.execPath, ['-e', 'process.exit(0)'], { stdio: 'ignore' });
  child.once('error', reject);
  child.once('close', () => {
    if (child.pid === undefined) reject(new Error('child has no pid'));
    else done(child.pid);
  });
});

interface Fixture {
  dir: string; dataDir: string; webDir: string; accountsFile: string; certFile: string; keyFile: string;
}

const fixture = (): Fixture => {
  const dir = tempDir();
  const dataDir = join(dir, 'data');
  mkdirSync(dataDir);
  const webDir = join(dir, 'web');
  mkdirSync(webDir);
  writeFileSync(join(webDir, 'index.html'), '<!doctype html><title>Hearth</title>');
  const accountsFile = join(dir, 'accounts.json');
  writeFileSync(accountsFile, JSON.stringify([
    { id: 'owner', name: '房主', role: 'owner', token: OWNER_TOKEN, totpSecret: TOTP_SECRET },
    { id: 'care', name: '照护者', role: 'caregiver', token: CARE_TOKEN },
  ]));
  // Keep the fixture owner-only readable so the POSIX permission warning does not turn valid cases into warnings.
  chmodSync(accountsFile, 0o600);
  const certFile = join(dir, 'cert.pem');
  writeFileSync(certFile, '-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----\n');
  const keyFile = join(dir, 'key.pem');
  writeFileSync(keyFile, '-----BEGIN PRIVATE KEY-----\nMIIE\n-----END PRIVATE KEY-----\n');
  return { dir, dataDir, webDir, accountsFile, certFile, keyFile };
};

const validOptions = async (fx: Fixture): Promise<InstallPreflightOptions> => ({
  dataDir: fx.dataDir,
  port: await freePort(),
  host: '127.0.0.1',
  accountsFile: fx.accountsFile,
  credentialsKey: CREDENTIALS_KEY,
  credentialsOldKeys: [OLD_CREDENTIALS_KEY],
  tlsCert: fx.certFile,
  tlsKey: fx.keyFile,
  relayUrl: 'wss://relay.example.com/relay',
  relayChannel: 'home-123',
  relayKey: RELAY_KEY,
  webhookSecret: WEBHOOK_SECRET,
  requireWebhookSignature: true,
  requireWebhookAck: true,
  replayAnchorKey: REPLAY_ANCHOR_KEY,
  webDir: fx.webDir,
});

const statusOf = (report: InstallPreflightReport, id: string): PreflightStatus => {
  const found = report.checks.find((item) => item.id === id);
  assert.ok(found, `预检应包含检查项 ${id}`);
  return found.status;
};
const detailOf = (report: InstallPreflightReport, id: string): string => report.checks.find((item) => item.id === id)?.detail ?? '';

const runCli = (args: string[], extraEnv: Record<string, string> = {}): Promise<{ code: number | null; stdout: string; stderr: string }> =>
  new Promise((resolve) => {
    const env: NodeJS.ProcessEnv = { ...process.env };
    for (const key of Object.keys(env)) if (key.startsWith('HEARTH_') || key === 'PORT') delete env[key];
    Object.assign(env, extraEnv);
    const child = spawn(process.execPath, [CLI, ...args], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => { stdout += chunk; });
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk: string) => { stderr += chunk; });
    child.once('error', (error) => resolve({ code: -1, stdout, stderr: stderr + error.message }));
    child.once('close', (code) => resolve({ code, stdout, stderr }));
  });

test('F13-06 accounts file parser matches startup rules and a complete configuration passes preflight', async () => {
  const fx = fixture();
  try {
    const accounts = loadAccountsFile(fx.accountsFile);
    assert.equal(accounts.length, 2);
    assert.equal(accounts[0]?.name, '房主');
    assert.equal(accounts[0]?.role, 'owner');
    assert.equal(accounts[1]?.totpSecret, undefined);
    assert.throws(() => parseAccountsConfig([]), /非空 JSON 数组/);
    assert.throws(() => parseAccountsConfig({ id: 'x' }), /非空 JSON 数组/);
    assert.throws(() => parseAccountsConfig([null]), /accounts\[0\] 必须是对象/);
    assert.throws(() => parseAccountsConfig([{ id: 'x', role: 'owner' }]), /需要 id 与 token 字符串/);
    assert.throws(() => parseAccountsConfig([{ id: 'x', role: 'admin', token: 't' }]), /role 只能是 owner\/caregiver\/guest/);

    const report = await runInstallPreflight(await validOptions(fx));
    assert.equal(report.counts.fail, 0, JSON.stringify(report.checks.filter((item) => item.status === 'fail')));
    assert.equal(report.ok, true);
    assert.equal(report.host, '127.0.0.1');
    assert.equal(report.budgetMinutes, 30);
    assert.equal(report.estimatedMinutes, 25);
    assert.deepEqual(report.checks.map((item) => item.id), [
      'node_version', 'data_dir', 'data_lock', 'web_build', 'auth', 'credentials_key', 'tls', 'port', 'relay', 'webhook', 'replay_anchor',
    ]);
    assert.ok(report.checks.every((item) => item.status === 'pass'), JSON.stringify(report.checks.map((item) => [item.id, item.status, item.detail])));
    assert.equal(report.counts.pass, report.checks.length);
    assert.deepEqual(report.accounts, { total: 2, owner: 1, caregiver: 1, guest: 0, totpRequired: 1 });
    assert.equal(report.guide.length, INSTALL_GUIDE.length);
    assert.ok(report.guide.length >= 6);

    const text = formatPreflightReport(report);
    assert.match(text, /Hearth 安装引导（F13-06）/);
    assert.match(text, /≤ 30 分钟/);
    assert.match(text, /预检结果（通过 11 \/ 警告 0 \/ 失败 0）/);
    assert.match(text, /结论：预检通过，可以启动网关/);
    assert.match(text, /accounts 文件有效：2 个账号/);
    const serialized = `${text}\n${JSON.stringify(report)}`;
    for (const secret of SECRETS) assert.equal(serialized.includes(secret), false, `预检输出不应包含密钥/TOTP ${secret}`);
  } finally {
    rmSync(fx.dir, { recursive: true, force: true });
  }
});

test('F13-06 preflight reports blocking environment and configuration failures', async () => {
  const fx = fixture();
  const base = (): InstallPreflightOptions => ({ dataDir: fx.dataDir, port: 0, host: '127.0.0.1', webDir: fx.webDir });
  try {
    const preflight = (patch: Partial<InstallPreflightOptions>): Promise<InstallPreflightReport> =>
      runInstallPreflight({ ...base(), ...patch });

    const oldNode = await preflight({ nodeVersion: '22.17.9' });
    assert.equal(statusOf(oldNode, 'node_version'), 'fail');
    assert.equal(oldNode.ok, false);
    assert.equal(statusOf(await preflight({ nodeVersion: '20.19.0' }), 'node_version'), 'fail');
    assert.equal(statusOf(await preflight({ nodeVersion: 'v22.18.0' }), 'node_version'), 'pass');

    writeFileSync(join(fx.dir, 'not-a-dir'), 'x');
    assert.equal(statusOf(await preflight({ dataDir: '' }), 'data_dir'), 'fail');
    assert.equal(statusOf(await preflight({ dataDir: join(fx.dir, 'not-a-dir') }), 'data_dir'), 'fail');

    writeFileSync(join(fx.dataDir, '.hearth.lock'), JSON.stringify({ pid: process.pid, hostname: hostname(), token: 't', startedAt: new Date().toISOString() }));
    const held = await preflight({});
    assert.equal(statusOf(held, 'data_lock'), 'fail');
    assert.match(detailOf(held, 'data_lock'), /正被网关进程占用/);
    writeFileSync(join(fx.dataDir, '.hearth.lock'), JSON.stringify({ pid: 1234, hostname: 'other-host', token: 't', startedAt: new Date().toISOString() }));
    const remote = await preflight({});
    assert.equal(statusOf(remote, 'data_lock'), 'fail');
    assert.match(detailOf(remote, 'data_lock'), /另一台主机/);
    rmSync(join(fx.dataDir, '.hearth.lock'));

    const badAccounts = join(fx.dir, 'bad-accounts.json');
    writeFileSync(badAccounts, JSON.stringify([
      { id: 'dup', role: 'owner', token: 'token-one' },
      { id: 'dup', role: 'guest', token: 'token-one' },
      { id: 'totp-bad', role: 'caregiver', token: 'token-two', totpSecret: '!!!' },
    ]));
    const dupReport = await preflight({ accountsFile: badAccounts });
    assert.equal(statusOf(dupReport, 'auth'), 'fail');
    const dupDetail = detailOf(dupReport, 'auth');
    assert.match(dupDetail, /id 重复/);
    assert.match(dupDetail, /token 与其他账号重复（不显示令牌）/);
    assert.match(dupDetail, /TOTP 密钥不是合法 base32/);
    assert.equal(dupDetail.includes('token-one'), false);
    assert.equal(dupDetail.includes('token-two'), false);

    const noOwnerFile = join(fx.dir, 'no-owner.json');
    writeFileSync(noOwnerFile, JSON.stringify([{ id: 'guest-1', role: 'guest', token: 'g-token' }]));
    assert.match(detailOf(await preflight({ accountsFile: noOwnerFile }), 'auth'), /至少需要 1 个 owner/);
    assert.match(detailOf(await preflight({ accountsFile: fx.accountsFile, token: 'shared-token' }), 'auth'), /不能同时使用 accounts 文件与共享口令/);
    assert.match(detailOf(await preflight({ accountsFile: join(fx.dir, 'missing.json') }), 'auth'), /accounts 文件无效/);
    const emptyFile = join(fx.dir, 'empty.json');
    writeFileSync(emptyFile, '[]');
    assert.match(detailOf(await preflight({ accountsFile: emptyFile }), 'auth'), /非空 JSON 数组/);
    const brokenFile = join(fx.dir, 'broken.json');
    writeFileSync(brokenFile, '{bad');
    assert.match(detailOf(await preflight({ accountsFile: brokenFile }), 'auth'), /accounts 文件无效/);
    const badRole = join(fx.dir, 'bad-role.json');
    writeFileSync(badRole, JSON.stringify([{ id: 'a', role: 'admin', token: 't' }]));
    assert.match(detailOf(await preflight({ accountsFile: badRole }), 'auth'), /role 只能是 owner\/caregiver\/guest/);

    assert.match(detailOf(await preflight({ credentialsKey: 'short' }), 'credentials_key'), /凭据密钥格式无效/);
    assert.equal(detailOf(await preflight({ credentialsKey: 'short' }), 'credentials_key').includes('short'), false);
    assert.match(detailOf(await preflight({ credentialsOldKeys: [OLD_CREDENTIALS_KEY] }), 'credentials_key'), /配置了旧凭据密钥/);
    assert.match(detailOf(await preflight({ credentialsKey: CREDENTIALS_KEY, credentialsOldKeys: [OLD_CREDENTIALS_KEY, 'bad'] }), 'credentials_key'), /旧凭据密钥 #2 格式无效/);

    assert.match(detailOf(await preflight({ tlsCert: fx.certFile }), 'tls'), /TLS 配置不完整/);
    assert.match(detailOf(await preflight({ tlsCert: join(fx.dir, 'no-cert.pem'), tlsKey: fx.keyFile }), 'tls'), /无法读取 TLS 证书/);
    const nonPemCert = join(fx.dir, 'cert.txt');
    writeFileSync(nonPemCert, 'not a pem');
    assert.match(detailOf(await preflight({ tlsCert: nonPemCert, tlsKey: fx.keyFile }), 'tls'), /不是 PEM 格式/);
    const nonPemKey = join(fx.dir, 'key.txt');
    writeFileSync(nonPemKey, 'not a pem');
    assert.match(detailOf(await preflight({ tlsCert: fx.certFile, tlsKey: nonPemKey }), 'tls'), /不是 PEM 格式/);

    assert.match(detailOf(await preflight({ relayUrl: 'wss://relay.example.com/relay' }), 'relay'), /中继配置不完整/);
    assert.match(detailOf(await preflight({ relayUrl: 'http://relay.example.com', relayChannel: 'c' }), 'relay'), /必须以 ws:\/\/ 或 wss:\/\/ 开头/);
    assert.match(detailOf(await preflight({ requireWebhookSignature: true }), 'webhook'), /已强制要求 Webhook 签名/);

    const blocker = createServer();
    await new Promise<void>((done) => blocker.listen(0, '127.0.0.1', done));
    const address = blocker.address();
    const busyPort = typeof address === 'object' && address !== null ? address.port : 0;
    try {
      const busy = await preflight({ port: busyPort });
      assert.equal(statusOf(busy, 'port'), 'fail');
      assert.match(detailOf(busy, 'port'), /已被占用/);
    } finally {
      await new Promise<void>((done) => blocker.close(() => done()));
    }
    assert.equal(statusOf(await preflight({ port: -1 }), 'port'), 'fail');
    assert.equal(statusOf(await preflight({ port: 70000 }), 'port'), 'fail');
  } finally {
    rmSync(fx.dir, { recursive: true, force: true });
  }
});

test('F13-06 preflight warnings do not block startup and stale locks are only warnings', async () => {
  const fx = fixture();
  try {
    const missingDataDir = join(fx.dir, 'not-created-yet');
    const missingWebDir = join(fx.dir, 'no-web-build');
    const report = await runInstallPreflight({
      dataDir: missingDataDir,
      port: 0,
      host: '0.0.0.0', // explicit external bind (D11 default is now 127.0.0.1, tested below)
      accountsFile: fx.accountsFile,
      webDir: missingWebDir,
      allowPrivateWebhooks: true,
      argvSecretFlags: ['--token', '--credentials-key'],
    });
    assert.equal(report.ok, true);
    assert.equal(report.counts.fail, 0);
    assert.equal(statusOf(report, 'data_dir'), 'warn');
    assert.match(detailOf(report, 'data_dir'), /尚不存在/);
    assert.equal(statusOf(report, 'data_lock'), 'pass');
    assert.equal(statusOf(report, 'web_build'), 'warn');
    assert.equal(statusOf(report, 'auth'), 'pass');
    assert.equal(statusOf(report, 'credentials_key'), 'warn');
    assert.match(detailOf(report, 'credentials_key'), /TOTP 账号的密钥将以明文保存/);
    assert.match(detailOf(report, 'credentials_key'), /1 个 TOTP/);
    assert.equal(statusOf(report, 'tls'), 'warn');
    assert.equal(report.host, '0.0.0.0');
    assert.match(detailOf(report, 'tls'), /明文/);
    assert.equal(statusOf(report, 'webhook'), 'warn');
    assert.match(detailOf(report, 'webhook'), /SSRF/);
    assert.equal(statusOf(report, 'replay_anchor'), 'warn');
    assert.equal(statusOf(report, 'argv_secrets'), 'warn');
    assert.match(detailOf(report, 'argv_secrets'), /--token、--credentials-key/);
    assert.equal(formatPreflightReport(report).includes('结论：预检通过，可以启动网关（有'), true);

    mkdirSync(missingDataDir);
    writeFileSync(join(missingDataDir, '.hearth.lock'), JSON.stringify({
      pid: await deadPid(), hostname: hostname(), token: 'stale', startedAt: new Date().toISOString(),
    }));
    const stale = await runInstallPreflight({ dataDir: missingDataDir, port: 0, webDir: missingWebDir });
    assert.equal(statusOf(stale, 'data_lock'), 'warn');
    assert.match(detailOf(stale, 'data_lock'), /失效的数据目录锁/);
    writeFileSync(join(missingDataDir, '.hearth.lock'), 'not-json');
    assert.match(detailOf(await runInstallPreflight({ dataDir: missingDataDir, port: 0, webDir: missingWebDir }), 'data_lock'), /无效的数据目录锁/);
    const noLock = await runInstallPreflight({ dataDir: missingDataDir, port: 0, webDir: missingWebDir, noDataLock: true });
    assert.equal(statusOf(noLock, 'data_lock'), 'warn');
    assert.match(detailOf(noLock, 'data_lock'), /已关闭数据目录单实例锁/);

    const dev = await runInstallPreflight({
      dataDir: fx.dataDir, port: 0, host: '127.0.0.1', dev: true, webDir: missingWebDir, skipPortProbe: true,
    });
    assert.equal(statusOf(dev, 'web_build'), 'pass');
    assert.match(detailOf(dev, 'web_build'), /Vite/);
    assert.equal(statusOf(dev, 'auth'), 'warn');
    assert.match(detailOf(dev, 'auth'), /未启用口令/);
    assert.equal(statusOf(dev, 'tls'), 'pass');
    assert.equal(statusOf(dev, 'port'), 'pass');
    assert.equal(statusOf(dev, 'webhook'), 'pass');
  } finally {
    rmSync(fx.dir, { recursive: true, force: true });
  }
});

test('F13-06 preflight CLI prints guide/report, keeps secrets out of output and uses exit codes', async () => {
  const fx = fixture();
  try {
    const port = await freePort();
    const envSecrets = {
      HEARTH_CREDENTIAL_KEY: CREDENTIALS_KEY,
      HEARTH_CREDENTIAL_KEY_OLD: OLD_CREDENTIALS_KEY,
      HEARTH_WEBHOOK_SECRET: WEBHOOK_SECRET,
      HEARTH_REPLAY_ANCHOR_KEY: REPLAY_ANCHOR_KEY,
      HEARTH_RELAY_KEY: RELAY_KEY,
    };
    const commonArgs = [
      '--data', fx.dataDir, '--accounts', fx.accountsFile, '--web-dir', fx.webDir,
      '--tls-cert', fx.certFile, '--tls-key', fx.keyFile,
      '--relay-url', 'wss://relay.example.com/relay', '--relay-channel', 'home-123',
      '--require-webhook-signature',
    ];
    const jsonRun = await runCli([...commonArgs, '--port', String(port), '--host', '127.0.0.1', '--json'], envSecrets);
    assert.equal(jsonRun.code, 0, `${jsonRun.stdout}\n${jsonRun.stderr}`);
    const report = JSON.parse(jsonRun.stdout) as InstallPreflightReport;
    assert.equal(report.ok, true);
    assert.equal(report.counts.fail, 0);
    assert.equal(report.counts.warn, 0);
    assert.equal(report.checks.some((item) => item.id === 'argv_secrets'), false);
    for (const secret of SECRETS) assert.equal(jsonRun.stdout.includes(secret), false, `JSON 输出不应包含密钥 ${secret}`);

    const textRun = await runCli([...commonArgs, '--port', '0', '--notify-allow-private-webhooks'], envSecrets);
    assert.equal(textRun.code, 0);
    assert.match(textRun.stdout, /Hearth 安装引导（F13-06）/);
    assert.match(textRun.stdout, /安装步骤：/);
    assert.match(textRun.stdout, /\[警告\] 通知 Webhook/);
    for (const secret of SECRETS) assert.equal(textRun.stdout.includes(secret), false, `文本输出不应包含密钥 ${secret}`);

    const strictRun = await runCli([...commonArgs, '--port', '0', '--notify-allow-private-webhooks', '--strict'], envSecrets);
    assert.equal(strictRun.code, 1);
    assert.match(strictRun.stdout, /结论：预检通过/);

    const argvSecret = await runCli([...commonArgs, '--port', '0', '--json', '--credentials-key', CREDENTIALS_KEY], {
      HEARTH_WEBHOOK_SECRET: WEBHOOK_SECRET, HEARTH_REPLAY_ANCHOR_KEY: REPLAY_ANCHOR_KEY,
    });
    assert.equal(argvSecret.code, 0, `${argvSecret.stdout}\n${argvSecret.stderr}`);
    assert.match(argvSecret.stdout, /"id": "argv_secrets"/);
    assert.equal(argvSecret.stdout.includes(CREDENTIALS_KEY), false, '即使经命令行传入密钥也不得回显');
    assert.equal(argvSecret.stdout.includes(WEBHOOK_SECRET), false);

    const failed = await runCli(['--data', fx.dataDir, '--port', '0', '--web-dir', fx.webDir, '--require-webhook-signature', '--skip-port-probe']);
    assert.equal(failed.code, 1);
    assert.match(failed.stdout, /\[失败\] 通知 Webhook：已强制要求 Webhook 签名/);
    assert.match(failed.stdout, /结论：预检未通过/);

    const unknown = await runCli(['--bogus']);
    assert.equal(unknown.code, 2);
    assert.match(unknown.stderr, /未知参数：--bogus/);
    assert.match(unknown.stderr, /用法：/);
    const badPort = await runCli(['--port', 'abc']);
    assert.equal(badPort.code, 2);
    const largePort = await runCli(['--port', '70000']);
    assert.equal(largePort.code, 2);
    const missingValue = await runCli(['--data']);
    assert.equal(missingValue.code, 2);
    assert.match(missingValue.stderr, /参数 --data 缺少值/);
    const help = await runCli(['--help']);
    assert.equal(help.code, 0);
    assert.match(help.stdout, /用法：/);
    assert.match(help.stdout, /退出码：0 预检通过/);
  } finally {
    rmSync(fx.dir, { recursive: true, force: true });
  }
});

test('F13-06 preflight defaults to 127.0.0.1 and accepts Ed25519 replay anchor keys (D11 / N-13)', async () => {
  const fx = fixture();
  try {
    // Neither host nor keys specified (shared token set): host defaults to loopback and TLS warns only on non-loopback.
    const byDefault = await runInstallPreflight({
      dataDir: fx.dataDir, port: 0, token: 'shared-token', webDir: fx.webDir, skipPortProbe: true,
    });
    assert.equal(byDefault.host, '127.0.0.1');
    assert.equal(statusOf(byDefault, 'tls'), 'pass');
    assert.equal(statusOf(byDefault, 'replay_anchor'), 'warn');

    const ed25519 = await runInstallPreflight({
      dataDir: fx.dataDir, port: 0, token: 'shared-token', webDir: fx.webDir, skipPortProbe: true, replayAnchorEd25519: true,
    });
    assert.equal(statusOf(ed25519, 'replay_anchor'), 'pass', '仅配置 Ed25519 私钥文件时预检不再误报仅有哈希链');
    assert.match(detailOf(ed25519, 'replay_anchor'), /Ed25519/);

    const hmac = await runInstallPreflight({
      dataDir: fx.dataDir, port: 0, token: 'shared-token', webDir: fx.webDir, skipPortProbe: true, replayAnchorKey: REPLAY_ANCHOR_KEY,
    });
    assert.equal(statusOf(hmac, 'replay_anchor'), 'pass');

    // External CLI script: Ed25519 private key file flag and default loopback.
    const privFile = join(fx.dir, 'ed25519-private.pem');
    writeFileSync(privFile, generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'pem' }));
    const cli = await runCli([
      '--data', fx.dataDir, '--port', '0', '--no-auth', '--dev', '--web-dir', fx.webDir, '--skip-port-probe',
      '--replay-anchor-private-key-file', privFile, '--json',
    ]);
    assert.equal(cli.code, 0, `${cli.stdout}\n${cli.stderr}`);
    const parsed = JSON.parse(cli.stdout) as InstallPreflightReport & { checks: Array<{ id: string; status: string }> };
    assert.equal(parsed.host, '127.0.0.1');
    assert.equal(statusOf(parsed, 'replay_anchor'), 'pass', 'CLI --replay-anchor-private-key-file 通过预检');
    assert.equal(statusOf(parsed, 'tls'), 'pass');

    const cliExternal = await runCli([
      '--data', fx.dataDir, '--port', '0', '--no-auth', '--dev', '--web-dir', fx.webDir, '--skip-port-probe',
      '--host', '0.0.0.0', '--json',
    ]);
    assert.equal(cliExternal.code, 0);
    const extParsed = JSON.parse(cliExternal.stdout) as InstallPreflightReport;
    assert.equal(extParsed.host, '0.0.0.0');
    assert.equal(statusOf(extParsed, 'tls'), 'warn', '显式 --host 0.0.0.0 才给出对外明文监听告警');
  } finally {
    rmSync(fx.dir, { recursive: true, force: true });
  }
});
