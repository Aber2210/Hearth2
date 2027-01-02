// Replay log configuration (WU-137): parses gateway CLI/env replay options, maps them into HubOptions and
// ReplayOptions, and renders startup summary lines. Kept out of main.ts/server.ts to stay within line budgets.

import { readFileSync } from 'node:fs';
import type { ReplayOptions } from './replay.ts';

export interface ReplayCliOptions {
  maxBytes?: number;
  anchorKey?: string;
  /** PKCS8 PEM Ed25519 private key read from --replay-anchor-private-key-file (WU-140). */
  anchorPrivateKey?: string;
  /** HMAC key used before a rotation; anchors it signed stay verifiable (WU-278). */
  previousAnchorKey?: string;
  /** PKCS8 PEM Ed25519 private key used before a rotation, read from --replay-anchor-previous-private-key-file (WU-278). */
  previousAnchorPrivateKey?: string;
  /** Non-sliding TTL in ms for accepting previous-key signatures before any cutover anchor exists (WU-285). */
  previousAnchorKeyTtlMs?: number;
  archiveMaxAgeMs?: number;
  archiveCompress?: boolean;
  archiveRetainCount?: number;
  archiveRetainAgeMs?: number;
  archiveRetainMaxBytes?: number;
}

/** Replay fields as they appear on HubOptions. */
export interface ReplayHubSettings {
  replayMaxBytes?: number;
  replayAnchorKey?: string;
  replayAnchorPrivateKey?: string;
  replayPreviousAnchorKey?: string;
  replayPreviousAnchorPrivateKey?: string;
  replayPreviousAnchorKeyTtlMs?: number;
  replayArchiveMaxAgeMs?: number;
  replayArchiveCompress?: boolean;
  replayArchiveRetainCount?: number;
  replayArchiveRetainAgeMs?: number;
  replayArchiveRetainMaxBytes?: number;
}

const parseCount = (value: string | undefined): number | undefined => {
  const text = value?.trim() ?? '';
  return /^\d+$/.test(text) ? Number(text) : undefined;
};

const flagValue = (args: readonly string[], flag: string): string | undefined => {
  const at = args.indexOf(flag);
  return at >= 0 ? args[at + 1] : undefined;
};

/** Replay options from the environment, with explicit (non-empty) CLI flags overriding env values. */
export const readReplayCliOptions = (env: NodeJS.ProcessEnv, args: readonly string[]): ReplayCliOptions => {
  const pick = (flag: string, envName: string): string | undefined => {
    const raw = flagValue(args, flag);
    return raw !== undefined && raw !== '' ? raw : env[envName];
  };
  /** Read a PKCS8 PEM file, or fail loudly naming the option that pointed at it. */
  const readKeyFile = (file: string | undefined, what: string): string | undefined => {
    if (file === undefined || file === '') return undefined;
    try {
      return readFileSync(file, 'utf8');
    } catch (error) {
      throw new Error(`无法读取${what}：${error instanceof Error ? error.message : String(error)}`);
    }
  };
  const anchorKey = pick('--replay-anchor-key', 'HEARTH_REPLAY_ANCHOR_KEY');
  const anchorPrivateKey = readKeyFile(
    pick('--replay-anchor-private-key-file', 'HEARTH_REPLAY_ANCHOR_PRIVATE_KEY_FILE'), '回放锚点 Ed25519 私钥文件',
  );
  // The previous keys only vouch for anchors signed before a rotation (WU-278); new anchors use the current key.
  const previousAnchorKey = pick('--replay-anchor-previous-key', 'HEARTH_REPLAY_ANCHOR_PREVIOUS_KEY');
  const previousAnchorPrivateKey = readKeyFile(
    pick('--replay-anchor-previous-private-key-file', 'HEARTH_REPLAY_ANCHOR_PREVIOUS_PRIVATE_KEY_FILE'), '上一把回放锚点 Ed25519 私钥文件',
  );
  const previousTtlS = parseCount(pick('--replay-anchor-previous-key-ttl-s', 'HEARTH_REPLAY_ANCHOR_PREVIOUS_TTL_S'));
  const archiveCompress = ['1', 'true'].includes((env.HEARTH_REPLAY_ARCHIVE_COMPRESS ?? '').toLowerCase())
    ? true
    : (args.includes('--replay-archive-compress') ? true : undefined);
  const maxBytes = parseCount(flagValue(args, '--replay-max-bytes')) ?? parseCount(env.HEARTH_REPLAY_MAX_BYTES);
  const archiveMaxAgeMs = parseCount(flagValue(args, '--replay-archive-max-age-ms')) ?? parseCount(env.HEARTH_REPLAY_ARCHIVE_MAX_AGE_MS);
  const archiveRetainCount = parseCount(flagValue(args, '--replay-archive-retain-count')) ?? parseCount(env.HEARTH_REPLAY_ARCHIVE_RETAIN_COUNT);
  const archiveRetainAgeMs = parseCount(flagValue(args, '--replay-archive-retain-age-ms')) ?? parseCount(env.HEARTH_REPLAY_ARCHIVE_RETAIN_AGE_MS);
  const archiveRetainMaxBytes = parseCount(flagValue(args, '--replay-archive-retain-max-bytes')) ?? parseCount(env.HEARTH_REPLAY_ARCHIVE_RETAIN_MAX_BYTES);
  return {
    ...(maxBytes === undefined ? {} : { maxBytes }),
    ...(anchorKey === undefined ? {} : { anchorKey }),
    ...(anchorPrivateKey === undefined ? {} : { anchorPrivateKey }),
    ...(previousAnchorKey === undefined ? {} : { previousAnchorKey }),
    ...(previousAnchorPrivateKey === undefined ? {} : { previousAnchorPrivateKey }),
    ...(previousTtlS === undefined ? {} : { previousAnchorKeyTtlMs: previousTtlS * 1000 }),
    ...(archiveMaxAgeMs === undefined ? {} : { archiveMaxAgeMs }),
    ...(archiveCompress === undefined ? {} : { archiveCompress }),
    ...(archiveRetainCount === undefined ? {} : { archiveRetainCount }),
    ...(archiveRetainAgeMs === undefined ? {} : { archiveRetainAgeMs }),
    ...(archiveRetainMaxBytes === undefined ? {} : { archiveRetainMaxBytes }),
  };
};

/** Map parsed CLI/env options to the subset of HubOptions createHub accepts. */
export const replayHubOptions = (options: ReplayCliOptions): ReplayHubSettings => ({
  ...(options.maxBytes === undefined ? {} : { replayMaxBytes: options.maxBytes }),
  ...(options.anchorKey === undefined ? {} : { replayAnchorKey: options.anchorKey }),
  ...(options.anchorPrivateKey === undefined ? {} : { replayAnchorPrivateKey: options.anchorPrivateKey }),
  ...(options.previousAnchorKey === undefined ? {} : { replayPreviousAnchorKey: options.previousAnchorKey }),
  ...(options.previousAnchorPrivateKey === undefined ? {} : { replayPreviousAnchorPrivateKey: options.previousAnchorPrivateKey }),
  ...(options.previousAnchorKeyTtlMs === undefined ? {} : { replayPreviousAnchorKeyTtlMs: options.previousAnchorKeyTtlMs }),
  ...(options.archiveMaxAgeMs === undefined ? {} : { replayArchiveMaxAgeMs: options.archiveMaxAgeMs }),
  ...(options.archiveCompress === true ? { replayArchiveCompress: true } : {}),
  ...(options.archiveRetainCount === undefined ? {} : { replayArchiveRetainCount: options.archiveRetainCount }),
  ...(options.archiveRetainAgeMs === undefined ? {} : { replayArchiveRetainAgeMs: options.archiveRetainAgeMs }),
  ...(options.archiveRetainMaxBytes === undefined ? {} : { replayArchiveRetainMaxBytes: options.archiveRetainMaxBytes }),
});

/** Map HubOptions' replay fields to ReplayOptions for createReplay. */
export const replayOptionsFromHub = (settings: ReplayHubSettings): ReplayOptions => ({
  ...(settings.replayMaxBytes === undefined ? {} : { maxBytes: settings.replayMaxBytes }),
  ...(settings.replayAnchorKey === undefined ? {} : { anchorKey: settings.replayAnchorKey }),
  ...(settings.replayAnchorPrivateKey === undefined ? {} : { anchorPrivateKey: settings.replayAnchorPrivateKey }),
  ...(settings.replayPreviousAnchorKey === undefined ? {} : { previousAnchorKey: settings.replayPreviousAnchorKey }),
  ...(settings.replayPreviousAnchorPrivateKey === undefined ? {} : { previousAnchorPrivateKey: settings.replayPreviousAnchorPrivateKey }),
  ...(settings.replayPreviousAnchorKeyTtlMs === undefined ? {} : { previousAnchorKeyTtlMs: settings.replayPreviousAnchorKeyTtlMs }),
  ...(settings.replayArchiveMaxAgeMs === undefined ? {} : { archiveMaxAgeMs: settings.replayArchiveMaxAgeMs }),
  ...(settings.replayArchiveCompress === true ? { archiveCompress: true } : {}),
  ...(settings.replayArchiveRetainCount === undefined ? {} : { archiveRetainCount: settings.replayArchiveRetainCount }),
  ...(settings.replayArchiveRetainAgeMs === undefined ? {} : { archiveRetainAgeMs: settings.replayArchiveRetainAgeMs }),
  ...(settings.replayArchiveRetainMaxBytes === undefined ? {} : { archiveRetainMaxBytes: settings.replayArchiveRetainMaxBytes }),
});

/** Startup summary lines for the configured replay options, in logging order. */
export const describeReplayCli = (options: ReplayCliOptions): string[] => {
  const lines: string[] = [];
  if (options.maxBytes !== undefined) lines.push(`回放日志上限：${options.maxBytes === 0 ? '不限制' : `${options.maxBytes} 字节`}`);
  if (options.anchorKey !== undefined) lines.push('回放锚点签名：已启用 HMAC-SHA256 校验（不打印密钥）');
  if (options.anchorPrivateKey !== undefined) lines.push('回放锚点签名：已启用 Ed25519 非对称签名（不打印私钥）');
  if (options.previousAnchorKey !== undefined || options.previousAnchorPrivateKey !== undefined) {
    lines.push('回放锚点签名：上一把密钥只验轮换切点前的历史锚点（未落切点前受 TTL 限，落切点后自动锁死尾部签名，不打印密钥）');
  }
  if (options.archiveMaxAgeMs !== undefined) {
    lines.push(`回放归档：活动日志超过 ${options.archiveMaxAgeMs} ms 后在新回放开始时滚动归档`);
  }
  if (options.archiveCompress === true) lines.push('回放归档压缩：已启用 gzip（replay-archive-*.jsonl.gz）');
  if (options.archiveRetainCount !== undefined) {
    lines.push(options.archiveRetainCount === 0
      ? '回放归档清理：已关闭（保留全部归档）'
      : `回放归档清理：最多保留 ${options.archiveRetainCount} 个归档（超出删除最旧并写入 prune 锚点）`);
  }
  if (options.archiveRetainAgeMs !== undefined) {
    lines.push(options.archiveRetainAgeMs === 0
      ? '回放归档清理：按时间保留已关闭（不按归档时间清理）'
      : `回放归档清理：归档时间超过 ${options.archiveRetainAgeMs} ms 的归档将被清理`);
  }
  if (options.archiveRetainMaxBytes !== undefined) {
    lines.push(options.archiveRetainMaxBytes === 0
      ? '回放归档清理：总容量上限已关闭（不按总字节清理）'
      : `回放归档清理：归档总大小超过 ${options.archiveRetainMaxBytes} 字节时从最旧归档开始清理（至少保留最新 1 个）`);
  }
  return lines;
};
