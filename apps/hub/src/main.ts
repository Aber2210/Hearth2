// Entry point of the edge hub. `npm run dev` starts it without a token and without the web build (Vite serves
// the app and proxies `/api` and `/ws` here); `npm start` is the whole product on one port.

import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { DEFAULT_DRILL_ID } from '@hearth/spec';
import { installProcessGuard } from './processGuard.ts';
import type { AccountConfig } from './auth.ts';
import { loadAccountsFile } from './accountsFile.ts';
import type { HubSmartHomeOptions } from './hubOptions.ts';
import { describeSmartHome, loadSmartHomeConfig } from './smartHomeConfig.ts';
import { acquireDataDirLock, type DataDirLock } from './dataDirLock.ts';
import { createJournal } from './journal.ts';
import { describeListenHost } from './listenHost.ts';
import { startSupervisor } from './supervisor.ts';
import { demoPlan, demoScene } from './demo.ts';
import { DEFAULT_RATE_LIMIT_MAX_REQUESTS, DEFAULT_RATE_LIMIT_WINDOW_MS } from './rateLimit.ts';
import {
  DEFAULT_API_ACCOUNT_RATE_LIMIT_MAX_REQUESTS, DEFAULT_API_LOGIN_RATE_LIMIT_MAX_REQUESTS,
  DEFAULT_API_WRITE_RATE_LIMIT_MAX_REQUESTS,
} from './apiRateLimit.ts';
import { DEFAULT_WS_RATE_LIMIT_MAX_MESSAGES, DEFAULT_WS_RATE_LIMIT_WINDOW_MS } from './viewers.ts';
import { normalizeAutoReplayIntervalMs } from './notifyAutoReplay.ts';
import { describeReplayCli, readReplayCliOptions, replayHubOptions, type ReplayCliOptions } from './replayConfig.ts';
import { describeRuntimeThresholds, readRuntimeThresholds, type RuntimeThresholdsPatch } from './runtimeConfig.ts';
import { createHub } from './server.ts';
import { createPrivacySwitch } from './privacySwitch.ts';

interface Options {
  dev: boolean;
  /** Said with `--no-auth`: no token at all, and none made up either. */
  noAuth: boolean;
  /** Lock the data directory to this process (default true; `--no-data-lock`/HEARTH_NO_DATA_LOCK disables). */
  dataLock: boolean;
  port: number;
  /** Interface to bind; undefined follows the shared rule in listenHost.ts. */
  host: string | undefined;
  token: string | undefined;
  drill: string | undefined;
  sessionTtlMs: number | undefined;
  dataDir: string;
  tlsCert: string | undefined;
  tlsKey: string | undefined;
  accounts: AccountConfig[] | undefined;
  credentialsKey: string | undefined;
  credentialsOldKeys: string[] | undefined;
  allowPrivateWebhooks: boolean;
  webhookSecret: string | undefined;
  webhookKeyId: string | undefined;
  webhookAllowedHosts: string[] | undefined;
  webhookRetries: number | undefined;
  webhookRetryDelayMs: number | undefined;
  requireWebhookSignature: boolean;
  requireWebhookAck: boolean;
  autoReplayIntervalMs: number | undefined;
  replay: ReplayCliOptions;
  runtimeThresholds: RuntimeThresholdsPatch | undefined;
  persistRuntimeAdaptation: boolean;
  /** `--privacy-switch`: the hub owns a latching privacy switch that a local adapter dials over the loopback API. */
  privacySwitch: boolean;
  smartHome: HubSmartHomeOptions | undefined;
  rateLimitMax: number | undefined;
  rateLimitWindowMs: number | undefined;
  rateLimitDisabled: boolean;
  loginRateLimitMax: number | undefined;
  loginRateLimitWindowMs: number | undefined;
  loginRateLimitDisabled: boolean;
  accountRateLimitMax: number | undefined;
  accountRateLimitWindowMs: number | undefined;
  accountRateLimitDisabled: boolean;
  writeRateLimitMax: number | undefined;
  writeRateLimitWindowMs: number | undefined;
  writeRateLimitDisabled: boolean;
  wsRateLimitMax: number | undefined;
  wsRateLimitWindowMs: number | undefined;
  wsRateLimitDisabled: boolean;
  relayUrl: string | undefined;
  relayChannel: string | undefined;
  relayKey: string | undefined;
}

/** Split one or more comma-separated credentials keys, dropping empty entries. */
const splitKeys = (value: string | undefined): string[] | undefined => {
  if (value === undefined) return undefined;
  const keys = value.split(',').map((key) => key.trim()).filter((key) => key !== '');
  return keys.length === 0 ? undefined : keys;
};

/** Parse a non-negative integer config value; malformed values are ignored (caller falls back to defaults). */
const parseCount = (value: string | undefined): number | undefined => {
  const text = value?.trim() ?? '';
  return /^\d+$/.test(text) ? Number(text) : undefined;
};

const here = (offset: string): string => fileURLToPath(new URL(offset, import.meta.url));

/** Process-level supervisor is opt-in via `--watchdog` / `HEARTH_WATCHDOG=1`; `npm start` passes it. */
const watchdogRequested = (args: readonly string[], env: NodeJS.ProcessEnv): boolean => {
  if (env.HEARTH_WATCHDOG_CHILD === '1') return false;
  if (args.includes('--no-watchdog')) return false;
  if (args.includes('--watchdog')) return true;
  return ['1', 'true'].includes((env.HEARTH_WATCHDOG ?? '').toLowerCase());
};

const dataDirFromArgs = (args: readonly string[]): string => {
  const at = args.indexOf('--data');
  const value = at >= 0 ? args[at + 1] : undefined;
  return value !== undefined && value !== '' ? value : here('../data');
};

const parentPidOf = (env: NodeJS.ProcessEnv): number | undefined => {
  const raw = (env.HEARTH_WATCHDOG_PARENT_PID ?? '').trim();
  if (!/^\d+$/.test(raw)) return undefined;
  const pid = Number(raw);
  return Number.isSafeInteger(pid) && pid > 0 ? pid : undefined;
};

const parse = (args: readonly string[]): Options => {
  const out: Options = {
    dev: false,
    noAuth: false,
    dataLock: !['1', 'true'].includes((process.env.HEARTH_NO_DATA_LOCK ?? '').toLowerCase()),
    port: Number(process.env.PORT ?? 8787),
    host: process.env.HEARTH_HOST,
    token: process.env.HEARTH_TOKEN,
    drill: DEFAULT_DRILL_ID,
    sessionTtlMs: parseCount(process.env.HEARTH_SESSION_TTL_MS),
    dataDir: here('../data'),
    tlsCert: process.env.HEARTH_TLS_CERT,
    tlsKey: process.env.HEARTH_TLS_KEY,
    accounts: undefined,
    credentialsKey: process.env.HEARTH_CREDENTIAL_KEY,
    credentialsOldKeys: splitKeys(process.env.HEARTH_CREDENTIAL_KEY_OLD),
    allowPrivateWebhooks: ['1', 'true'].includes((process.env.HEARTH_NOTIFY_ALLOW_PRIVATE_WEBHOOKS ?? '').toLowerCase()),
    webhookSecret: process.env.HEARTH_WEBHOOK_SECRET,
    webhookKeyId: process.env.HEARTH_WEBHOOK_KEY_ID,
    webhookAllowedHosts: splitKeys(process.env.HEARTH_WEBHOOK_ALLOWED_HOSTS),
    webhookRetries: parseCount(process.env.HEARTH_NOTIFY_WEBHOOK_RETRIES),
    webhookRetryDelayMs: parseCount(process.env.HEARTH_NOTIFY_WEBHOOK_RETRY_DELAY_MS),
    requireWebhookSignature: ['1', 'true'].includes((process.env.HEARTH_REQUIRE_WEBHOOK_SIGNATURE ?? '').toLowerCase()),
    requireWebhookAck: ['1', 'true'].includes((process.env.HEARTH_REQUIRE_WEBHOOK_ACK ?? '').toLowerCase()),
    autoReplayIntervalMs: parseCount(process.env.HEARTH_NOTIFY_AUTO_REPLAY_MS),
    replay: readReplayCliOptions(process.env, args),
    runtimeThresholds: readRuntimeThresholds(process.env, args),
    persistRuntimeAdaptation: ['1', 'true'].includes((process.env.HEARTH_RUNTIME_PERSIST ?? '').toLowerCase()),
    privacySwitch: ['1', 'true'].includes((process.env.HEARTH_PRIVACY_SWITCH ?? '').toLowerCase()),
    smartHome: undefined,
    rateLimitMax: parseCount(process.env.HEARTH_RATE_LIMIT_MAX),
    rateLimitWindowMs: parseCount(process.env.HEARTH_RATE_LIMIT_WINDOW_MS),
    rateLimitDisabled: ['1', 'true'].includes((process.env.HEARTH_NO_RATE_LIMIT ?? '').toLowerCase()),
    loginRateLimitMax: parseCount(process.env.HEARTH_LOGIN_RATE_LIMIT_MAX),
    loginRateLimitWindowMs: parseCount(process.env.HEARTH_LOGIN_RATE_LIMIT_WINDOW_MS),
    loginRateLimitDisabled: ['1', 'true'].includes((process.env.HEARTH_NO_LOGIN_RATE_LIMIT ?? '').toLowerCase()),
    accountRateLimitMax: parseCount(process.env.HEARTH_ACCOUNT_RATE_LIMIT_MAX),
    accountRateLimitWindowMs: parseCount(process.env.HEARTH_ACCOUNT_RATE_LIMIT_WINDOW_MS),
    accountRateLimitDisabled: ['1', 'true'].includes((process.env.HEARTH_NO_ACCOUNT_RATE_LIMIT ?? '').toLowerCase()),
    writeRateLimitMax: parseCount(process.env.HEARTH_WRITE_RATE_LIMIT_MAX),
    writeRateLimitWindowMs: parseCount(process.env.HEARTH_WRITE_RATE_LIMIT_WINDOW_MS),
    writeRateLimitDisabled: ['1', 'true'].includes((process.env.HEARTH_NO_WRITE_RATE_LIMIT ?? '').toLowerCase()),
    wsRateLimitMax: parseCount(process.env.HEARTH_WS_RATE_LIMIT_MAX),
    wsRateLimitWindowMs: parseCount(process.env.HEARTH_WS_RATE_LIMIT_WINDOW_MS),
    wsRateLimitDisabled: ['1', 'true'].includes((process.env.HEARTH_NO_WS_RATE_LIMIT ?? '').toLowerCase()),
    relayUrl: process.env.HEARTH_RELAY_URL,
    relayChannel: process.env.HEARTH_RELAY_CHANNEL,
    relayKey: process.env.HEARTH_RELAY_KEY,
  };
  const value = (flag: string): string | undefined => {
    const at = args.indexOf(flag);
    return at >= 0 ? args[at + 1] : undefined;
  };
  if (args.includes('--dev')) {
    out.dev = true;
    out.token = undefined;
  }
  const port = value('--port');
  if (port !== undefined && /^\d+$/.test(port)) out.port = Number(port);
  const host = value('--host');
  if (host !== undefined && host !== '') out.host = host;
  const token = value('--token');
  if (token !== undefined) out.token = token;
  if (args.includes('--no-auth')) {
    out.noAuth = true;
    out.token = undefined;
  }
  if (args.includes('--no-data-lock')) out.dataLock = false;
  const drill = value('--drill');
  if (drill !== undefined) out.drill = drill === 'none' ? undefined : drill;
  const data = value('--data');
  if (data !== undefined) out.dataDir = data;
  const cert = value('--tls-cert');
  if (cert !== undefined) out.tlsCert = cert;
  const key = value('--tls-key');
  if (key !== undefined) out.tlsKey = key;
  const accounts = value('--accounts') ?? process.env.HEARTH_ACCOUNTS_FILE;
  if (accounts !== undefined) out.accounts = loadAccountsFile(accounts);
  const credentialsKey = value('--credentials-key');
  if (credentialsKey !== undefined) out.credentialsKey = credentialsKey;
  const credentialsOld = value('--credentials-key-old');
  if (credentialsOld !== undefined) out.credentialsOldKeys = splitKeys(credentialsOld);
  if (args.includes('--runtime-persist')) out.persistRuntimeAdaptation = true;
  if (args.includes('--privacy-switch')) out.privacySwitch = true;
  const smartHome = value('--smart-home') ?? process.env.HEARTH_SMART_HOME;
  if (smartHome !== undefined && smartHome.trim() !== '') out.smartHome = loadSmartHomeConfig(smartHome);
  const relayUrl = value('--relay-url');
  if (relayUrl !== undefined) out.relayUrl = relayUrl;
  const relayChannel = value('--relay-channel');
  if (relayChannel !== undefined) out.relayChannel = relayChannel;
  const relayKey = value('--relay-key');
  if (relayKey !== undefined) out.relayKey = relayKey;
  if (args.includes('--notify-allow-private-webhooks')) out.allowPrivateWebhooks = true;
  if (args.includes('--require-webhook-signature')) out.requireWebhookSignature = true;
  if (args.includes('--require-webhook-ack')) out.requireWebhookAck = true;
  const webhookSecret = value('--webhook-secret');
  if (webhookSecret !== undefined) out.webhookSecret = webhookSecret;
  const webhookKeyId = value('--webhook-key-id');
  if (webhookKeyId !== undefined) out.webhookKeyId = webhookKeyId;
  const webhookAllowedHosts = value('--webhook-allowed-hosts');
  if (webhookAllowedHosts !== undefined) out.webhookAllowedHosts = splitKeys(webhookAllowedHosts);
  const webhookRetries = value('--notify-webhook-retries');
  if (webhookRetries !== undefined && parseCount(webhookRetries) !== undefined) out.webhookRetries = parseCount(webhookRetries);
  const webhookRetryDelay = value('--notify-webhook-retry-delay-ms');
  if (webhookRetryDelay !== undefined && parseCount(webhookRetryDelay) !== undefined) out.webhookRetryDelayMs = parseCount(webhookRetryDelay);
  const autoReplayMs = parseCount(value('--notify-auto-replay-ms'));
  if (autoReplayMs !== undefined) out.autoReplayIntervalMs = autoReplayMs;
  const sessionTtl = parseCount(value('--session-ttl-ms'));
  if (sessionTtl !== undefined) out.sessionTtlMs = sessionTtl;
  const rateLimitMax = parseCount(value('--rate-limit-max'));
  if (rateLimitMax !== undefined) out.rateLimitMax = rateLimitMax;
  const rateLimitWindowMs = parseCount(value('--rate-limit-window-ms'));
  if (rateLimitWindowMs !== undefined) out.rateLimitWindowMs = rateLimitWindowMs;
  if (args.includes('--no-rate-limit')) out.rateLimitDisabled = true;
  const loginRateLimitMax = parseCount(value('--login-rate-limit-max'));
  if (loginRateLimitMax !== undefined) out.loginRateLimitMax = loginRateLimitMax;
  const loginRateLimitWindowMs = parseCount(value('--login-rate-limit-window-ms'));
  if (loginRateLimitWindowMs !== undefined) out.loginRateLimitWindowMs = loginRateLimitWindowMs;
  if (args.includes('--no-login-rate-limit')) out.loginRateLimitDisabled = true;
  const accountRateLimitMax = parseCount(value('--account-rate-limit-max'));
  if (accountRateLimitMax !== undefined) out.accountRateLimitMax = accountRateLimitMax;
  const accountRateLimitWindowMs = parseCount(value('--account-rate-limit-window-ms'));
  if (accountRateLimitWindowMs !== undefined) out.accountRateLimitWindowMs = accountRateLimitWindowMs;
  if (args.includes('--no-account-rate-limit')) out.accountRateLimitDisabled = true;
  const writeRateLimitMax = parseCount(value('--write-rate-limit-max'));
  if (writeRateLimitMax !== undefined) out.writeRateLimitMax = writeRateLimitMax;
  const writeRateLimitWindowMs = parseCount(value('--write-rate-limit-window-ms'));
  if (writeRateLimitWindowMs !== undefined) out.writeRateLimitWindowMs = writeRateLimitWindowMs;
  if (args.includes('--no-write-rate-limit')) out.writeRateLimitDisabled = true;
  const wsRateLimitMax = parseCount(value('--ws-rate-limit-max'));
  if (wsRateLimitMax !== undefined) out.wsRateLimitMax = wsRateLimitMax;
  const wsRateLimitWindowMs = parseCount(value('--ws-rate-limit-window-ms'));
  if (wsRateLimitWindowMs !== undefined) out.wsRateLimitWindowMs = wsRateLimitWindowMs;
  if (args.includes('--no-ws-rate-limit')) out.wsRateLimitDisabled = true;
  return out;
};

const main = async (): Promise<void> => {
  installProcessGuard('网关');
  const rawArgs = process.argv.slice(2);
  if (watchdogRequested(rawArgs, process.env)) {
    const dataDir = dataDirFromArgs(rawArgs);
    console.log('看门狗：已启用进程级 supervisor（子进程异常退出后自动重启，延迟 500 ms 起、上限 5000 ms）');
    const handle = startSupervisor({
      command: process.execPath,
      args: [here('main.ts'), ...rawArgs.filter((arg) => arg !== '--watchdog' && arg !== '--no-watchdog')],
      env: { ...process.env, HEARTH_WATCHDOG_CHILD: '1', HEARTH_WATCHDOG_PARENT_PID: String(process.pid) },
      restartDelayMs: 500,
      maxRestartDelayMs: 5000,
      onEvent: (event) => {
        if (event.kind === 'child_exited' && (event.code !== 0 || event.signal !== null)) {
          console.error(`看门狗：子进程退出（code=${event.code === null || event.code === undefined ? '—' : event.code}, signal=${event.signal ?? '—'}），准备重启`);
        } else if (event.kind === 'restart_scheduled') {
          console.log(`看门狗：将在 ${event.delayMs ?? 0} ms 后重启子进程（第 ${event.attempt} 次启动）`);
          try {
            createJournal(dataDir).audit('ops.supervisor_restart', {
              attempt: event.attempt, delayMs: event.delayMs ?? 0, exitCode: event.code ?? null, signal: event.signal ?? null,
            });
          } catch {
            // An audit failure must not prevent the restart.
          }
        } else if (event.kind === 'spawn_error') {
          console.error(`看门狗：子进程启动失败：${event.message ?? '未知错误'}`);
        }
      },
    });
    const summary = await handle.wait();
    console.log(`看门狗：已停止（重启 ${summary.restarts} 次，原因 ${summary.reason}）`);
    process.exitCode = summary.reason === 'max_restarts' ? 1 : 0;
    return;
  }
  const options = parse(rawArgs);
  const scene = demoScene();
  const plan = demoPlan(scene);
  const hasAccounts = options.accounts !== undefined && options.accounts.length > 0;
  if (hasAccounts && options.token !== undefined) {
    console.error('不能同时使用 --accounts 与 --token：多账号模式自带各自令牌');
    process.exit(1);
  }
  // Without a token anyone on the network could watch the home: so a token is made up unless the hub was
  // told not to bother, or per-account credentials were supplied.
  const token = options.dev || options.noAuth || hasAccounts ? undefined : (options.token ?? randomBytes(12).toString('base64url'));
  if ((options.tlsCert === undefined) !== (options.tlsKey === undefined)) {
    console.error('TLS 配置不完整：--tls-cert 与 --tls-key（或 HEARTH_TLS_CERT / HEARTH_TLS_KEY）必须同时提供');
    process.exit(1);
  }
  const tls = options.tlsCert !== undefined && options.tlsKey !== undefined
    ? { cert: readFileSync(options.tlsCert), key: readFileSync(options.tlsKey) }
    : undefined;
  if ((options.relayUrl === undefined) !== (options.relayChannel === undefined)) {
    console.error('中继配置不完整：--relay-url 与 --relay-channel（或 HEARTH_RELAY_URL / HEARTH_RELAY_CHANNEL）必须同时提供');
    process.exit(1);
  }
  if (options.credentialsOldKeys !== undefined && options.credentialsKey === undefined) {
    console.error('凭据密钥轮换需要同时提供新密钥：--credentials-key（或 HEARTH_CREDENTIAL_KEY）');
    process.exit(1);
  }
  if (options.requireWebhookSignature && options.webhookSecret === undefined) {
    console.error('已强制要求 Webhook 签名，但未配置签名密钥：请同时提供 --webhook-secret 或 HEARTH_WEBHOOK_SECRET');
    process.exit(1);
  }
  const relay = options.relayUrl !== undefined && options.relayChannel !== undefined
    ? { url: options.relayUrl, channel: options.relayChannel, ...(options.relayKey === undefined ? {} : { key: options.relayKey }) }
    : undefined;
  const notifications: {
    allowPrivateTargets?: boolean; webhookSecret?: string; webhookKeyId?: string; webhookAllowedHosts?: string[];
    webhookRetries?: number; webhookRetryDelayMs?: number; requireWebhookSignature?: boolean; requireWebhookAck?: boolean; autoReplayIntervalMs?: number;
  } = {
    ...(options.allowPrivateWebhooks ? { allowPrivateTargets: true } : {}),
    ...(options.webhookSecret === undefined ? {} : { webhookSecret: options.webhookSecret }),
    ...(options.webhookKeyId === undefined ? {} : { webhookKeyId: options.webhookKeyId }),
    ...(options.webhookAllowedHosts === undefined ? {} : { webhookAllowedHosts: options.webhookAllowedHosts }),
    ...(options.webhookRetries === undefined ? {} : { webhookRetries: options.webhookRetries }),
    ...(options.webhookRetryDelayMs === undefined ? {} : { webhookRetryDelayMs: options.webhookRetryDelayMs }),
    ...(options.requireWebhookSignature ? { requireWebhookSignature: true } : {}),
    ...(options.requireWebhookAck ? { requireWebhookAck: true } : {}),
    ...(options.autoReplayIntervalMs === undefined ? {} : { autoReplayIntervalMs: options.autoReplayIntervalMs }),
  };
  const hasNotifications = notifications.allowPrivateTargets === true
    || notifications.webhookSecret !== undefined || notifications.webhookKeyId !== undefined || notifications.webhookAllowedHosts !== undefined
    || notifications.webhookRetries !== undefined || notifications.webhookRetryDelayMs !== undefined
    || notifications.requireWebhookSignature === true || notifications.requireWebhookAck === true || notifications.autoReplayIntervalMs !== undefined;
  const rateLimit = options.rateLimitDisabled
    ? false
    : (options.rateLimitMax === undefined && options.rateLimitWindowMs === undefined
      ? undefined
      : {
        ...(options.rateLimitMax === undefined ? {} : { maxRequests: options.rateLimitMax }),
        ...(options.rateLimitWindowMs === undefined ? {} : { windowMs: options.rateLimitWindowMs }),
      });
  const loginRateLimit = options.loginRateLimitDisabled
    ? false
    : (options.loginRateLimitMax === undefined && options.loginRateLimitWindowMs === undefined
      ? undefined
      : {
        ...(options.loginRateLimitMax === undefined ? {} : { maxRequests: options.loginRateLimitMax }),
        ...(options.loginRateLimitWindowMs === undefined ? {} : { windowMs: options.loginRateLimitWindowMs }),
      });
  const accountRateLimit = options.accountRateLimitDisabled
    ? false
    : (options.accountRateLimitMax === undefined && options.accountRateLimitWindowMs === undefined
      ? undefined
      : {
        ...(options.accountRateLimitMax === undefined ? {} : { maxRequests: options.accountRateLimitMax }),
        ...(options.accountRateLimitWindowMs === undefined ? {} : { windowMs: options.accountRateLimitWindowMs }),
      });
  const writeRateLimit = options.writeRateLimitDisabled
    ? false
    : (options.writeRateLimitMax === undefined && options.writeRateLimitWindowMs === undefined
      ? undefined
      : {
        ...(options.writeRateLimitMax === undefined ? {} : { maxRequests: options.writeRateLimitMax }),
        ...(options.writeRateLimitWindowMs === undefined ? {} : { windowMs: options.writeRateLimitWindowMs }),
      });
  const wsRateLimit = options.wsRateLimitDisabled
    ? false
    : (options.wsRateLimitMax === undefined && options.wsRateLimitWindowMs === undefined
      ? undefined
      : {
        ...(options.wsRateLimitMax === undefined ? {} : { maxMessages: options.wsRateLimitMax }),
        ...(options.wsRateLimitWindowMs === undefined ? {} : { windowMs: options.wsRateLimitWindowMs }),
      });
  let dataLock: DataDirLock | undefined;
  if (options.dataLock) {
    const acquired = acquireDataDirLock(options.dataDir);
    if (!acquired.ok) {
      console.error(acquired.message);
      process.exit(1);
    }
    dataLock = acquired.lock;
  }
  const hub = await createHub({
    scene, plan, dataDir: options.dataDir, token, port: options.port, host: options.host,
    ...(tls === undefined ? {} : { tls }),
    ...(options.accounts === undefined ? {} : { accounts: options.accounts }),
    ...(options.credentialsKey === undefined ? {} : { credentialsKey: options.credentialsKey }),
    ...(options.credentialsOldKeys === undefined ? {} : { credentialsOldKeys: options.credentialsOldKeys }),
    ...(hasNotifications ? { notifications } : {}),
    ...(options.sessionTtlMs === undefined ? {} : { auth: { sessionTtlMs: options.sessionTtlMs } }),
    ...replayHubOptions(options.replay),
    ...(options.runtimeThresholds === undefined ? {} : { runtimeThresholds: options.runtimeThresholds }),
    ...(options.persistRuntimeAdaptation ? { persistRuntimeAdaptation: true } : {}),
    ...(options.privacySwitch ? { privacySwitch: createPrivacySwitch() } : {}),
    ...(options.smartHome === undefined ? {} : { smartHome: options.smartHome }),
    ...(rateLimit === undefined ? {} : { rateLimit }),
    ...(loginRateLimit === undefined ? {} : { loginRateLimit }),
    ...(accountRateLimit === undefined ? {} : { accountRateLimit }),
    ...(writeRateLimit === undefined ? {} : { writeRateLimit }),
    ...(wsRateLimit === undefined ? {} : { wsRateLimit }),
    ...(relay === undefined ? {} : { relay }),
    // apps/hub/src → apps/web/dist.
    webDir: options.dev ? undefined : here('../../web/dist'),
  }).catch((error: unknown) => {
    dataLock?.release();
    throw error;
  });
  if (options.drill !== undefined) hub.startDrill(options.drill, 1);
  console.log(`Hearth 网关已启动：${describeListenHost(hub.host, hub.url)}   状态流：${hub.wsUrl}`);
  if (dataLock !== undefined) {
    console.log('数据目录锁：已获取（防止同目录多实例并发写入）');
    if (dataLock.staleRemoved) console.log('数据目录锁：已清理失效的旧锁文件（原持有进程已不存在）');
  }
  if (token !== undefined) console.log(`配对口令：${token}   （客户端连接时出示；或用 HEARTH_TOKEN / --token 指定）`);
  else if (hasAccounts) {
    console.log(`多账号模式：已加载 ${options.accounts?.length ?? 0} 个账号（角色权限与 TOTP 按 accounts 文件执行）`);
    if (options.credentialsKey !== undefined) console.log('凭据加密：已用凭据密钥加密保存凭据文件中的 TOTP 密钥（AES-256-GCM）');
    if (options.credentialsOldKeys !== undefined) console.log(`凭据密钥轮换：已用 ${options.credentialsOldKeys.length} 个旧密钥解密并以当前密钥重加密凭据文件`);
  } else console.log('未设口令：能访问本机端口的任何人都可以查看。仅限本机开发使用。');
  console.log(`演练：${hub.driver.drill?.id ?? '无'}   数据目录：${options.dataDir}`);
  if (options.allowPrivateWebhooks) console.log('通知 Webhook：已允许本机/内网目标（仅限本地开发；存在 SSRF 风险）');
  if (options.webhookSecret !== undefined) console.log('通知 Webhook：已启用 HMAC-SHA256 签名（x-hearth-timestamp/x-hearth-nonce/x-hearth-signature，不打印密钥）');
  if (options.webhookKeyId !== undefined && options.webhookSecret !== undefined) console.log(`通知 Webhook：签名密钥标识 ${options.webhookKeyId.trim()}`);
  if (options.requireWebhookSignature) console.log('通知 Webhook：已强制要求签名（未配置签名密钥时拒绝启用 webhook 渠道）');
  if (options.requireWebhookAck) console.log('通知 Webhook：已要求接收端返回 ACK（2xx 响应须为 {"ack":true,"deliveryId":"<投递 id>"}）');
  if (options.webhookAllowedHosts !== undefined) console.log(`通知 Webhook：已限制目标主机白名单（${options.webhookAllowedHosts.length} 项）`);
  if (options.webhookRetries !== undefined) console.log(`通知 Webhook：失败重试 ${options.webhookRetries} 次（基础退避 ${options.webhookRetryDelayMs ?? 500} ms）`);
  if (options.autoReplayIntervalMs !== undefined) {
    const every = normalizeAutoReplayIntervalMs(options.autoReplayIntervalMs);
    console.log(every > 0 ? `通知死信：每 ${every} ms 自动重投递（每轮最多 10 条，受重放上限约束）` : '通知死信：自动重投递已关闭');
  }
  if (options.sessionTtlMs !== undefined) console.log(`TOTP 会话有效期配置：${options.sessionTtlMs} ms（低于 1000 按 1000）`);
  for (const line of describeReplayCli(options.replay)) console.log(line);
  const runtimeThresholdsText = describeRuntimeThresholds(options.runtimeThresholds);
  if (runtimeThresholdsText !== undefined) console.log(runtimeThresholdsText);
  if (options.persistRuntimeAdaptation) console.log('运行期自适配持久化：已启用（学习基线与未清除建议保存到数据目录 runtime-adaptation.json）');
  const smartHomeText = describeSmartHome(options.smartHome);
  if (smartHomeText !== undefined) console.log(smartHomeText);
  if (rateLimit === false) console.log('API 来源限流：已关闭');
  else console.log(`API 来源限流：每来源 IP ${rateLimit?.maxRequests ?? DEFAULT_RATE_LIMIT_MAX_REQUESTS} 次 / ${rateLimit?.windowMs ?? DEFAULT_RATE_LIMIT_WINDOW_MS} ms（固定窗口，超出返回 429）`);
  if (loginRateLimit === false) console.log('API 登录限流：已关闭');
  else console.log(`API 登录限流：每来源 IP ${loginRateLimit?.maxRequests ?? DEFAULT_API_LOGIN_RATE_LIMIT_MAX_REQUESTS} 次 / ${loginRateLimit?.windowMs ?? DEFAULT_RATE_LIMIT_WINDOW_MS} ms（固定窗口，仅 POST /api/session，超出返回 429）`);
  if (accountRateLimit === false) console.log('API 账号限流：已关闭');
  else console.log(`API 账号限流：每账号 ${accountRateLimit?.maxRequests ?? DEFAULT_API_ACCOUNT_RATE_LIMIT_MAX_REQUESTS} 次 / ${accountRateLimit?.windowMs ?? DEFAULT_RATE_LIMIT_WINDOW_MS} ms（固定窗口，认证后按账号，超出返回 429）`);
  if (writeRateLimit === false) console.log('API 写入限流：已关闭');
  else console.log(`API 写入限流：每账号 ${writeRateLimit?.maxRequests ?? DEFAULT_API_WRITE_RATE_LIMIT_MAX_REQUESTS} 次 / ${writeRateLimit?.windowMs ?? DEFAULT_RATE_LIMIT_WINDOW_MS} ms（固定窗口，认证且 RBAC 通过后的写动作，超出返回 429）`);
  if (wsRateLimit === false) console.log('WS 消息限流：已关闭');
  else console.log(`WS 消息限流：每连接 ${wsRateLimit?.maxMessages ?? DEFAULT_WS_RATE_LIMIT_MAX_MESSAGES} 条 / ${wsRateLimit?.windowMs ?? DEFAULT_WS_RATE_LIMIT_WINDOW_MS} ms（超出关闭连接 4008）`);
  if (hub.relay !== undefined) {
    console.log(`远程中继：${hub.relay.url} 通道 ${hub.relay.channel}`);
    console.log(`网关公钥（交给远端观看者固定）：${hub.relay.publicKey}`);
  }
  if (options.privacySwitch) console.log('物理隐私开关：已启用（仅本机回环、仅所有者）——本机适配器用 POST /api/privacy/switch { engaged } 拨动');
  const stop = async (): Promise<void> => {
    try {
      await hub.close();
    } finally {
      dataLock?.release();
      process.exit(0);
    }
  };
  process.on('SIGINT', () => {
    void stop();
  });
  process.on('SIGTERM', () => {
    void stop();
  });
  const parentPid = parentPidOf(process.env);
  if (parentPid !== undefined) {
    // The supervisor owns us: if it disappears without forwarding a signal (e.g. killed on Windows), stop.
    const monitor = setInterval(() => {
      try {
        process.kill(parentPid, 0);
      } catch {
        clearInterval(monitor);
        void stop();
      }
    }, 500);
    monitor.unref?.();
  }
};

main().catch((error: unknown) => {
  console.error('网关启动失败：', error);
  process.exit(1);
});
