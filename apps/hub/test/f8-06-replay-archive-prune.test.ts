// F8-06 / NFR-S 回放归档按数量自动清理（WU-136）：保留最新 N 个归档，最旧归档由链式 `prune` 锚点记录后删除；
// 活动帧链种子取最近非 prune 锚点，离线审计/索引忽略已清理归档，畸形或指向未知归档的 prune 声明 fail-closed。
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { appendFileSync, cpSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { REPLAY_CHAIN_GENESIS, createReplay, type ReplayLog } from '../src/replay.ts';
import {
  REPLAY_ANCHORS_FILE, anchorDigest, anchorSignature, parseReplayAnchor, readReplayAnchors,
} from '../src/replayChain.ts';
import { auditReplayDir, compareReplayAudit, parseReplayAuditReceipt } from '../src/replayAudit.ts';
import { writeReplayArchiveIndex } from '../src/replayArchiveIndex.ts';

const ROOT = join(import.meta.dirname, '..', '..', '..');
const NOW = '2026-12-17T00:00:00.000Z';
const ANCHOR_NOW = '2026-12-17T03:00:00.000Z';
const KEY = 'prune-anchor-key-1';
const freshDir = (): string => mkdtempSync(join(tmpdir(), 'hearth-f8-prune-'));
const T = (seconds: number): string => new Date(Date.parse(NOW) + seconds * 1000).toISOString();
const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
const anchorFile = (dir: string): string => join(dir, REPLAY_ANCHORS_FILE);
const recordFrame = (log: ReplayLog, t: number, at: string): void => {
  log.record({
    at, seq: t, t, mode: 'care', drill: { id: 'fall-living-room', seed: 1, elapsedS: t }, doors: [], tracks: [],
  });
};
const runWith = (log: ReplayLog, drillId: string, seed: number, at: string, frames: number): void => {
  log.begin(drillId, seed, at);
  for (let i = 0; i < frames; i += 1) recordFrame(log, i, at);
  log.end();
};
const copyDir = (dir: string): string => {
  const dst = join(freshDir(), 'data');
  cpSync(dir, dst, { recursive: true });
  return dst;
};

test('F8-06 archive retention prunes oldest archives with a signed prune anchor and stays verifiable (WU-136)', () => {
  const dir = freshDir();
  const log = createReplay(dir, { archiveMaxAgeMs: 1000, archiveRetainCount: 2, anchorKey: KEY, now: () => ANCHOR_NOW });
  runWith(log, 'fall-living-room', 1, T(0), 2);
  runWith(log, 'apnea-in-bed', 2, T(1.2), 1);
  runWith(log, 'immobility', 3, T(2.5), 1);
  assert.deepEqual(log.archives().map((entry) => entry.file), ['replay-archive-0001.jsonl', 'replay-archive-0002.jsonl']);
  assert.equal(existsSync(join(dir, 'replay-archive-0001.jsonl')), true, 'within the limit nothing is pruned');

  runWith(log, 'fall-bathroom', 4, T(3.8), 1);
  assert.deepEqual(log.archives().map((entry) => entry.file), ['replay-archive-0002.jsonl', 'replay-archive-0003.jsonl']);
  assert.equal(existsSync(join(dir, 'replay-archive-0001.jsonl')), false, 'the oldest archive is deleted');
  const state = readReplayAnchors(anchorFile(dir), KEY);
  assert.equal(state.valid, true);
  assert.deepEqual(state.anchors.map((anchor) => anchor.reason), ['archive', 'archive', 'archive', 'prune']);
  const [a1, a2, a3, prune] = state.anchors;
  assert.ok(a1 && a2 && a3 && prune);
  assert.deepEqual(prune.pruned, ['replay-archive-0001.jsonl']);
  assert.equal(prune.archive, undefined);
  assert.equal(prune.prev, a3.hash);
  assert.equal(prune.oldHead, a3.hash, 'after rollover the chain seed is the archive anchor and no active frames remain');
  assert.equal(prune.removedFrames, 0);
  assert.equal(prune.keptFrames, 0);
  assert.equal(prune.removedRuns, 0);
  const { hash: pruneHash, signature: pruneSignature, ...pruneBase } = prune;
  assert.equal(anchorDigest(pruneBase), pruneHash);
  assert.equal(pruneSignature, anchorSignature(pruneHash, KEY));
  const verified = log.verify();
  assert.equal(verified.ok, true);
  assert.equal(verified.anchors.count, 4);
  assert.equal(verified.anchors.head, pruneHash);
  assert.equal(verified.anchors.signed, 4);
  assert.equal(verified.anchors.hmac, true);
  assert.deepEqual(verified.runs.map((run) => run.runId), ['run-4']);

  const report = auditReplayDir({ dir, anchorKey: KEY, now: () => ANCHOR_NOW });
  assert.equal(report.ok, true);
  assert.equal(report.anchors.count, 4);
  assert.equal(report.anchors.head, pruneHash);
  assert.deepEqual(report.archives.map((archive) => [archive.file, archive.ok, archive.frames, archive.missing]), [
    ['replay-archive-0002.jsonl', true, 1, undefined],
    ['replay-archive-0003.jsonl', true, 1, undefined],
  ]);
  assert.deepEqual(report.runs.map((run) => [run.runId, run.frames, run.ok]), [
    ['run-2', 1, true], ['run-3', 1, true], ['run-4', 1, true],
  ]);
  const receipt = parseReplayAuditReceipt(JSON.parse(JSON.stringify(report)) as unknown);
  assert.deepEqual(receipt.archives.map((archive) => archive.file), ['replay-archive-0002.jsonl', 'replay-archive-0003.jsonl']);
  assert.equal(compareReplayAudit(report, receipt).ok, true);
  assert.equal(auditReplayDir({ dir }).ok, false, 'signed anchors still need the key offline');

  const index = writeReplayArchiveIndex(dir, { anchorKey: KEY, now: () => ANCHOR_NOW });
  assert.equal(index.anchorsValid, true);
  assert.deepEqual(index.archives.map((archive) => archive.file), ['replay-archive-0002.jsonl', 'replay-archive-0003.jsonl']);
  assert.equal(index.head, a3.hash, 'the archive head remains the latest archive anchor');
  assert.equal(index.runs, 2);
  assert.equal(index.frames, 2);

  const reopened = createReplay(dir, { archiveMaxAgeMs: 1000, archiveRetainCount: 2, anchorKey: KEY, now: () => ANCHOR_NOW });
  assert.equal(reopened.verify().ok, true, 'restart seeds active frames from the last non-prune anchor');
  assert.deepEqual(reopened.archives().map((entry) => entry.file), ['replay-archive-0002.jsonl', 'replay-archive-0003.jsonl']);
  assert.equal(readReplayAnchors(anchorFile(dir), KEY).anchors.length, 4, 'no extra prune anchor while within the limit');
  runWith(reopened, 'fall-living-room', 5, T(4.2), 1);
  assert.equal(reopened.verify().ok, true);
  assert.equal(auditReplayDir({ dir, anchorKey: KEY }).ok, true);
});

test('F8-06 startup retention prunes excess archives, clears leftovers and rejects invalid prune claims (WU-136)', () => {
  const dir = freshDir();
  const built = createReplay(dir, { archiveMaxAgeMs: 1000, now: () => ANCHOR_NOW });
  runWith(built, 'fall-living-room', 1, T(0), 2);
  runWith(built, 'apnea-in-bed', 2, T(1.2), 1);
  runWith(built, 'immobility', 3, T(2.5), 1);
  runWith(built, 'fall-bathroom', 4, T(3.8), 1);
  const run4Head = built.at('run-4', 0)?.hash;
  assert.ok(run4Head);
  const archive1 = join(dir, 'replay-archive-0001.jsonl');
  const archive1Bytes = readFileSync(archive1);

  const retained = createReplay(dir, { archiveMaxAgeMs: 1000, archiveRetainCount: 1, now: () => ANCHOR_NOW });
  assert.equal(existsSync(archive1), false);
  assert.equal(existsSync(join(dir, 'replay-archive-0002.jsonl')), false);
  assert.equal(existsSync(join(dir, 'replay-archive-0003.jsonl')), true);
  assert.deepEqual(retained.archives().map((entry) => entry.file), ['replay-archive-0003.jsonl']);
  const state = readReplayAnchors(anchorFile(dir));
  assert.equal(state.valid, true);
  assert.deepEqual(state.anchors.map((anchor) => anchor.reason), ['archive', 'archive', 'archive', 'prune']);
  const prune = state.anchors[3];
  assert.ok(prune);
  assert.deepEqual(prune.pruned, ['replay-archive-0001.jsonl', 'replay-archive-0002.jsonl']);
  assert.equal(prune.prev, state.anchors[2]?.hash);
  assert.equal(prune.oldHead, run4Head, 'prune records the live active segment head and frame count');
  assert.equal(prune.keptFrames, 1);
  assert.equal(retained.verify().ok, true);
  const report = auditReplayDir({ dir, now: () => ANCHOR_NOW });
  assert.equal(report.ok, true);
  assert.deepEqual(report.archives.map((archive) => archive.file), ['replay-archive-0003.jsonl']);
  const index = writeReplayArchiveIndex(dir, { now: () => ANCHOR_NOW });
  assert.equal(index.anchorsValid, true);
  assert.deepEqual(index.archives.map((archive) => archive.file), ['replay-archive-0003.jsonl']);

  writeFileSync(archive1, archive1Bytes);
  assert.equal(existsSync(archive1), true);
  const cleaned = createReplay(dir, { archiveMaxAgeMs: 1000, archiveRetainCount: 1, now: () => ANCHOR_NOW });
  assert.equal(existsSync(archive1), false, 'a leftover pruned archive is removed on the next startup');
  assert.deepEqual(cleaned.archives().map((entry) => entry.file), ['replay-archive-0003.jsonl']);
  assert.equal(auditReplayDir({ dir }).ok, true);

  const base = {
    at: ANCHOR_NOW, oldHead: REPLAY_CHAIN_GENESIS, removedFrames: 0, keptFrames: 0, removedRuns: 0,
    prev: REPLAY_CHAIN_GENESIS, hash: '1'.repeat(64),
  };
  assert.notEqual(parseReplayAnchor(JSON.stringify({ ...base, reason: 'prune', pruned: ['replay-archive-0001.jsonl'] })), undefined);
  for (const invalid of [
    { ...base, reason: 'prune' },
    { ...base, reason: 'prune', pruned: [] },
    { ...base, reason: 'prune', pruned: ['replay-archive-0001.jsonl', 'replay-archive-0001.jsonl'] },
    { ...base, reason: 'prune', pruned: ['other.jsonl'] },
    { ...base, reason: 'prune', pruned: ['replay-archive-0001.jsonl'], archive: 'replay-archive-0001.jsonl' },
    { ...base, reason: 'archive', archive: 'replay-archive-0001.jsonl', pruned: ['replay-archive-0001.jsonl'] },
  ]) {
    assert.equal(parseReplayAnchor(JSON.stringify(invalid)), undefined, `rejects ${JSON.stringify(invalid)}`);
  }

  const forged = copyDir(dir);
  const last = readReplayAnchors(anchorFile(forged)).anchors.at(-1);
  assert.ok(last);
  const badBase = {
    at: ANCHOR_NOW, reason: 'prune' as const, pruned: ['replay-archive-0099.jsonl'], oldHead: last.hash,
    removedFrames: 0, keptFrames: 0, removedRuns: 0, prev: last.hash,
  };
  appendFileSync(anchorFile(forged), `${JSON.stringify({ ...badBase, hash: anchorDigest(badBase) })}\n`);
  assert.equal(readReplayAnchors(anchorFile(forged)).valid, true, 'the hash chain itself stays valid');
  const forgedReport = auditReplayDir({ dir: forged, now: () => ANCHOR_NOW });
  assert.equal(forgedReport.ok, false);
  assert.equal(forgedReport.anchors.valid, false);
  assert.equal(writeReplayArchiveIndex(forged, { now: () => ANCHOR_NOW }).anchorsValid, false);
});

test('F8-06 gateway CLI and env configure archive retention and print it at startup (WU-136)', async () => {
  const probe = async (args: string[], env: Record<string, string>, expected: string): Promise<void> => {
    const child: ChildProcess = spawn(process.execPath, [
      'apps/hub/src/main.ts', '--port', '0', '--token', 'spawn-token', '--data', freshDir(), '--drill', 'none',
      '--no-data-lock', ...args,
    ], { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, HEARTH_REPLAY_ARCHIVE_RETAIN_COUNT: '', ...env } });
    let out = '';
    let err = '';
    child.stdout?.setEncoding('utf8');
    child.stdout?.on('data', (chunk: string) => { out += chunk; });
    child.stderr?.setEncoding('utf8');
    child.stderr?.on('data', (chunk: string) => { err += chunk; });
    try {
      const deadline = Date.now() + 20_000;
      while (Date.now() < deadline && !(out.includes('Hearth 网关已启动') && out.includes(expected))) await wait(50);
      assert.ok(out.includes('Hearth 网关已启动'), `网关未启动：${err || out}`);
      assert.ok(out.includes(expected), `启动日志缺少归档清理配置：${out}`);
    } finally {
      child.kill('SIGKILL');
      await wait(150);
    }
  };
  await probe([], { HEARTH_REPLAY_ARCHIVE_RETAIN_COUNT: '2' }, '回放归档清理：最多保留 2 个归档（超出删除最旧并写入 prune 锚点）');
  await probe(['--replay-archive-retain-count', '3'], { HEARTH_REPLAY_ARCHIVE_RETAIN_COUNT: '2' }, '回放归档清理：最多保留 3 个归档');
  await probe([], { HEARTH_REPLAY_ARCHIVE_RETAIN_COUNT: '0' }, '回放归档清理：已关闭（保留全部归档）');
});
