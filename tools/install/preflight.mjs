#!/usr/bin/env node
// Hearth install guidance and preflight CLI (F13-06): checks a deployment before starting the hub.
// It only reads files and briefly binds a local socket, never edits config or starts the hub, and never
// prints secret values. Exit codes: 0 ready, 1 blocking checks failed (or warnings with --strict), 2 bad arguments.

import { resolve } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { formatPreflightReport, runInstallPreflight } from '../../apps/hub/src/installPreflight.ts';

const HERE = fileURLToPath(new URL('.', import.meta.url));

const USAGE = `用法：
  node tools/install/preflight.mjs [选项]

选项（未给时读取与网关相同的环境变量）：
  --data <目录>                 数据目录（默认 apps/hub/data；网关 --data）
  --port <端口>                 监听端口（默认 8787；PORT）
  --host <地址>                 探测/监听提示地址（默认同网关：127.0.0.1 回环，对外监听须显式 --host）
  --accounts <文件>             accounts.json（HEARTH_ACCOUNTS_FILE）
  --token <令牌>                共享配对口令（HEARTH_TOKEN；与 accounts 互斥；建议用环境变量）
  --no-auth | --dev             明确关闭口令（仅限本机开发；--dev 同时不要求 Web 构建产物）
  --credentials-key <密钥>      32 字节凭据密钥（HEARTH_CREDENTIAL_KEY；建议只用环境变量）
  --credentials-key-old <密钥>  轮换用旧密钥，逗号分隔（HEARTH_CREDENTIAL_KEY_OLD）
  --tls-cert <文件> --tls-key <文件>  PEM 证书与私钥（HEARTH_TLS_CERT / HEARTH_TLS_KEY）
  --relay-url <地址> --relay-channel <通道> [--relay-key <密钥>]  远程中继（HEARTH_RELAY_*）
  --webhook-secret <密钥>       通知 Webhook 签名密钥（HEARTH_WEBHOOK_SECRET）
  --require-webhook-signature   强制要求 Webhook 签名（HEARTH_REQUIRE_WEBHOOK_SIGNATURE）
  --require-webhook-ack         要求接收端 ACK（HEARTH_REQUIRE_WEBHOOK_ACK）
  --notify-allow-private-webhooks  允许 Webhook 指向本机/内网（HEARTH_NOTIFY_ALLOW_PRIVATE_WEBHOOKS）
  --replay-anchor-key <密钥>    回放锚点 HMAC 密钥（HEARTH_REPLAY_ANCHOR_KEY）
  --replay-anchor-private-key-file <文件>  回放锚点 Ed25519 私钥 PEM 文件（HEARTH_REPLAY_ANCHOR_PRIVATE_KEY_FILE）
  --replay-anchor-public-key-file <文件>   回放锚点 Ed25519 公钥 PEM 文件（HEARTH_REPLAY_ANCHOR_PUBLIC_KEY_FILE）
  --no-data-lock                关闭数据目录单实例锁（HEARTH_NO_DATA_LOCK）
  --web-dir <目录>              Web 构建产物目录（默认 apps/web/dist）
  --skip-port-probe             跳过端口绑定探测
  --json                        输出 JSON 报告（适合脚本/CI）
  --strict                      警告也视为失败（退出码 1）
  --help, -h                    显示本帮助

说明：
  只读检查 Node 版本、数据目录与单实例锁、Web 构建、accounts 文件与凭据密钥、TLS、端口可绑定、
  中继配对、Webhook 签名要求与回放锚点签名，并输出中文安装步骤与通过/警告/失败清单。
  预检不修改配置、不启动网关，也不会打印任何令牌/密钥/TOTP 密钥。
退出码：0 预检通过；1 存在失败项（--strict 时含警告）；2 参数错误。`;

const failUsage = (message) => {
  console.error(`${message}\n\n${USAGE}`);
  process.exit(2);
};

const env = process.env;
const rawEnv = (name) => {
  const value = env[name];
  return value === undefined || value === '' ? undefined : value;
};
const envBool = (name) => ['1', 'true'].includes((rawEnv(name) ?? '').toLowerCase());

const VALUE_FLAGS = new Set([
  '--data', '--port', '--host', '--accounts', '--token', '--credentials-key', '--credentials-key-old',
  '--tls-cert', '--tls-key', '--relay-url', '--relay-channel', '--relay-key', '--webhook-secret',
  '--replay-anchor-key', '--replay-anchor-private-key-file', '--replay-anchor-public-key-file', '--web-dir',
]);
const BOOL_FLAGS = new Set([
  '--no-auth', '--dev', '--no-data-lock', '--skip-port-probe', '--json', '--strict',
  '--require-webhook-signature', '--require-webhook-ack', '--notify-allow-private-webhooks', '--help', '-h',
]);
const SECRET_FLAGS = new Set(['--token', '--credentials-key', '--credentials-key-old', '--webhook-secret', '--replay-anchor-key', '--relay-key']);

const argv = process.argv.slice(2);
const flags = {};
const bools = new Set();
for (let index = 0; index < argv.length; index += 1) {
  const arg = argv[index];
  if (arg === '--help' || arg === '-h') {
    console.log(USAGE);
    process.exit(0);
  }
  if (BOOL_FLAGS.has(arg)) {
    bools.add(arg);
    continue;
  }
  if (!VALUE_FLAGS.has(arg)) failUsage(`未知参数：${arg}`);
  const value = argv[index + 1];
  if (value === undefined || value.startsWith('--')) failUsage(`参数 ${arg} 缺少值`);
  flags[arg] = value;
  index += 1;
}

const pick = (flag, envName) => flags[flag] ?? (envName === undefined ? undefined : rawEnv(envName));
const splitKeys = (value) => (value === undefined ? [] : value.split(',').map((key) => key.trim()).filter((key) => key !== ''));

const portRaw = pick('--port', 'PORT') ?? '8787';
if (!/^\d+$/.test(portRaw.trim())) failUsage(`--port / PORT 必须是 0–65535 的整数：${portRaw}`);
const port = Number(portRaw.trim());
if (!Number.isInteger(port) || port > 65535) failUsage(`--port / PORT 必须是 0–65535 的整数：${portRaw}`);

const dev = bools.has('--dev');
const noAuth = bools.has('--no-auth');
// main.ts clears the shared token when --dev or --no-auth is given.
const token = dev || noAuth ? undefined : pick('--token', 'HEARTH_TOKEN');
const host = pick('--host', 'HEARTH_HOST');
const accountsFile = pick('--accounts', 'HEARTH_ACCOUNTS_FILE');
const webDir = pick('--web-dir', 'HEARTH_WEB_DIR');
const tlsCert = pick('--tls-cert', 'HEARTH_TLS_CERT');
const tlsKey = pick('--tls-key', 'HEARTH_TLS_KEY');
const relayUrl = pick('--relay-url', 'HEARTH_RELAY_URL');
const relayChannel = pick('--relay-channel', 'HEARTH_RELAY_CHANNEL');
const relayKey = pick('--relay-key', 'HEARTH_RELAY_KEY');
const credentialsKey = pick('--credentials-key', 'HEARTH_CREDENTIAL_KEY');
const credentialsOld = pick('--credentials-key-old', 'HEARTH_CREDENTIAL_KEY_OLD');
const webhookSecret = pick('--webhook-secret', 'HEARTH_WEBHOOK_SECRET');
const replayAnchorKey = pick('--replay-anchor-key', 'HEARTH_REPLAY_ANCHOR_KEY');
const replayAnchorPrivateKeyFile = pick('--replay-anchor-private-key-file', 'HEARTH_REPLAY_ANCHOR_PRIVATE_KEY_FILE');
const replayAnchorPublicKeyFile = pick('--replay-anchor-public-key-file', 'HEARTH_REPLAY_ANCHOR_PUBLIC_KEY_FILE');
const argvSecretFlags = Object.keys(flags).filter((flag) => SECRET_FLAGS.has(flag));

const options = {
  dataDir: pick('--data') ?? resolve(HERE, '../../apps/hub/data'),
  port,
  ...(host === undefined ? {} : { host }),
  ...(accountsFile === undefined ? {} : { accountsFile }),
  ...(token === undefined ? {} : { token }),
  noAuth,
  dev,
  noDataLock: bools.has('--no-data-lock') || envBool('HEARTH_NO_DATA_LOCK'),
  ...(webDir === undefined ? {} : { webDir }),
  ...(tlsCert === undefined ? {} : { tlsCert }),
  ...(tlsKey === undefined ? {} : { tlsKey }),
  ...(relayUrl === undefined ? {} : { relayUrl }),
  ...(relayChannel === undefined ? {} : { relayChannel }),
  ...(relayKey === undefined ? {} : { relayKey }),
  ...(credentialsKey === undefined ? {} : { credentialsKey }),
  credentialsOldKeys: splitKeys(credentialsOld),
  allowPrivateWebhooks: bools.has('--notify-allow-private-webhooks') || envBool('HEARTH_NOTIFY_ALLOW_PRIVATE_WEBHOOKS'),
  ...(webhookSecret === undefined ? {} : { webhookSecret }),
  requireWebhookSignature: bools.has('--require-webhook-signature') || envBool('HEARTH_REQUIRE_WEBHOOK_SIGNATURE'),
  requireWebhookAck: bools.has('--require-webhook-ack') || envBool('HEARTH_REQUIRE_WEBHOOK_ACK'),
  ...(replayAnchorKey === undefined ? {} : { replayAnchorKey }),
  ...((replayAnchorPrivateKeyFile !== undefined || replayAnchorPublicKeyFile !== undefined) ? { replayAnchorEd25519: true } : {}),
  ...(argvSecretFlags.length === 0 ? {} : { argvSecretFlags }),
  ...(bools.has('--skip-port-probe') ? { skipPortProbe: true } : {}),
};

try {
  const report = await runInstallPreflight(options);
  if (bools.has('--json')) console.log(JSON.stringify(report, null, 2));
  else console.log(formatPreflightReport(report));
  const strictFail = bools.has('--strict') && report.counts.warn > 0;
  process.exitCode = report.ok && !strictFail ? 0 : 1;
} catch (error) {
  console.error(`预检执行失败：${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}
