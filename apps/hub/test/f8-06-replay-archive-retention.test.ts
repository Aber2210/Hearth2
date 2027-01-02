// F8-06 / NFR-S 回放归档按时间与总容量上限清理（WU-137）：合并 WU-136 prune 锚点，按 archive 锚点时间与归档
// 总字节预算从最旧开始清理（始终保留最新 1 个）；回放配置解析/映射与启动日志收敛到 replayConfig.ts。
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createReplay, type ReplayLog } from '../src/replay.ts';
import { REPLAY_ANCHORS_FILE, readReplayAnchors } from '../src/replayChain.ts';
import { auditReplayDir } from '../src/replayAudit.ts';
import { writeReplayArchiveIndex } from '../src/replayArchiveIndex.ts';
import {
  describeReplayCli, readReplayCliOptions, replayHubOptions, replayOptionsFromHub,
} from '../src/replayConfig.ts';

const ROOT = join(import.meta.dirname, '..', '..', '..');
const NOW = '2026-12-17T00:00:00.000Z';
const ANCHOR_NOW = '2026-12-17T03:00:00.000Z';
const freshDir = (): string => mkdtempSync(join(tmpdir(), 'hearth-f8-retention-'));
const T = (seconds: number): string => new Date(Date.parse(NOW) + seconds * 1000).toISOString();
const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
const anchorFile = (dir: string): string => join(dir, REPLAY_ANCHORS_FILE);
const recordFrame = (log: ReplayLog, t: number, at: string): void => {
  log.record({
    at, seq: t, t, mode: 'care', drill: { id: 'fall-living-room', seed: 1, elapsedS: t }, doors: [], tracks: [],
  });
};
const runFixed = (log: ReplayLog, drillId: string, seed: number, at: string, frames: number): void => {
  log.begin(drillId, seed, at);
  for (let i = 0; i < frames; i += 1) recordFrame(log, i, at);
  log.end();
};
const copyDir = (dir: string): string => {
  const dst = join(freshDir(), 'data');
  cpSync(dir, dst, { recursive: true });
  return dst;
};

test('F8-06 archive retention expires archives older than archiveRetainAgeMs and keeps the chain valid (WU-137)', () => {
  const dir = freshDir();
  let clockMs = Date.parse(NOW);
  const now = (): string => new Date(clockMs).toISOString();
  const log = createReplay(dir, { archiveMaxAgeMs: 1000, archiveRetainAgeMs: 3000, now });
  const run = (drillId: string, seed: number, seconds: number, frames: number): void => {
    clockMs = Date.parse(T(seconds));
    runFixed(log, drillId, seed, T(seconds), frames);
  };
  run('fall-living-room', 1, 0, 2);
  run('apnea-in-bed', 2, 1.2, 1);
  assert.deepEqual(log.archives().map((entry) => entry.file), ['replay-archive-0001.jsonl'], 'fresh archive is within the age limit');
  run('immobility', 3, 4.5, 1);
  assert.deepEqual(log.archives().map((entry) => entry.file), ['replay-archive-0002.jsonl']);
  assert.equal(existsSync(join(dir, 'replay-archive-0001.jsonl')), false, 'archive older than 3 s is pruned');
  const state = readReplayAnchors(anchorFile(dir));
  assert.equal(state.valid, true);
  assert.deepEqual(state.anchors.map((anchor) => anchor.reason), ['archive', 'archive', 'prune']);
  const prune1 = state.anchors[2];
  assert.ok(prune1);
  assert.deepEqual(prune1.pruned, ['replay-archive-0001.jsonl']);
  assert.equal(prune1.at, T(4.5), 'the prune anchor is stamped with the cleanup time');
  assert.equal(prune1.prev, state.anchors[1]?.hash);
  const report = auditReplayDir({ dir, now: () => new Date(clockMs).toISOString() });
  assert.equal(report.ok, true);
  assert.deepEqual(report.archives.map((archive) => archive.file), ['replay-archive-0002.jsonl']);
  assert.deepEqual(report.runs.map((run) => run.runId), ['run-2', 'run-3']);
  assert.equal(log.verify().ok, true);

  run('fall-bathroom', 4, 8.0, 1);
  assert.deepEqual(log.archives().map((entry) => entry.file), ['replay-archive-0003.jsonl']);
  const state2 = readReplayAnchors(anchorFile(dir));
  assert.equal(state2.valid, true);
  assert.deepEqual(state2.anchors.map((anchor) => anchor.reason), ['archive', 'archive', 'prune', 'archive', 'prune']);
  assert.deepEqual(state2.anchors[4]?.pruned, ['replay-archive-0002.jsonl']);
  assert.equal(state2.anchors[4]?.prev, state2.anchors[3]?.hash);
  const report2 = auditReplayDir({ dir, now: () => new Date(clockMs).toISOString() });
  assert.equal(report2.ok, true);
  assert.deepEqual(report2.archives.map((archive) => archive.file), ['replay-archive-0003.jsonl']);
  assert.deepEqual(report2.runs.map((run) => [run.runId, run.ok]), [['run-3', true], ['run-4', true]]);
  const index = writeReplayArchiveIndex(dir, { now: () => new Date(clockMs).toISOString() });
  assert.equal(index.anchorsValid, true);
  assert.deepEqual(index.archives.map((archive) => archive.file), ['replay-archive-0003.jsonl']);
  assert.equal(index.head, state2.anchors[3]?.hash);
  assert.equal(log.verify().ok, true);
});

test('F8-06 archive retention caps total archive bytes oldest-first and always keeps the newest archive (WU-137)', () => {
  const dir = freshDir();
  const built = createReplay(dir, { archiveMaxAgeMs: 1000, now: () => ANCHOR_NOW });
  runFixed(built, 'fall-living-room', 1, T(0), 2);
  runFixed(built, 'apnea-in-bed', 2, T(1.2), 1);
  runFixed(built, 'immobility', 3, T(2.5), 1);
  runFixed(built, 'fall-bathroom', 4, T(3.8), 1);
  const a1 = 'replay-archive-0001.jsonl';
  const a2 = 'replay-archive-0002.jsonl';
  const a3 = 'replay-archive-0003.jsonl';
  const sizeOf = (target: string, file: string): number => statSync(join(target, file)).size;
  const s2 = sizeOf(dir, a2);
  const s3 = sizeOf(dir, a3);
  assert.ok(sizeOf(dir, a1) > 0 && s2 > 0 && s3 > 0);

  const dirBudget = copyDir(dir);
  const kept = createReplay(dirBudget, { archiveMaxAgeMs: 1000, archiveRetainMaxBytes: s2 + s3, now: () => ANCHOR_NOW });
  assert.deepEqual(kept.archives().map((entry) => entry.file), [a2, a3]);
  assert.equal(existsSync(join(dirBudget, a1)), false);
  const state = readReplayAnchors(anchorFile(dirBudget));
  assert.equal(state.valid, true);
  assert.deepEqual(state.anchors.at(-1)?.pruned, [a1]);
  assert.equal(kept.verify().ok, true);
  const report = auditReplayDir({ dir: dirBudget, now: () => ANCHOR_NOW });
  assert.equal(report.ok, true);
  assert.deepEqual(report.archives.map((archive) => archive.file), [a2, a3]);
  const index = writeReplayArchiveIndex(dirBudget, { now: () => ANCHOR_NOW });
  assert.equal(index.anchorsValid, true);
  assert.deepEqual(index.archives.map((archive) => archive.file), [a2, a3]);
  assert.equal(index.runs, 2);

  const dirTiny = copyDir(dir);
  const tiny = createReplay(dirTiny, { archiveMaxAgeMs: 1000, archiveRetainMaxBytes: 1, now: () => ANCHOR_NOW });
  assert.deepEqual(tiny.archives().map((entry) => entry.file), [a3], 'the newest archive is kept even when it exceeds the cap');
  assert.equal(existsSync(join(dirTiny, a1)), false);
  assert.equal(existsSync(join(dirTiny, a2)), false);
  const tinyState = readReplayAnchors(anchorFile(dirTiny));
  assert.equal(tinyState.valid, true);
  assert.deepEqual(tinyState.anchors.at(-1)?.pruned, [a1, a2]);
  assert.equal(tiny.verify().ok, true);
  assert.equal(auditReplayDir({ dir: dirTiny, now: () => ANCHOR_NOW }).ok, true);
});

test('F8-06 replay config parses retention CLI/env, maps into hub/replay options and logs it (WU-137)', async () => {
  const parsed = readReplayCliOptions({
    HEARTH_REPLAY_MAX_BYTES: '1000',
    HEARTH_REPLAY_ANCHOR_KEY: 'env-key',
    HEARTH_REPLAY_ARCHIVE_MAX_AGE_MS: '5000',
    HEARTH_REPLAY_ARCHIVE_COMPRESS: '1',
    HEARTH_REPLAY_ARCHIVE_RETAIN_COUNT: '2',
    HEARTH_REPLAY_ARCHIVE_RETAIN_AGE_MS: '60000',
    HEARTH_REPLAY_ARCHIVE_RETAIN_MAX_BYTES: '4096',
  }, [
    '--replay-max-bytes', '2000',
    '--replay-anchor-key', 'cli-key',
    '--replay-archive-retain-count', '3',
    '--replay-archive-retain-age-ms', '70000',
    '--replay-archive-retain-max-bytes', '8192',
  ]);
  assert.deepEqual(parsed, {
    maxBytes: 2000, anchorKey: 'cli-key', archiveMaxAgeMs: 5000, archiveCompress: true,
    archiveRetainCount: 3, archiveRetainAgeMs: 70000, archiveRetainMaxBytes: 8192,
  });
  assert.deepEqual(readReplayCliOptions({}, ['--replay-archive-retain-age-ms', 'abc', '--replay-anchor-key']), {});
  assert.deepEqual(readReplayCliOptions({
    HEARTH_REPLAY_ARCHIVE_RETAIN_AGE_MS: '0', HEARTH_REPLAY_ARCHIVE_RETAIN_MAX_BYTES: '123',
  }, ['--replay-archive-retain-age-ms', 'bad', '--replay-archive-compress']), {
    archiveCompress: true, archiveRetainAgeMs: 0, archiveRetainMaxBytes: 123,
  });
  assert.deepEqual(replayHubOptions(parsed), {
    replayMaxBytes: 2000, replayAnchorKey: 'cli-key', replayArchiveMaxAgeMs: 5000, replayArchiveCompress: true,
    replayArchiveRetainCount: 3, replayArchiveRetainAgeMs: 70000, replayArchiveRetainMaxBytes: 8192,
  });
  assert.deepEqual(replayOptionsFromHub(replayHubOptions(parsed)), {
    maxBytes: 2000, anchorKey: 'cli-key', archiveMaxAgeMs: 5000, archiveCompress: true,
    archiveRetainCount: 3, archiveRetainAgeMs: 70000, archiveRetainMaxBytes: 8192,
  });
  assert.deepEqual(describeReplayCli({ archiveRetainAgeMs: 70000, archiveRetainMaxBytes: 8192 }), [
    '回放归档清理：归档时间超过 70000 ms 的归档将被清理',
    '回放归档清理：归档总大小超过 8192 字节时从最旧归档开始清理（至少保留最新 1 个）',
  ]);
  assert.deepEqual(describeReplayCli({ archiveRetainAgeMs: 0, archiveRetainMaxBytes: 0, archiveRetainCount: 0 }), [
    '回放归档清理：已关闭（保留全部归档）',
    '回放归档清理：按时间保留已关闭（不按归档时间清理）',
    '回放归档清理：总容量上限已关闭（不按总字节清理）',
  ]);

  const expected = [
    '回放归档清理：归档时间超过 120000 ms 的归档将被清理',
    '回放归档清理：归档总大小超过 2048 字节时从最旧归档开始清理（至少保留最新 1 个）',
  ];
  const child: ChildProcess = spawn(process.execPath, [
    'apps/hub/src/main.ts', '--port', '0', '--token', 'spawn-token', '--data', freshDir(), '--drill', 'none',
    '--no-data-lock', '--replay-archive-retain-age-ms', '120000',
  ], {
    cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      ...process.env, HEARTH_REPLAY_ANCHOR_KEY: '', HEARTH_REPLAY_ARCHIVE_COMPRESS: '',
      HEARTH_REPLAY_ARCHIVE_RETAIN_AGE_MS: '60000', HEARTH_REPLAY_ARCHIVE_RETAIN_MAX_BYTES: '2048',
    },
  });
  let out = '';
  let err = '';
  child.stdout?.setEncoding('utf8');
  child.stdout?.on('data', (chunk: string) => { out += chunk; });
  child.stderr?.setEncoding('utf8');
  child.stderr?.on('data', (chunk: string) => { err += chunk; });
  try {
    const deadline = Date.now() + 20_000;
    while (Date.now() < deadline && !(out.includes('Hearth 网关已启动') && expected.every((line) => out.includes(line)))) {
      await wait(50);
    }
    assert.ok(out.includes('Hearth 网关已启动'), `网关未启动：${err || out}`);
    for (const line of expected) assert.ok(out.includes(line), `启动日志缺少「${line}」：${out}`);
    assert.equal(out.includes('超过 60000 ms'), false, 'CLI age overrides env');
  } finally {
    child.kill('SIGKILL');
    await wait(150);
  }
});
