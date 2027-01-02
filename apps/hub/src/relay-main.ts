// Entry point of the standalone relay (F12-02): a dumb forwarder for end-to-end encrypted remote viewing.
// Run behind a TLS reverse proxy for wss:// in production; it never needs the hub's keys or home data.

import {
  createRelay, DEFAULT_RELAY_ACCOUNT_EGRESS_LIMIT_MAX, DEFAULT_RELAY_ACCOUNT_EGRESS_LIMIT_MAX_BYTES,
  DEFAULT_RELAY_ACCOUNT_RATE_LIMIT_MAX, DEFAULT_RELAY_ACCOUNT_RATE_LIMIT_MAX_BYTES,
  DEFAULT_RELAY_CHANNEL_EGRESS_LIMIT_MAX, DEFAULT_RELAY_CHANNEL_EGRESS_LIMIT_MAX_BYTES,
  DEFAULT_RELAY_CHANNEL_RATE_LIMIT_MAX, DEFAULT_RELAY_CHANNEL_RATE_LIMIT_MAX_BYTES,
  DEFAULT_RELAY_EGRESS_LIMIT_MAX, DEFAULT_RELAY_EGRESS_LIMIT_MAX_BYTES,
  DEFAULT_RELAY_GLOBAL_EGRESS_LIMIT_MAX, DEFAULT_RELAY_GLOBAL_EGRESS_LIMIT_MAX_BYTES,
  DEFAULT_RELAY_GLOBAL_RATE_LIMIT_MAX, DEFAULT_RELAY_GLOBAL_RATE_LIMIT_MAX_BYTES, DEFAULT_RELAY_MAX_CHANNELS,
  DEFAULT_RELAY_MAX_CONNECTIONS, DEFAULT_RELAY_MAX_FRAME_BYTES, DEFAULT_RELAY_RATE_LIMIT_MAX_BYTES,
  DEFAULT_RELAY_ROLE_EGRESS_LIMIT_MAX, DEFAULT_RELAY_ROLE_EGRESS_LIMIT_MAX_BYTES,
  DEFAULT_RELAY_ROLE_RATE_LIMIT_MAX, DEFAULT_RELAY_ROLE_RATE_LIMIT_MAX_BYTES,
  type RelayRateLimitOptions,
} from './relay.ts';
import { installProcessGuard } from './processGuard.ts';
import { parseRelayAccountSpecs } from './relayAccounts.ts';
import { DEFAULT_RATE_LIMIT_MAX_REQUESTS, DEFAULT_RATE_LIMIT_WINDOW_MS } from './rateLimit.ts';
import {
  DEFAULT_RELAY_SHAPING_BURST_BYTES, DEFAULT_RELAY_SHAPING_BYTES_PER_SECOND, DEFAULT_RELAY_SHAPING_MAX_QUEUE_BYTES,
} from './relayShaper.ts';

const args = process.argv.slice(2);
const value = (flag: string): string | undefined => {
  const at = args.indexOf(flag);
  return at >= 0 ? args[at + 1] : undefined;
};
const parseCount = (raw: string | undefined): number | undefined => {
  const text = raw?.trim() ?? '';
  return /^\d+$/.test(text) ? Number(text) : undefined;
};
const allValues = (flag: string): string[] => {
  const out: string[] = [];
  for (let index = 0; index < args.length - 1; index += 1) {
    if (args[index] === flag) {
      const next = args[index + 1];
      if (next !== undefined) out.push(next);
    }
  }
  return out;
};
const limitOptions = (
  flags: readonly [string, string, string, string],
  envs: readonly [string, string, string, string],
): RelayRateLimitOptions | false | undefined => {
  const [maxFlag, maxBytesFlag, windowFlag, offFlag] = flags;
  const [maxEnv, maxBytesEnv, windowEnv, offEnv] = envs;
  const max = parseCount(value(maxFlag) ?? process.env[maxEnv]);
  const maxBytes = parseCount(value(maxBytesFlag) ?? process.env[maxBytesEnv]);
  const windowMs = parseCount(value(windowFlag) ?? process.env[windowEnv]);
  if (args.includes(offFlag) || ['1', 'true'].includes((process.env[offEnv] ?? '').toLowerCase())) return false;
  if (max === undefined && maxBytes === undefined && windowMs === undefined) return undefined;
  return {
    ...(max === undefined ? {} : { maxMessages: max }),
    ...(maxBytes === undefined ? {} : { maxBytes }),
    ...(windowMs === undefined ? {} : { windowMs }),
  };
};

const main = async (): Promise<void> => {
  installProcessGuard('中继');
  const portRaw = value('--port') ?? process.env.HEARTH_RELAY_PORT ?? '8788';
  const port = Number(portRaw);
  if (!/^\d+$/.test(portRaw) || !Number.isInteger(port) || port > 65535) {
    console.error('中继端口必须是 0–65535 的整数');
    process.exit(1);
  }
  const host = value('--host') ?? process.env.HEARTH_RELAY_HOST ?? '127.0.0.1';
  const key = value('--key') ?? process.env.HEARTH_RELAY_KEY;
  const hubKey = value('--hub-key') ?? process.env.HEARTH_RELAY_HUB_KEY;
  const viewerKey = value('--viewer-key') ?? process.env.HEARTH_RELAY_VIEWER_KEY;
  const envAccounts = (process.env.HEARTH_RELAY_ACCOUNTS ?? '')
    .split(',').map((part) => part.trim()).filter((part) => part !== '');
  const accounts = parseRelayAccountSpecs([...envAccounts, ...allValues('--account')]);
  const rateLimitMax = parseCount(value('--rate-limit-max') ?? process.env.HEARTH_RELAY_RATE_LIMIT_MAX);
  const rateLimitMaxBytes = parseCount(value('--rate-limit-max-bytes') ?? process.env.HEARTH_RELAY_RATE_LIMIT_MAX_BYTES);
  const rateLimitWindowMs = parseCount(value('--rate-limit-window-ms') ?? process.env.HEARTH_RELAY_RATE_LIMIT_WINDOW_MS);
  const rateLimitDisabled = args.includes('--no-rate-limit')
    || ['1', 'true'].includes((process.env.HEARTH_RELAY_NO_RATE_LIMIT ?? '').toLowerCase());
  const rateLimit = rateLimitDisabled
    ? false
    : (rateLimitMax === undefined && rateLimitMaxBytes === undefined && rateLimitWindowMs === undefined
      ? undefined
      : {
        ...(rateLimitMax === undefined ? {} : { maxMessages: rateLimitMax }),
        ...(rateLimitMaxBytes === undefined ? {} : { maxBytes: rateLimitMaxBytes }),
        ...(rateLimitWindowMs === undefined ? {} : { windowMs: rateLimitWindowMs }),
      });
  const maxConnections = parseCount(value('--max-connections') ?? process.env.HEARTH_RELAY_MAX_CONNECTIONS);
  const maxChannels = parseCount(value('--max-channels') ?? process.env.HEARTH_RELAY_MAX_CHANNELS);
  const globalLimitMax = parseCount(value('--global-rate-limit-max') ?? process.env.HEARTH_RELAY_GLOBAL_RATE_LIMIT_MAX);
  const globalLimitMaxBytes = parseCount(value('--global-rate-limit-max-bytes') ?? process.env.HEARTH_RELAY_GLOBAL_RATE_LIMIT_MAX_BYTES);
  const globalLimitWindow = parseCount(value('--global-rate-limit-window-ms') ?? process.env.HEARTH_RELAY_GLOBAL_RATE_LIMIT_WINDOW_MS);
  const globalLimitDisabled = args.includes('--no-global-rate-limit')
    || ['1', 'true'].includes((process.env.HEARTH_RELAY_NO_GLOBAL_RATE_LIMIT ?? '').toLowerCase());
  const globalRateLimit = globalLimitDisabled
    ? false
    : (globalLimitMax === undefined && globalLimitMaxBytes === undefined && globalLimitWindow === undefined
      ? undefined
      : {
        ...(globalLimitMax === undefined ? {} : { maxMessages: globalLimitMax }),
        ...(globalLimitMaxBytes === undefined ? {} : { maxBytes: globalLimitMaxBytes }),
        ...(globalLimitWindow === undefined ? {} : { windowMs: globalLimitWindow }),
      });
  const channelLimitMax = parseCount(value('--channel-rate-limit-max') ?? process.env.HEARTH_RELAY_CHANNEL_RATE_LIMIT_MAX);
  const channelLimitMaxBytes = parseCount(value('--channel-rate-limit-max-bytes') ?? process.env.HEARTH_RELAY_CHANNEL_RATE_LIMIT_MAX_BYTES);
  const channelLimitWindow = parseCount(value('--channel-rate-limit-window-ms') ?? process.env.HEARTH_RELAY_CHANNEL_RATE_LIMIT_WINDOW_MS);
  const channelLimitDisabled = args.includes('--no-channel-rate-limit')
    || ['1', 'true'].includes((process.env.HEARTH_RELAY_NO_CHANNEL_RATE_LIMIT ?? '').toLowerCase());
  const channelRateLimit = channelLimitDisabled
    ? false
    : (channelLimitMax === undefined && channelLimitMaxBytes === undefined && channelLimitWindow === undefined
      ? undefined
      : {
        ...(channelLimitMax === undefined ? {} : { maxMessages: channelLimitMax }),
        ...(channelLimitMaxBytes === undefined ? {} : { maxBytes: channelLimitMaxBytes }),
        ...(channelLimitWindow === undefined ? {} : { windowMs: channelLimitWindow }),
      });
  const egressLimitMax = parseCount(value('--egress-rate-limit-max') ?? process.env.HEARTH_RELAY_EGRESS_RATE_LIMIT_MAX);
  const egressLimitMaxBytes = parseCount(value('--egress-rate-limit-max-bytes') ?? process.env.HEARTH_RELAY_EGRESS_RATE_LIMIT_MAX_BYTES);
  const egressLimitWindow = parseCount(value('--egress-rate-limit-window-ms') ?? process.env.HEARTH_RELAY_EGRESS_RATE_LIMIT_WINDOW_MS);
  const egressLimitDisabled = args.includes('--no-egress-rate-limit')
    || ['1', 'true'].includes((process.env.HEARTH_RELAY_NO_EGRESS_RATE_LIMIT ?? '').toLowerCase());
  const egressLimit = egressLimitDisabled
    ? false
    : (egressLimitMax === undefined && egressLimitMaxBytes === undefined && egressLimitWindow === undefined
      ? undefined
      : {
        ...(egressLimitMax === undefined ? {} : { maxMessages: egressLimitMax }),
        ...(egressLimitMaxBytes === undefined ? {} : { maxBytes: egressLimitMaxBytes }),
        ...(egressLimitWindow === undefined ? {} : { windowMs: egressLimitWindow }),
      });
  const channelEgressMax = parseCount(value('--channel-egress-rate-limit-max') ?? process.env.HEARTH_RELAY_CHANNEL_EGRESS_RATE_LIMIT_MAX);
  const channelEgressMaxBytes = parseCount(value('--channel-egress-rate-limit-max-bytes') ?? process.env.HEARTH_RELAY_CHANNEL_EGRESS_RATE_LIMIT_MAX_BYTES);
  const channelEgressWindow = parseCount(value('--channel-egress-rate-limit-window-ms') ?? process.env.HEARTH_RELAY_CHANNEL_EGRESS_RATE_LIMIT_WINDOW_MS);
  const channelEgressDisabled = args.includes('--no-channel-egress-rate-limit')
    || ['1', 'true'].includes((process.env.HEARTH_RELAY_NO_CHANNEL_EGRESS_RATE_LIMIT ?? '').toLowerCase());
  const channelEgressLimit = channelEgressDisabled
    ? false
    : (channelEgressMax === undefined && channelEgressMaxBytes === undefined && channelEgressWindow === undefined
      ? undefined
      : {
        ...(channelEgressMax === undefined ? {} : { maxMessages: channelEgressMax }),
        ...(channelEgressMaxBytes === undefined ? {} : { maxBytes: channelEgressMaxBytes }),
        ...(channelEgressWindow === undefined ? {} : { windowMs: channelEgressWindow }),
      });
  const globalEgressMax = parseCount(value('--global-egress-rate-limit-max') ?? process.env.HEARTH_RELAY_GLOBAL_EGRESS_RATE_LIMIT_MAX);
  const globalEgressMaxBytes = parseCount(value('--global-egress-rate-limit-max-bytes') ?? process.env.HEARTH_RELAY_GLOBAL_EGRESS_RATE_LIMIT_MAX_BYTES);
  const globalEgressWindow = parseCount(value('--global-egress-rate-limit-window-ms') ?? process.env.HEARTH_RELAY_GLOBAL_EGRESS_RATE_LIMIT_WINDOW_MS);
  const globalEgressDisabled = args.includes('--no-global-egress-rate-limit')
    || ['1', 'true'].includes((process.env.HEARTH_RELAY_NO_GLOBAL_EGRESS_RATE_LIMIT ?? '').toLowerCase());
  const globalEgressLimit = globalEgressDisabled
    ? false
    : (globalEgressMax === undefined && globalEgressMaxBytes === undefined && globalEgressWindow === undefined
      ? undefined
      : {
        ...(globalEgressMax === undefined ? {} : { maxMessages: globalEgressMax }),
        ...(globalEgressMaxBytes === undefined ? {} : { maxBytes: globalEgressMaxBytes }),
        ...(globalEgressWindow === undefined ? {} : { windowMs: globalEgressWindow }),
      });
  const shapingDisabled = args.includes('--no-egress-shaping')
    || ['1', 'true'].includes((process.env.HEARTH_RELAY_NO_EGRESS_SHAPING ?? '').toLowerCase());
  const shapingBps = parseCount(value('--egress-shape-bps') ?? process.env.HEARTH_RELAY_EGRESS_SHAPE_BPS);
  const shapingBurst = parseCount(value('--egress-shape-burst-bytes') ?? process.env.HEARTH_RELAY_EGRESS_SHAPE_BURST_BYTES);
  const shapingQueue = parseCount(value('--egress-shape-queue-bytes') ?? process.env.HEARTH_RELAY_EGRESS_SHAPE_QUEUE_BYTES);
  const egressShaping = shapingDisabled || (shapingBps === undefined && shapingBurst === undefined && shapingQueue === undefined)
    ? undefined
    : {
      ...(shapingBps === undefined ? {} : { bytesPerSecond: shapingBps }),
      ...(shapingBurst === undefined ? {} : { burstBytes: shapingBurst }),
      ...(shapingQueue === undefined ? {} : { maxQueueBytes: shapingQueue }),
    };
  const frameLimitDisabled = args.includes('--no-frame-limit')
    || ['1', 'true'].includes((process.env.HEARTH_RELAY_NO_FRAME_LIMIT ?? '').toLowerCase());
  const maxFrameBytesRaw = parseCount(value('--max-frame-bytes') ?? process.env.HEARTH_RELAY_MAX_FRAME_BYTES);
  const maxFrameBytes = frameLimitDisabled ? false : maxFrameBytesRaw;
  const accountRateLimit = limitOptions(
    ['--account-rate-limit-max', '--account-rate-limit-max-bytes', '--account-rate-limit-window-ms', '--no-account-rate-limit'],
    ['HEARTH_RELAY_ACCOUNT_RATE_LIMIT_MAX', 'HEARTH_RELAY_ACCOUNT_RATE_LIMIT_MAX_BYTES', 'HEARTH_RELAY_ACCOUNT_RATE_LIMIT_WINDOW_MS', 'HEARTH_RELAY_NO_ACCOUNT_RATE_LIMIT'],
  );
  const accountEgressLimit = limitOptions(
    ['--account-egress-rate-limit-max', '--account-egress-rate-limit-max-bytes', '--account-egress-rate-limit-window-ms', '--no-account-egress-rate-limit'],
    ['HEARTH_RELAY_ACCOUNT_EGRESS_RATE_LIMIT_MAX', 'HEARTH_RELAY_ACCOUNT_EGRESS_RATE_LIMIT_MAX_BYTES', 'HEARTH_RELAY_ACCOUNT_EGRESS_RATE_LIMIT_WINDOW_MS', 'HEARTH_RELAY_NO_ACCOUNT_EGRESS_RATE_LIMIT'],
  );
  const roleRateLimit = limitOptions(
    ['--role-rate-limit-max', '--role-rate-limit-max-bytes', '--role-rate-limit-window-ms', '--no-role-rate-limit'],
    ['HEARTH_RELAY_ROLE_RATE_LIMIT_MAX', 'HEARTH_RELAY_ROLE_RATE_LIMIT_MAX_BYTES', 'HEARTH_RELAY_ROLE_RATE_LIMIT_WINDOW_MS', 'HEARTH_RELAY_NO_ROLE_RATE_LIMIT'],
  );
  const roleEgressLimit = limitOptions(
    ['--role-egress-rate-limit-max', '--role-egress-rate-limit-max-bytes', '--role-egress-rate-limit-window-ms', '--no-role-egress-rate-limit'],
    ['HEARTH_RELAY_ROLE_EGRESS_RATE_LIMIT_MAX', 'HEARTH_RELAY_ROLE_EGRESS_RATE_LIMIT_MAX_BYTES', 'HEARTH_RELAY_ROLE_EGRESS_RATE_LIMIT_WINDOW_MS', 'HEARTH_RELAY_NO_ROLE_EGRESS_RATE_LIMIT'],
  );
  const relay = await createRelay({
    port, host,
    ...(key === undefined || key === '' ? {} : { key }),
    ...(hubKey === undefined || hubKey === '' ? {} : { hubKey }),
    ...(viewerKey === undefined || viewerKey === '' ? {} : { viewerKey }),
    ...(accounts.length === 0 ? {} : { accounts }),
    ...(rateLimit === undefined ? {} : { rateLimit }),
    ...(maxConnections === undefined ? {} : { maxConnections }),
    ...(maxChannels === undefined ? {} : { maxChannels }),
    ...(globalRateLimit === undefined ? {} : { globalRateLimit }),
    ...(channelRateLimit === undefined ? {} : { channelRateLimit }),
    ...(roleRateLimit === undefined ? {} : { roleRateLimit }),
    ...(accountRateLimit === undefined ? {} : { accountRateLimit }),
    ...(egressLimit === undefined ? {} : { egressLimit }),
    ...(channelEgressLimit === undefined ? {} : { channelEgressLimit }),
    ...(globalEgressLimit === undefined ? {} : { globalEgressLimit }),
    ...(roleEgressLimit === undefined ? {} : { roleEgressLimit }),
    ...(accountEgressLimit === undefined ? {} : { accountEgressLimit }),
    ...(egressShaping === undefined ? {} : { egressShaping }),
    ...(maxFrameBytes === undefined ? {} : { maxFrameBytes }),
  });
  console.log(`Hearth 中继已启动：${relay.url}`);
  const roleKeys = (hubKey !== undefined && hubKey !== '') || (viewerKey !== undefined && viewerKey !== '');
  console.log(`仅转发握手公钥与密文信封，不解析家庭状态；${roleKeys ? '已启用角色专用中继键' : key === undefined || key === '' ? '未设中继共享键' : '已启用中继共享键'}`);
  if (roleKeys) {
    const state = (present: boolean): string => (present ? '已启用' : '回退共享键/未启用');
    console.log(`中继角色键：hub ${state(hubKey !== undefined && hubKey !== '')}；viewer ${state(viewerKey !== undefined && viewerKey !== '')}（不打印密钥）`);
  }
  console.log(accounts.length === 0
    ? '中继账号：未配置（沿用角色键或共享键）'
    : `中继账号：${accounts.length} 个（hub ${accounts.filter((account) => account.role === 'hub').length} 个 / viewer ${accounts.filter((account) => account.role === 'viewer').length} 个；不打印账号 ID 或令牌）`);
  if (accountRateLimit === false) console.log('中继账号限流：已关闭');
  else console.log(`中继账号限流：每账号入站 ${accountRateLimit?.maxMessages ?? DEFAULT_RELAY_ACCOUNT_RATE_LIMIT_MAX} 帧 / ${accountRateLimit?.maxBytes ?? DEFAULT_RELAY_ACCOUNT_RATE_LIMIT_MAX_BYTES} 字节 / ${accountRateLimit?.windowMs ?? DEFAULT_RATE_LIMIT_WINDOW_MS} ms（该账号全部连接合计，超出以 4429 关闭该连接）`);
  if (accountEgressLimit === false) console.log('中继账号出站限流：已关闭');
  else console.log(`中继账号出站限流：每账号出站 ${accountEgressLimit?.maxMessages ?? DEFAULT_RELAY_ACCOUNT_EGRESS_LIMIT_MAX} 帧 / ${accountEgressLimit?.maxBytes ?? DEFAULT_RELAY_ACCOUNT_EGRESS_LIMIT_MAX_BYTES} 字节 / ${accountEgressLimit?.windowMs ?? DEFAULT_RATE_LIMIT_WINDOW_MS} ms（该账号全部接收连接合计，超出以 4429 关闭接收连接）`);
  if (roleRateLimit === false) console.log('中继角色限流：已关闭');
  else console.log(`中继角色限流：每角色入站 ${roleRateLimit?.maxMessages ?? DEFAULT_RELAY_ROLE_RATE_LIMIT_MAX} 帧 / ${roleRateLimit?.maxBytes ?? DEFAULT_RELAY_ROLE_RATE_LIMIT_MAX_BYTES} 字节 / ${roleRateLimit?.windowMs ?? DEFAULT_RATE_LIMIT_WINDOW_MS} ms（hub 或 viewer 各自合计，超出以 4429 关闭该连接）`);
  if (roleEgressLimit === false) console.log('中继角色出站限流：已关闭');
  else console.log(`中继角色出站限流：每角色出站 ${roleEgressLimit?.maxMessages ?? DEFAULT_RELAY_ROLE_EGRESS_LIMIT_MAX} 帧 / ${roleEgressLimit?.maxBytes ?? DEFAULT_RELAY_ROLE_EGRESS_LIMIT_MAX_BYTES} 字节 / ${roleEgressLimit?.windowMs ?? DEFAULT_RATE_LIMIT_WINDOW_MS} ms（hub 或 viewer 各自接收合计，超出以 4429 关闭接收连接）`);
  console.log(`中继状态：${relay.url.replace(/^ws/, 'http').replace(/\/relay$/, '/status')}（GET，仅计数，不含通道名或密钥）`);
  if (rateLimit === false) console.log('中继限流：已关闭');
  else console.log(`中继限流：每连接 ${rateLimit?.maxMessages ?? DEFAULT_RATE_LIMIT_MAX_REQUESTS} 帧 / ${rateLimit?.maxBytes ?? DEFAULT_RELAY_RATE_LIMIT_MAX_BYTES} 字节 / ${rateLimit?.windowMs ?? DEFAULT_RATE_LIMIT_WINDOW_MS} ms（超出以 4429 关闭）`);
  console.log(`中继全局上限：${maxConnections ?? DEFAULT_RELAY_MAX_CONNECTIONS} 连接 / ${maxChannels ?? DEFAULT_RELAY_MAX_CHANNELS} 通道`);
  if (globalRateLimit === false) console.log('中继全局限流：已关闭');
  else console.log(`中继全局限流：所有连接合计 ${globalRateLimit?.maxMessages ?? DEFAULT_RELAY_GLOBAL_RATE_LIMIT_MAX} 帧 / ${globalRateLimit?.maxBytes ?? DEFAULT_RELAY_GLOBAL_RATE_LIMIT_MAX_BYTES} 字节 / ${globalRateLimit?.windowMs ?? DEFAULT_RATE_LIMIT_WINDOW_MS} ms（超出以 4429 关闭该连接）`);
  if (channelRateLimit === false) console.log('中继通道限流：已关闭');
  else console.log(`中继通道限流：每通道 ${channelRateLimit?.maxMessages ?? DEFAULT_RELAY_CHANNEL_RATE_LIMIT_MAX} 帧 / ${channelRateLimit?.maxBytes ?? DEFAULT_RELAY_CHANNEL_RATE_LIMIT_MAX_BYTES} 字节 / ${channelRateLimit?.windowMs ?? DEFAULT_RATE_LIMIT_WINDOW_MS} ms（hub 与 viewer 合计，超出以 4429 关闭该连接）`);
  if (egressLimit === false) console.log('中继出站限流：已关闭');
  else console.log(`中继出站限流：每接收连接出站 ${egressLimit?.maxMessages ?? DEFAULT_RELAY_EGRESS_LIMIT_MAX} 帧 / ${egressLimit?.maxBytes ?? DEFAULT_RELAY_EGRESS_LIMIT_MAX_BYTES} 字节 / ${egressLimit?.windowMs ?? DEFAULT_RATE_LIMIT_WINDOW_MS} ms（超出以 4429 关闭接收连接）`);
  if (globalEgressLimit === false) console.log('中继全局出站限流：已关闭');
  else console.log(`中继全局出站限流：所有连接合计出站 ${globalEgressLimit?.maxMessages ?? DEFAULT_RELAY_GLOBAL_EGRESS_LIMIT_MAX} 帧 / ${globalEgressLimit?.maxBytes ?? DEFAULT_RELAY_GLOBAL_EGRESS_LIMIT_MAX_BYTES} 字节 / ${globalEgressLimit?.windowMs ?? DEFAULT_RATE_LIMIT_WINDOW_MS} ms（超出以 4429 关闭接收连接）`);
  if (channelEgressLimit === false) console.log('中继通道出站限流：已关闭');
  else console.log(`中继通道出站限流：每通道出站 ${channelEgressLimit?.maxMessages ?? DEFAULT_RELAY_CHANNEL_EGRESS_LIMIT_MAX} 帧 / ${channelEgressLimit?.maxBytes ?? DEFAULT_RELAY_CHANNEL_EGRESS_LIMIT_MAX_BYTES} 字节 / ${channelEgressLimit?.windowMs ?? DEFAULT_RATE_LIMIT_WINDOW_MS} ms（hub 与 viewer 合计出站，超出以 4429 关闭接收连接）`);
  if (egressShaping === undefined) {
    console.log(`中继出站整形：${shapingDisabled ? '已关闭' : '未启用（固定窗口出站限额仍生效）'}`);
  } else {
    console.log(`中继出站整形：每接收连接 ${egressShaping.bytesPerSecond ?? DEFAULT_RELAY_SHAPING_BYTES_PER_SECOND} 字节/秒（突发 ${egressShaping.burstBytes ?? DEFAULT_RELAY_SHAPING_BURST_BYTES} 字节、队列上限 ${egressShaping.maxQueueBytes ?? DEFAULT_RELAY_SHAPING_MAX_QUEUE_BYTES} 字节，队列满 4429 关闭接收端并暂停发送端背压）`);
  }
  if (maxFrameBytes === false) console.log('中继单帧上限：已关闭（使用 ws 默认载荷上限）');
  else console.log(`中继单帧上限：${maxFrameBytes ?? DEFAULT_RELAY_MAX_FRAME_BYTES} 字节（超出由 ws 以 1009 关闭）`);
  const stop = async (): Promise<void> => {
    await relay.close();
    process.exit(0);
  };
  process.on('SIGINT', () => {
    void stop();
  });
  process.on('SIGTERM', () => {
    void stop();
  });
};

main().catch((error: unknown) => {
  console.error('中继启动失败：', error);
  process.exit(1);
});
