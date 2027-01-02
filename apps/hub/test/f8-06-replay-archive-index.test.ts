// F8-06 / NFR-S 回放归档索引（WU-131）：由锚点与明文/压缩归档生成 replay-archive-index.json 目录，
// 网关滚动/启动时 best-effort 维护，离线 CLI 可重建并报告缺失、损坏与签名问题。
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import type { AlertRecord } from '@hearth/protocol';
import { createReplay, type ReplayLog } from '../src/replay.ts';
import { REPLAY_ANCHORS_FILE, readReplayAnchors } from '../src/replayChain.ts';
import {
  REPLAY_ARCHIVE_INDEX_FILE, buildReplayArchiveIndex, writeReplayArchiveIndex, type ReplayArchiveIndex,
} from '../src/replayArchiveIndex.ts';

const ROOT = join(import.meta.dirname, '..', '..', '..');
const CLI = join(ROOT, 'tools', 'replay', 'audit-replay.ts');
const NOW = '2026-12-17T00:00:00.000Z';
const ANCHOR_NOW = '2026-12-17T03:00:00.000Z';
const KEY = 'index-anchor-key-1';
const freshDir = (): string => mkdtempSync(join(tmpdir(), 'hearth-f8-index-'));
const T = (seconds: number): string => new Date(Date.parse(NOW) + seconds * 1000).toISOString();
const alert = (id: string): AlertRecord => ({
  id, type: 'fall', severity: 'severe', status: 'open', recurrences: 0, raisedAt: 1,
  message: '归档索引测试告警', evidence: ['规则'], modalities: ['rf'], suppressed: false,
});
const recordFrame = (log: ReplayLog, t: number, at = NOW): void => {
  log.record({
    at, seq: t, t, mode: 'care', drill: { id: 'fall-living-room', seed: 1, elapsedS: t }, doors: [], tracks: [],
    ...(t % 2 === 0 ? { alerts: [alert(`fall:${t}`)] } : {}),
  });
};
const cli = (args: string[]) => spawnSync(process.execPath, [CLI, ...args], {
  cwd: ROOT, encoding: 'utf8', env: { ...process.env, HEARTH_REPLAY_ANCHOR_KEY: '' },
});
const indexFile = (dir: string): string => join(dir, REPLAY_ARCHIVE_INDEX_FILE);
const readIndex = (dir: string): ReplayArchiveIndex => JSON.parse(readFileSync(indexFile(dir), 'utf8')) as ReplayArchiveIndex;
const copyDir = (dir: string): string => {
  const dst = join(freshDir(), 'data');
  cpSync(dir, dst, { recursive: true });
  return dst;
};
const seedMixed = (): string => {
  const dir = freshDir();
  const plain = createReplay(dir, { archiveMaxAgeMs: 1000, now: () => ANCHOR_NOW });
  plain.begin('fall-living-room', 1, T(0));
  recordFrame(plain, 0, T(0));
  recordFrame(plain, 1, T(0.5));
  plain.end();
  plain.begin('apnea-in-bed', 2, T(2));
  recordFrame(plain, 0, T(2));
  plain.end();
  const zipped = createReplay(dir, { archiveMaxAgeMs: 1000, archiveCompress: true, now: () => ANCHOR_NOW });
  zipped.begin('fall-living-room', 3, T(4));
  recordFrame(zipped, 0, T(4));
  zipped.end();
  return dir;
};
const seedSigned = (): string => {
  const dir = freshDir();
  const writer = createReplay(dir, { archiveMaxAgeMs: 1000, anchorKey: KEY, now: () => ANCHOR_NOW });
  writer.begin('fall-living-room', 1, T(0));
  recordFrame(writer, 0, T(0));
  writer.end();
  writer.begin('apnea-in-bed', 2, T(2));
  writer.end();
  return dir;
};

test('F8-06 archive index catalogues plain and gzip segments and reports missing or damaged archives (WU-131)', () => {
  const dir = seedMixed();
  const anchors = readReplayAnchors(join(dir, REPLAY_ANCHORS_FILE));
  assert.equal(anchors.valid, true);
  assert.equal(anchors.anchors.length, 2);
  const index = buildReplayArchiveIndex(dir, { now: () => ANCHOR_NOW });
  assert.equal(index.format, 1);
  assert.equal(index.generatedAt, ANCHOR_NOW);
  assert.equal(index.anchorsValid, true);
  assert.equal(index.head, anchors.anchors[1]?.hash);
  assert.equal(index.runs, 2);
  assert.equal(index.frames, 3);
  assert.equal(index.archives.length, 2);
  const first = index.archives[0];
  const second = index.archives[1];
  assert.ok(first && second);
  assert.equal(first.file, 'replay-archive-0001.jsonl');
  assert.equal(first.index, 1);
  assert.equal(first.compressed, false);
  assert.equal(first.bytes, statSync(join(dir, first.file)).size);
  assert.equal(first.anchor, anchors.anchors[0]?.hash);
  assert.equal(first.ok, true);
  assert.equal(first.frames, 2);
  assert.equal(first.ignoredLines, 0);
  assert.equal(first.missing, undefined);
  assert.equal(first.startedAt, T(0));
  assert.equal(first.endedAt, T(0.5));
  assert.deepEqual(first.runs, [
    { runId: 'run-1', frames: 2, startedAt: T(0), endedAt: T(0.5), durationS: 1, ok: true },
  ]);
  assert.equal(second.file, 'replay-archive-0002.jsonl.gz');
  assert.equal(second.index, 2);
  assert.equal(second.compressed, true);
  assert.equal(second.bytes, statSync(join(dir, second.file)).size);
  assert.equal(second.anchor, anchors.anchors[1]?.hash);
  assert.equal(second.ok, true);
  assert.equal(second.frames, 1);
  assert.equal(second.startedAt, T(2));
  assert.equal(second.endedAt, T(2));
  assert.deepEqual(second.runs, [
    { runId: 'run-2', frames: 1, startedAt: T(2), endedAt: T(2), durationS: 0, ok: true },
  ]);
  assert.deepEqual(buildReplayArchiveIndex(dir, { now: () => ANCHOR_NOW }), index, 'index build is deterministic');

  assert.equal(existsSync(indexFile(dir)), true, 'the hub keeps the index file after rollover');
  const persisted = readIndex(dir);
  assert.equal(persisted.generatedAt, ANCHOR_NOW);
  assert.deepEqual(persisted.archives, index.archives);
  assert.equal(persisted.frames, 3);
  assert.equal(persisted.runs, 2);
  const custom = join(freshDir(), 'custom-index.json');
  assert.deepEqual(writeReplayArchiveIndex(dir, { now: () => ANCHOR_NOW, file: custom }), index);
  assert.deepEqual(JSON.parse(readFileSync(custom, 'utf8')), JSON.parse(JSON.stringify(index)));
  assert.equal(existsSync(`${custom}.tmp`), false);

  const missing = copyDir(dir);
  rmSync(join(missing, 'replay-archive-0001.jsonl'));
  const missingIndex = buildReplayArchiveIndex(missing);
  assert.equal(missingIndex.anchorsValid, true);
  assert.equal(missingIndex.archives[0]?.missing, true);
  assert.equal(missingIndex.archives[0]?.ok, false);
  assert.equal(missingIndex.archives[0]?.frames, 0);
  assert.equal(missingIndex.archives[0]?.bytes, 0);
  assert.equal(missingIndex.archives[0]?.anchor, anchors.anchors[0]?.hash);
  assert.deepEqual(missingIndex.archives[0]?.runs, []);
  assert.equal(missingIndex.archives[1]?.ok, true);
  assert.equal(missingIndex.frames, 1);
  assert.equal(missingIndex.runs, 1);

  const orphan = copyDir(dir);
  const anchorLines = readFileSync(join(orphan, REPLAY_ANCHORS_FILE), 'utf8').split('\n').filter((line) => line.trim() !== '');
  writeFileSync(join(orphan, REPLAY_ANCHORS_FILE), `${anchorLines[0]}\n`);
  const orphanIndex = buildReplayArchiveIndex(orphan);
  assert.equal(orphanIndex.anchorsValid, true);
  assert.equal(orphanIndex.head, anchors.anchors[0]?.hash);
  assert.equal(orphanIndex.archives[0]?.ok, true);
  assert.equal(orphanIndex.archives[1]?.ok, false);
  assert.equal(orphanIndex.archives[1]?.anchor, undefined);
  assert.equal(orphanIndex.archives[1]?.frames, 0);
  assert.deepEqual(orphanIndex.archives[1]?.runs, []);

  const corrupt = copyDir(dir);
  writeFileSync(join(corrupt, 'replay-archive-0002.jsonl.gz'), 'not gzip');
  const corruptIndex = buildReplayArchiveIndex(corrupt);
  assert.equal(corruptIndex.archives[0]?.ok, true);
  assert.equal(corruptIndex.archives[1]?.ok, false);
  assert.equal(corruptIndex.archives[1]?.anchor, anchors.anchors[1]?.hash);
  assert.equal(corruptIndex.archives[1]?.frames, 0);
  assert.equal(corruptIndex.frames, 2);
  assert.equal(corruptIndex.runs, 1);

  const badLine = copyDir(dir);
  writeFileSync(join(badLine, 'replay-archive-0001.jsonl'), `${readFileSync(join(badLine, 'replay-archive-0001.jsonl'), 'utf8')}{broken\n`);
  const badLineIndex = buildReplayArchiveIndex(badLine);
  assert.equal(badLineIndex.archives[0]?.ok, false);
  assert.equal(badLineIndex.archives[0]?.ignoredLines, 1);
  assert.equal(badLineIndex.archives[0]?.frames, 2);
  assert.equal(badLineIndex.archives[0]?.runs[0]?.ok, true);
  assert.equal(badLineIndex.frames, 3);
  assert.equal(badLineIndex.runs, 2);

  const empty = buildReplayArchiveIndex(freshDir());
  assert.equal(empty.anchorsValid, true);
  assert.deepEqual(empty.archives, []);
  assert.equal(empty.runs, 0);
  assert.equal(empty.frames, 0);
  assert.equal(empty.head, undefined);

  const signedDir = seedSigned();
  const signedAnchors = readReplayAnchors(join(signedDir, REPLAY_ANCHORS_FILE), KEY);
  const unsigned = buildReplayArchiveIndex(signedDir);
  assert.equal(unsigned.anchorsValid, false, 'signed archive anchors fail closed without the key');
  assert.equal(unsigned.archives[0]?.ok, false);
  assert.equal(unsigned.archives[0]?.frames, 1);
  const signed = buildReplayArchiveIndex(signedDir, { anchorKey: KEY, now: () => ANCHOR_NOW });
  assert.equal(signed.anchorsValid, true);
  assert.equal(signed.head, signedAnchors.anchors.at(-1)?.hash);
  assert.equal(signed.archives[0]?.ok, true);
  assert.equal(signed.frames, 1);
});

test('F8-06 archive index CLI rebuilds the index, reports problems and validates arguments (WU-131)', () => {
  const dir = seedMixed();
  rmSync(indexFile(dir));
  const rebuilt = cli(['index', '--dir', dir]);
  assert.equal(rebuilt.status, 0, rebuilt.stderr);
  assert.match(rebuilt.stdout, /回放归档索引已重建：2 个归档 \/ 3 帧 \/ 2 个回放/);
  assert.ok(rebuilt.stdout.includes(indexFile(dir)));
  assert.equal(existsSync(indexFile(dir)), true);
  const fromCli = readIndex(dir);
  assert.equal(fromCli.format, 1);
  assert.equal(fromCli.archives.length, 2);
  assert.equal(fromCli.archives[1]?.file, 'replay-archive-0002.jsonl.gz');
  assert.equal(fromCli.frames, 3);
  assert.equal(fromCli.runs, 2);

  const custom = join(freshDir(), 'cli-index.json');
  const copied = cli(['index', '--dir', dir, '--out', custom]);
  assert.equal(copied.status, 0, copied.stderr);
  assert.ok(copied.stdout.includes(custom));
  assert.equal(existsSync(custom), true);
  assert.equal((JSON.parse(readFileSync(custom, 'utf8')) as ReplayArchiveIndex).archives.length, 2);

  const signedDir = seedSigned();
  const noKey = cli(['index', '--dir', signedDir]);
  assert.equal(noKey.status, 1);
  assert.match(noKey.stderr, /回放归档索引已写入但发现问题/);
  assert.match(noKey.stderr, /签名不匹配（已签名锚点需 --anchor-key）/);
  assert.equal(readIndex(signedDir).anchorsValid, false);
  const withKey = cli(['index', '--dir', signedDir, '--anchor-key', KEY]);
  assert.equal(withKey.status, 0, withKey.stderr);
  assert.match(withKey.stdout, /回放归档索引已重建：1 个归档 \/ 1 帧 \/ 1 个回放/);
  assert.equal(withKey.stdout.includes(KEY) || withKey.stderr.includes(KEY), false);
  assert.equal(readIndex(signedDir).anchorsValid, true);

  const corrupt = copyDir(dir);
  writeFileSync(join(corrupt, 'replay-archive-0002.jsonl.gz'), 'not gzip');
  const corruptCli = cli(['index', '--dir', corrupt]);
  assert.equal(corruptCli.status, 1);
  assert.match(corruptCli.stderr, /归档 replay-archive-0002\.jsonl\.gz 校验失败/);
  assert.equal(readIndex(corrupt).archives[1]?.ok, false);

  const missing = copyDir(dir);
  rmSync(join(missing, 'replay-archive-0001.jsonl'));
  const missingCli = cli(['index', '--dir', missing]);
  assert.equal(missingCli.status, 1);
  assert.match(missingCli.stderr, /归档 replay-archive-0001\.jsonl 文件缺失/);
  assert.equal(readIndex(missing).archives[0]?.missing, true);

  assert.equal(cli(['index']).status, 2);
});
