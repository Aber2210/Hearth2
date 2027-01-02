// Install guidance preflight (F13-06): checks a would-be hub deployment's environment and configuration
// before startup and returns an installer checklist. It only reads files and briefly binds a local socket;
// it never edits config, starts the hub or includes secret values in its report. Rules mirror main.ts/server.ts.

import { accessSync, constants, existsSync, readFileSync, statSync } from 'node:fs';
import { createServer } from 'node:net';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseCredentialsKey } from './accountStore.ts';
import { loadAccountsFile } from './accountsFile.ts';
import type { AccountConfig } from './auth.ts';
import { inspectDataDirLock } from './dataDirLock.ts';
import { base32Decode } from './totp.ts';
import { listenHost } from './listenHost.ts';

export type PreflightStatus = 'pass' | 'warn' | 'fail';

export interface PreflightCheck {
  id: string;
  title: string;
  status: PreflightStatus;
  detail: string;
  hint?: string;
}

export interface InstallGuideStep {
  title: string;
  detail: string;
}

export interface AccountsSummary {
  total: number;
  owner: number;
  caregiver: number;
  guest: number;
  totpRequired: number;
}

export interface InstallPreflightOptions {
  dataDir: string;
  port: number;
  /** Interface the hub would listen on; defaults like server.ts (loopback 127.0.0.1 unless host is explicit). */
  host?: string;
  accountsFile?: string;
  token?: string;
  noAuth?: boolean;
  dev?: boolean;
  noDataLock?: boolean;
  /** Directory holding the built web app; defaults to apps/web/dist. */
  webDir?: string;
  tlsCert?: string;
  tlsKey?: string;
  relayUrl?: string;
  relayChannel?: string;
  relayKey?: string;
  credentialsKey?: string;
  credentialsOldKeys?: readonly string[];
  allowPrivateWebhooks?: boolean;
  webhookSecret?: string;
  requireWebhookSignature?: boolean;
  requireWebhookAck?: boolean;
  replayAnchorKey?: string;
  /** True when an Ed25519 anchor private/public key file is configured (N-13, WU-285). */
  replayAnchorEd25519?: boolean;
  /** Secret flags passed on the command line (reported as a warning: process lists can see them). */
  argvSecretFlags?: readonly string[];
  /** Node version override for tests. */
  nodeVersion?: string;
  /** Skip the live port bind probe (restricted environments). */
  skipPortProbe?: boolean;
}

export interface InstallPreflightReport {
  ok: boolean;
  counts: { pass: number; warn: number; fail: number };
  checks: PreflightCheck[];
  accounts?: AccountsSummary;
  guide: InstallGuideStep[];
  nodeVersion: string;
  platform: string;
  host: string;
  estimatedMinutes: number;
  budgetMinutes: number;
}

export const INSTALL_BUDGET_MINUTES = 30;
export const INSTALL_ESTIMATED_MINUTES = 25;
const MIN_NODE_VERSION = [22, 18, 0] as const;
const DEFAULT_WEB_DIR = fileURLToPath(new URL('../../web/dist', import.meta.url));

export const INSTALL_GUIDE: readonly InstallGuideStep[] = [
  { title: '准备环境', detail: '安装 Node.js ≥ 22.18，在仓库根目录执行 npm ci 与 npm run build（生成 apps/web/dist，预计 5 分钟）。' },
  { title: '配置账号', detail: '创建 accounts.json（非空数组，每项 { id, name?, role: owner|caregiver|guest, token, totpSecret? }，至少 1 个 owner，id 与 token 不重复），并限制为仅本人可读；或改用共享口令 HEARTH_TOKEN（两者互斥）。' },
  { title: '准备密钥', detail: '生成 32 字节凭据密钥放入环境变量 HEARTH_CREDENTIAL_KEY（64 位 hex 或 43 位 base64url，用于 TOTP 静态加密）；可选 HEARTH_REPLAY_ANCHOR_KEY；启用远程访问时准备 HEARTH_TLS_CERT/HEARTH_TLS_KEY 或 TLS 反向代理。密钥放环境变量，避免出现在命令行。' },
  { title: '运行预检', detail: '执行 npm run install:preflight -- --data <数据目录> --accounts <accounts.json> --port 8787；按输出修复失败项，并确认警告可接受（预计 2 分钟）。' },
  { title: '启动网关', detail: '执行 npm start（带进程级看门狗），或 node apps/hub/src/main.ts --port 8787 --data <数据目录> --accounts <accounts.json>；确认日志出现“Hearth 网关已启动”与“数据目录锁：已获取”（预计 2 分钟）。' },
  { title: '首次访问与自检', detail: '打开 http://127.0.0.1:8787，用 owner 令牌/口令配对（TOTP 账号需输入当前 6 位码）；在侧栏“运维与诊断”确认诊断正常与检查项通过，并导出配置备份（预计 5 分钟）。' },
];

const versionAtLeast = (actual: string, minimum: readonly [number, number, number]): boolean => {
  const parts = actual.trim().replace(/^v/i, '').split('.').map((part) => Number.parseInt(part, 10));
  const major = parts[0];
  const minor = parts[1];
  if (major === undefined || minor === undefined || !Number.isFinite(major) || !Number.isFinite(minor)) return false;
  if (major !== minimum[0]) return major > minimum[0];
  if (minor !== minimum[1]) return minor > minimum[1];
  const patch = parts[2] ?? 0;
  return Number.isFinite(patch) && patch >= minimum[2];
};

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

const check = (id: string, title: string, status: PreflightStatus, detail: string, hint?: string): PreflightCheck => ({
  id, title, status, detail, ...(hint === undefined ? {} : { hint }),
});

const readText = (path: string): { ok: true; text: string } | { ok: false; message: string } => {
  try {
    return { ok: true, text: readFileSync(path, 'utf8') };
  } catch (error) {
    return { ok: false, message: messageOf(error) };
  }
};

const probePort = (port: number, host: string): Promise<{ ok: true } | { ok: false; code: string; message: string }> =>
  new Promise((done) => {
    const server = createServer();
    const onError = (error: NodeJS.ErrnoException): void => {
      server.removeListener('listening', onListening);
      server.removeListener('error', onError);
      done({ ok: false, code: error.code ?? 'ERROR', message: error.message });
    };
    const onListening = (): void => {
      server.removeListener('error', onError);
      server.removeListener('listening', onListening);
      server.close(() => done({ ok: true }));
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen({ port, host, exclusive: true });
  });

const validateAccounts = (accounts: readonly AccountConfig[]): { errors: string[]; summary: AccountsSummary } => {
  const errors: string[] = [];
  const ids = new Set<string>();
  const tokens = new Set<string>();
  const summary: AccountsSummary = { total: accounts.length, owner: 0, caregiver: 0, guest: 0, totpRequired: 0 };
  accounts.forEach((account, index) => {
    const label = `accounts[${index}]${account.id.trim() === '' ? '' : `（id ${account.id}）`}`;
    if (account.id.trim() === '') errors.push(`accounts[${index}].id 不能为空`);
    else if (ids.has(account.id)) errors.push(`${label} 的 id 重复`);
    ids.add(account.id);
    if (account.token.trim() === '') errors.push(`${label} 的 token 不能为空`);
    else {
      if (tokens.has(account.token)) errors.push(`${label} 的 token 与其他账号重复（不显示令牌）`);
      tokens.add(account.token);
    }
    summary[account.role] += 1;
    if (account.totpSecret !== undefined) {
      summary.totpRequired += 1;
      try {
        base32Decode(account.totpSecret);
      } catch {
        errors.push(`${label} 的 TOTP 密钥不是合法 base32`);
      }
    }
  });
  if (summary.owner === 0) errors.push('accounts 至少需要 1 个 owner 账号（否则无法执行运维与配置操作）');
  return { errors, summary };
};

const checkDataDir = (raw: string): PreflightCheck => {
  if (raw.trim() === '') {
    return check('data_dir', '数据目录', 'fail', '缺少数据目录参数', '用 --data <目录>（默认 apps/hub/data）指定');
  }
  const path = resolve(raw.trim());
  if (!existsSync(path)) {
    return check('data_dir', '数据目录', 'warn', `数据目录尚不存在，网关首次启动时会自动创建：${path}`, '确认父目录可写，或先手动创建该目录');
  }
  let isDirectory = false;
  try {
    isDirectory = statSync(path).isDirectory();
  } catch (error) {
    return check('data_dir', '数据目录', 'fail', `无法访问数据目录 ${path}：${messageOf(error)}`, '检查路径权限');
  }
  if (!isDirectory) return check('data_dir', '数据目录', 'fail', `数据目录路径已存在但不是目录：${path}`, '改用目录路径');
  try {
    accessSync(path, constants.R_OK | constants.W_OK | constants.X_OK);
  } catch (error) {
    return check('data_dir', '数据目录', 'fail', `数据目录不可读写：${path}（${messageOf(error)}）`, '为该目录授予读写权限');
  }
  return check('data_dir', '数据目录', 'pass', `数据目录可读写：${path}`);
};

const checkDataLock = (rawDataDir: string, noDataLock: boolean): PreflightCheck => {
  if (noDataLock) {
    return check('data_lock', '数据目录单实例锁', 'warn', '已关闭数据目录单实例锁（--no-data-lock / HEARTH_NO_DATA_LOCK）：仅确认不会并发启动多个网关时使用', '多实例并发写同一数据目录可能损坏状态，建议移除该选项');
  }
  if (rawDataDir.trim() === '') return check('data_lock', '数据目录单实例锁', 'fail', '缺少数据目录，无法检查单实例锁');
  const result = inspectDataDirLock(resolve(rawDataDir.trim()));
  if (result.state === 'absent') return check('data_lock', '数据目录单实例锁', 'pass', `未发现数据目录锁：${result.path}`);
  if (result.state === 'unreadable') {
    return check('data_lock', '数据目录单实例锁', 'warn', `数据目录锁文件不可读：${result.path}；启动时若无法清理将拒绝启动`, '检查锁文件权限，或确认无网关运行后手动删除');
  }
  if (result.state === 'malformed') {
    return check('data_lock', '数据目录单实例锁', 'warn', `发现无效的数据目录锁文件：${result.path}；网关启动时会按失效锁清理`);
  }
  const who = `${result.holder.hostname} pid=${result.holder.pid}（自 ${result.holder.startedAt}）`;
  if (!result.sameHost) {
    return check('data_lock', '数据目录单实例锁', 'fail', `数据目录锁由另一台主机持有（${who}），无法确认其是否仍存活，网关将按 fail-closed 拒绝启动`, '确认后手动删除锁文件，或改用独立数据目录');
  }
  if (result.alive) {
    return check('data_lock', '数据目录单实例锁', 'fail', `数据目录正被网关进程占用（${who}），同一数据目录不能同时运行两个网关`, '先停止占用该目录的网关，或用 --data 指定其他目录');
  }
  return check('data_lock', '数据目录单实例锁', 'warn', `发现失效的数据目录锁（原进程 ${who} 已不存在），网关启动时会自动清理`);
};

const checkWebBuild = (webDir: string | undefined, dev: boolean): PreflightCheck => {
  if (dev) return check('web_build', 'Web 构建产物', 'pass', '开发模式（--dev / npm run dev）：界面由 Vite 提供，无需 Web 构建产物');
  const dir = resolve(webDir ?? DEFAULT_WEB_DIR);
  const index = join(dir, 'index.html');
  if (existsSync(index)) return check('web_build', 'Web 构建产物', 'pass', `Web 构建产物存在：${index}`);
  return check('web_build', 'Web 构建产物', 'warn', `未找到 Web 构建产物：${index}；网关启动后只提供 API 与状态流`, '在仓库根目录执行 npm run build（或使用 --dev 配合 Vite）');
};

interface AuthCheckResult {
  check: PreflightCheck;
  summary?: AccountsSummary;
}

const checkAuth = (options: InstallPreflightOptions): AuthCheckResult => {
  const token = options.token;
  const accountsFile = options.accountsFile === undefined || options.accountsFile.trim() === '' ? undefined : options.accountsFile.trim();
  if (accountsFile === undefined) {
    if (token !== undefined && token !== '') {
      if (token.length < 16) {
        return { check: check('auth', '账号与口令', 'warn', '使用共享配对口令（--token / HEARTH_TOKEN，不打印），但长度不足 16 字符', '建议使用至少 16 字符的随机口令，或改用 accounts 文件启用多角色与 TOTP') };
      }
      return { check: check('auth', '账号与口令', 'pass', '使用共享配对口令（--token / HEARTH_TOKEN，不打印）') };
    }
    if (options.noAuth || options.dev) {
      return { check: check('auth', '账号与口令', 'warn', '未启用口令（--no-auth / --dev）：能访问网关端口的任何人都可以查看', '仅限本机开发使用；正式部署请配置 accounts 文件或口令') };
    }
    return { check: check('auth', '账号与口令', 'pass', '未配置账号或口令：启动时会生成随机配对口令并打印到控制台，请记录并妥善保管') };
  }
  if (token !== undefined && token !== '') {
    return { check: check('auth', '账号与口令', 'fail', '不能同时使用 accounts 文件与共享口令（--token / HEARTH_TOKEN）：多账号模式自带各自令牌', '移除 --token / HEARTH_TOKEN 或改用单口令模式') };
  }
  let accounts: AccountConfig[];
  try {
    accounts = loadAccountsFile(accountsFile);
  } catch (error) {
    return {
      check: check('auth', '账号与口令', 'fail', `accounts 文件无效：${messageOf(error)}`,
        'accounts 文件须为非空 JSON 数组，每项 { id, name?, role: owner|caregiver|guest, token, totpSecret? }'),
    };
  }
  const { errors, summary } = validateAccounts(accounts);
  if (errors.length > 0) {
    return { check: check('auth', '账号与口令', 'fail', `accounts 文件校验失败（${errors.length} 项）：${errors.join('；')}`, '按提示修正 accounts 文件后重跑预检'), summary };
  }
  const detail = `accounts 文件有效：${summary.total} 个账号（owner ${summary.owner}、caregiver ${summary.caregiver}、guest ${summary.guest}，需 TOTP ${summary.totpRequired} 个；不显示令牌与 TOTP 密钥）`;
  if (process.platform !== 'win32') {
    try {
      if ((statSync(accountsFile).mode & 0o077) !== 0) {
        return { check: check('auth', '账号与口令', 'warn', `${detail}；文件权限过宽（其他用户可读，含凭据，建议 chmod 600）`, '执行 chmod 600 <accounts.json>'), summary };
      }
    } catch {
      // Permission metadata unavailable: the file was already parsed above.
    }
  }
  return { check: check('auth', '账号与口令', 'pass', detail), summary };
};

const checkCredentials = (key: string | undefined, oldKeys: readonly string[], summary: AccountsSummary | undefined): PreflightCheck => {
  if (key === undefined || key.trim() === '') {
    if (oldKeys.length > 0) {
      return check('credentials_key', '凭据密钥', 'fail', '配置了旧凭据密钥（--credentials-key-old / HEARTH_CREDENTIAL_KEY_OLD）但缺少新凭据密钥', '轮换时必须同时提供 --credentials-key 或 HEARTH_CREDENTIAL_KEY');
    }
    const totp = summary?.totpRequired ?? 0;
    if (totp > 0) {
      return check('credentials_key', '凭据密钥', 'warn', `未配置凭据密钥：${totp} 个 TOTP 账号的密钥将以明文保存在凭据文件`, '通过 HEARTH_CREDENTIAL_KEY 提供 32 字节密钥（64 位 hex 或 43 位 base64url），启用 AES-256-GCM 静态加密');
    }
    return check('credentials_key', '凭据密钥', 'pass', '未配置凭据密钥（当前没有需要加密的 TOTP 密钥）');
  }
  try {
    parseCredentialsKey(key);
  } catch (error) {
    return check('credentials_key', '凭据密钥', 'fail', `凭据密钥格式无效：${messageOf(error)}（不打印密钥）`, '使用 32 字节密钥：HEARTH_CREDENTIAL_KEY 设为 64 位 hex 或 43 位 base64url');
  }
  for (let index = 0; index < oldKeys.length; index += 1) {
    try {
      parseCredentialsKey(oldKeys[index] ?? '');
    } catch (error) {
      return check('credentials_key', '凭据密钥', 'fail', `旧凭据密钥 #${index + 1} 格式无效：${messageOf(error)}（不打印密钥）`, '旧密钥同样须为 32 字节：64 位 hex 或 43 位 base64url，逗号分隔');
    }
  }
  const rotation = oldKeys.length > 0 ? `；另配置 ${oldKeys.length} 个旧密钥用于轮换解密` : '';
  return check('credentials_key', '凭据密钥', 'pass', `凭据密钥格式有效（32 字节，不打印）${rotation}`);
};

const checkTls = (options: InstallPreflightOptions, host: string): PreflightCheck => {
  const certPath = options.tlsCert;
  const keyPath = options.tlsKey;
  const hasCert = certPath !== undefined && certPath !== '';
  const hasKey = keyPath !== undefined && keyPath !== '';
  if (hasCert !== hasKey) {
    return check('tls', 'TLS 配置', 'fail', 'TLS 配置不完整：--tls-cert 与 --tls-key（或 HEARTH_TLS_CERT / HEARTH_TLS_KEY）必须同时提供', '同时提供证书与私钥，或都留空并在反向代理处终止 TLS');
  }
  if (hasCert && hasKey && certPath !== undefined && certPath !== '' && keyPath !== undefined && keyPath !== '') {
    const cert = readText(certPath);
    if (!cert.ok) return check('tls', 'TLS 配置', 'fail', `无法读取 TLS 证书：${cert.message}`, '检查 --tls-cert / HEARTH_TLS_CERT 路径与权限');
    if (!cert.text.includes('-----BEGIN CERTIFICATE-----')) {
      return check('tls', 'TLS 配置', 'fail', 'TLS 证书文件不是 PEM 格式（缺少 -----BEGIN CERTIFICATE-----）', '导出 PEM 格式服务器证书与完整证书链');
    }
    const key = readText(keyPath);
    if (!key.ok) return check('tls', 'TLS 配置', 'fail', `无法读取 TLS 私钥：${key.message}`, '检查 --tls-key / HEARTH_TLS_KEY 路径与权限');
    if (!/-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(key.text)) {
      return check('tls', 'TLS 配置', 'fail', 'TLS 私钥文件不是 PEM 格式（缺少 -----BEGIN ... PRIVATE KEY-----）', '使用 PEM 格式私钥（建议 PKCS#8）');
    }
    return check('tls', 'TLS 配置', 'pass', '已配置 TLS 证书与私钥（HTTPS/WSS）');
  }
  if (host === '127.0.0.1' || host === '::1' || host === 'localhost') {
    return check('tls', 'TLS 配置', 'pass', `未配置 TLS：仅监听本机地址 ${host}`);
  }
  return check('tls', 'TLS 配置', 'warn', `未配置 TLS：网关将监听 ${host}，HTTP/WS 流量为明文`, '生产环境请配置 --tls-cert/--tls-key（HEARTH_TLS_CERT/HEARTH_TLS_KEY）或置于 TLS 反向代理之后；仅本机开发可用 --host 127.0.0.1');
};

const checkPort = async (options: InstallPreflightOptions, host: string): Promise<PreflightCheck> => {
  const port = options.port;
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    return check('port', '监听端口', 'fail', `端口必须是 0–65535 的整数（当前：${String(port)}）`, '用 --port 或 PORT 指定端口');
  }
  if (port === 0) return check('port', '监听端口', 'pass', '端口为 0：由系统自动分配空闲端口');
  if (options.skipPortProbe) return check('port', '监听端口', 'pass', `已跳过端口探测（端口 ${port}）`);
  const result = await probePort(port, host);
  if (result.ok) return check('port', '监听端口', 'pass', `端口 ${port} 在 ${host} 可绑定`);
  if (result.code === 'EADDRINUSE') {
    return check('port', '监听端口', 'fail', `端口 ${port} 在 ${host} 不可用：已被占用`, '更换 --port 或停止占用该端口的进程');
  }
  if (result.code === 'EACCES') {
    return check('port', '监听端口', 'fail', `端口 ${port} 在 ${host} 不可用：无权限绑定`, '改用 1024 以上端口，或仅本机开发时指定 --host 127.0.0.1');
  }
  return check('port', '监听端口', 'fail', `无法探测端口 ${port}：${result.code}`, result.message);
};

const checkRelay = (relayUrlRaw: string | undefined, relayChannelRaw: string | undefined): PreflightCheck => {
  const relayUrl = relayUrlRaw?.trim() ?? '';
  const relayChannel = relayChannelRaw?.trim() ?? '';
  if (relayUrl === '' && relayChannel === '') {
    return check('relay', '远程中继', 'pass', '未配置远程中继（仅本机/局域网访问）');
  }
  if (relayUrl === '' || relayChannel === '') {
    return check('relay', '远程中继', 'fail', '中继配置不完整：--relay-url 与 --relay-channel（或 HEARTH_RELAY_URL / HEARTH_RELAY_CHANNEL）必须同时提供', '同时配置中继地址与通道名，或都留空');
  }
  if (!/^wss?:\/\//i.test(relayUrl)) {
    return check('relay', '远程中继', 'fail', '中继地址必须以 ws:// 或 wss:// 开头', '例如 wss://relay.example.com/relay');
  }
  const local = /^wss?:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?(?:\/|$)/i.test(relayUrl);
  if (/^ws:\/\//i.test(relayUrl) && !local) {
    return check('relay', '远程中继', 'warn', '中继使用明文 ws:// 连接非本机地址', '请改用 wss://，或仅连接经 TLS 隧道/反向代理的中继');
  }
  return check('relay', '远程中继', 'pass', '中继配置成对（url 与 channel 已设置）');
};

const checkWebhook = (options: InstallPreflightOptions): PreflightCheck => {
  if (options.requireWebhookSignature && (options.webhookSecret === undefined || options.webhookSecret === '')) {
    return check('webhook', '通知 Webhook', 'fail', '已强制要求 Webhook 签名，但未配置签名密钥', '请同时提供 --webhook-secret 或 HEARTH_WEBHOOK_SECRET');
  }
  if (options.allowPrivateWebhooks) {
    return check('webhook', '通知 Webhook', 'warn', '已允许 Webhook 指向本机/内网目标（--notify-allow-private-webhooks / HEARTH_NOTIFY_ALLOW_PRIVATE_WEBHOOKS）：存在 SSRF 风险', '仅限本地开发；正式部署请移除此选项并配置域名白名单');
  }
  if (options.webhookSecret !== undefined && options.webhookSecret !== '') {
    const forced = options.requireWebhookSignature ? '，并强制要求签名' : '';
    return check('webhook', '通知 Webhook', 'pass', `已配置 Webhook 签名密钥（不打印）${forced}`);
  }
  return check('webhook', '通知 Webhook', 'pass', 'Webhook 使用默认配置（SSRF 防护开启，未强制签名、未预设密钥）');
};

const checkReplayAnchor = (key: string | undefined, hasEd25519 = false): PreflightCheck => {
  if (key !== undefined && key !== '') {
    return check('replay_anchor', '回放锚点签名', 'pass', '已配置回放锚点 HMAC 签名密钥（不打印）');
  }
  if (hasEd25519) {
    return check('replay_anchor', '回放锚点签名', 'pass', '已配置回放锚点 Ed25519 非对称签名密钥文件（公钥校验，不打印私钥）');
  }
  return check('replay_anchor', '回放锚点签名', 'warn', '未配置回放锚点签名密钥（HEARTH_REPLAY_ANCHOR_KEY）：回放锚点仅有哈希链，同机攻击者可重算', '可选配置共享密钥启用 HMAC-SHA256 锚点签名与离线审计');
};

export async function runInstallPreflight(options: InstallPreflightOptions): Promise<InstallPreflightReport> {
  const nodeVersion = options.nodeVersion ?? process.versions.node;
  const nodeOk = versionAtLeast(nodeVersion, MIN_NODE_VERSION);
  const nodeCheck = nodeOk
    ? check('node_version', 'Node.js 版本', 'pass', `Node.js ${nodeVersion} 满足 ≥ ${MIN_NODE_VERSION.join('.')}`)
    : check('node_version', 'Node.js 版本', 'fail', `Node.js ${nodeVersion} 低于要求 ≥ ${MIN_NODE_VERSION.join('.')}`, '升级到 Node.js 22.18 或更高版本（package.json engines）');
  const accountsFile = options.accountsFile !== undefined && options.accountsFile.trim() !== '' ? options.accountsFile : undefined;
  const hasSharedToken = options.token !== undefined && options.token !== '';
  const derivedHost = listenHost(options.host, accountsFile !== undefined || hasSharedToken);
  const auth = checkAuth(options);
  const checks: PreflightCheck[] = [
    nodeCheck,
    checkDataDir(options.dataDir),
    checkDataLock(options.dataDir, options.noDataLock === true),
    checkWebBuild(options.webDir, options.dev === true),
    auth.check,
    checkCredentials(options.credentialsKey, options.credentialsOldKeys ?? [], auth.summary),
    checkTls(options, derivedHost),
    await checkPort(options, derivedHost),
    checkRelay(options.relayUrl, options.relayChannel),
    checkWebhook(options),
    checkReplayAnchor(options.replayAnchorKey, options.replayAnchorEd25519),
  ];
  if (options.argvSecretFlags !== undefined && options.argvSecretFlags.length > 0) {
    checks.push(check('argv_secrets', '命令行密钥参数', 'warn', `密钥类参数出现在命令行（${options.argvSecretFlags.join('、')}），可能被同机进程列表看到`, '改用环境变量 HEARTH_TOKEN / HEARTH_CREDENTIAL_KEY / HEARTH_CREDENTIAL_KEY_OLD / HEARTH_WEBHOOK_SECRET / HEARTH_REPLAY_ANCHOR_KEY / HEARTH_RELAY_KEY'));
  }
  const counts = { pass: 0, warn: 0, fail: 0 };
  for (const item of checks) counts[item.status] += 1;
  return {
    ok: counts.fail === 0, counts, checks, ...(auth.summary === undefined ? {} : { accounts: auth.summary }),
    guide: [...INSTALL_GUIDE], nodeVersion, platform: process.platform, host: derivedHost,
    estimatedMinutes: INSTALL_ESTIMATED_MINUTES, budgetMinutes: INSTALL_BUDGET_MINUTES,
  };
}

const STATUS_LABEL: Record<PreflightStatus, string> = { pass: '通过', warn: '警告', fail: '失败' };

export function formatPreflightReport(report: InstallPreflightReport): string {
  const lines: string[] = [];
  lines.push(`Hearth 安装引导（F13-06）：目标自助安装 ≤ ${report.budgetMinutes} 分钟（不含压感地板），预计约 ${report.estimatedMinutes} 分钟。`);
  lines.push('安装步骤：');
  report.guide.forEach((step, index) => lines.push(`  ${index + 1}. ${step.title}：${step.detail}`));
  lines.push('');
  lines.push(`预检结果（通过 ${report.counts.pass} / 警告 ${report.counts.warn} / 失败 ${report.counts.fail}）：`);
  for (const item of report.checks) {
    lines.push(`  [${STATUS_LABEL[item.status]}] ${item.title}：${item.detail}${item.hint === undefined ? '' : `（建议：${item.hint}）`}`);
  }
  lines.push('');
  if (report.ok) {
    lines.push(`结论：预检通过，可以启动网关${report.counts.warn > 0 ? `（有 ${report.counts.warn} 项警告，请确认可接受；--strict 会把警告视为失败）` : ''}。`);
  } else {
    lines.push(`结论：预检未通过，请先修复 ${report.counts.fail} 项失败后再启动网关。`);
  }
  return lines.join('\n');
}
