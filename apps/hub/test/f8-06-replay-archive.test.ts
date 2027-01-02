// F8-06 / NFR-S 回放按时间滚动归档（WU-127）：新 run 开始时若活动分段已超过时限，旧帧按
// replay-anchors.jsonl 的 archive 锚点重链写入 replay-archive-NNNN.jsonl；离线审计与 CLI 覆盖归档段。
import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  ReplayFrameSchema, ReplayRunsResponseSchema, ReplayVerifyResponseSchema, type AlertRecord, type ReplayFrame,
} from '@hearth/protocol';
import { REPLAY_CHAIN_GENESIS, createReplay, type ReplayLog } from '../src/replay.ts';
import {
  REPLAY_ANCHORS_FILE, anchorDigest, anchorSignature, readReplayAnchors, verifyRun,
} from '../src/replayChain.ts';
import {
  auditReplayDir, compareReplayAudit, parseReplayAuditReceipt,
} from '../src/replayAudit.ts';
import type { AccountConfig } from '../src/auth.ts';
import { demoPlan, demoScene } from '../src/demo.ts';
import { createHubWithFixtureConsent as createHub } from './hubConsentFixture.ts';

const scene = demoScene();
const plan = demoPlan(scene);
const ROOT = join(import.meta.dirname, '..', '..', '..');
const CLI = join(ROOT, 'tools', 'replay', 'audit-replay.ts');
const NOW = '2026-12-17T00:00:00.000Z';
const ANCHOR_NOW = '2026-12-17T03:00:00.000Z';
const ARCHIVE_KEY = 'archive-anchor-key-1';
const ACCOUNTS: AccountConfig[] = [
  { id: 'owner', role: 'owner', token: 'owner-token' },
  { id: 'caregiver', role: 'caregiver', token: 'care-token' },
];
const freshDir = (): string => mkdtempSync(join(tmpdir(), 'hearth-f8-archive-'));
const T = (seconds: number): string => new Date(Date.parse(NOW) + seconds * 1000).toISOString();
const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
const alert = (id: string): AlertRecord => ({
  id, type: 'fall', severity: 'severe', status: 'open', recurrences: 0, raisedAt: 1,
  message: '归档测试告警', evidence: ['规则'], modalities: ['rf'], suppressed: false,
});
const recordFrame = (log: ReplayLog, t: number, at = NOW): void => {
  log.record({
    at, seq: t, t, mode: 'care', drill: { id: 'fall-living-room', seed: 1, elapsedS: t }, doors: [], tracks: [],
    ...(t % 2 === 0 ? { alerts: [alert(`fall:${t}`)] } : {}),
  });
};
const parseLines = (path: string): ReplayFrame[] => readFileSync(path, 'utf8')
  .split('\n').filter((line) => line.trim() !== '').map((line) => JSON.parse(line) as ReplayFrame);
const anchorFile = (dir: string): string => join(dir, REPLAY_ANCHORS_FILE);
const cli = (args: string[]) => spawnSync(process.execPath, [CLI, ...args], {
  cwd: ROOT, encoding: 'utf8', env: { ...process.env, HEARTH_REPLAY_ANCHOR_KEY: '' },
});
const copyDir = (dir: string): string => {
  const dst = join(freshDir(), 'data');
  cpSync(dir, dst, { recursive: true });
  return dst;
};

test('F8-06 time-based rollover archives older runs with chained archive anchors and keeps run ids', () => {
  const dir = freshDir();
  const log = createReplay(dir, { archiveMaxAgeMs: 1000, now: () => ANCHOR_NOW });
  log.begin('fall-living-room', 1, T(0));
  recordFrame(log, 0, T(0));
  recordFrame(log, 1, T(0.5));
  const run1Head = log.at('run-1', 1)?.hash;
  assert.ok(run1Head);
  log.end();
  assert.deepEqual(log.archives(), [], 'no rollover before the age threshold');

  assert.equal(log.begin('apnea-in-bed', 2, T(1)), 'run-2');
  recordFrame(log, 0, T(1));
  log.end();
  const archiveName = 'replay-archive-0001.jsonl';
  assert.equal(existsSync(join(dir, archiveName)), true);
  const anchors = readReplayAnchors(anchorFile(dir));
  assert.equal(anchors.valid, true);
  assert.equal(anchors.anchors.length, 1);
  const anchor1 = anchors.anchors[0];
  assert.ok(anchor1);
  assert.equal(anchor1.reason, 'archive');
  assert.equal(anchor1.archive, archiveName);
  assert.equal(anchor1.prev, REPLAY_CHAIN_GENESIS);
  assert.equal(anchor1.at, ANCHOR_NOW);
  assert.equal(anchor1.oldHead, run1Head);
  assert.equal(anchor1.removedFrames, 0);
  assert.equal(anchor1.keptFrames, 2);
  assert.equal(anchor1.removedRuns, 0);
  const { hash: anchor1Hash, ...anchor1Base } = anchor1;
  assert.equal(anchorDigest(anchor1Base), anchor1Hash);
  const archived = parseLines(join(dir, archiveName));
  assert.deepEqual(archived.map((frame) => frame.runId), ['run-1', 'run-1']);
  assert.equal(archived[0]?.prev, anchor1.hash);
  assert.equal(archived[1]?.prev, archived[0]?.hash);
  assert.equal(verifyRun('run-1', archived, anchor1.hash).ok, true);
  const active = parseLines(join(dir, 'replay.jsonl'));
  assert.deepEqual(active.map((frame) => frame.runId), ['run-2']);
  assert.equal(active[0]?.prev, anchor1.hash);
  assert.deepEqual(log.archives(), [{ file: archiveName, bytes: statSync(join(dir, archiveName)).size }]);
  assert.deepEqual(log.runs().map((run) => run.runId), ['run-2'], 'archived runs leave the live segment');
  assert.equal(log.verify().ok, true);
  assert.deepEqual(log.verify().anchors, { count: 1, valid: true, head: anchor1.hash });
  assert.deepEqual(log.verify().runs.map((run) => run.runId), ['run-2']);

  log.begin('apnea-in-bed', 3, T(1.5));
  recordFrame(log, 0, T(1.5));
  const run3Head = log.at('run-3', 0)?.hash;
  log.end();
  assert.equal(log.archives().length, 1, 'a new run inside the window stays in the active segment');
  assert.equal(log.begin('immobility', 4, T(2.7)), 'run-4');
  recordFrame(log, 0, T(2.7));
  log.end();
  const archive2Name = 'replay-archive-0002.jsonl';
  assert.equal(existsSync(join(dir, archive2Name)), true);
  const anchors2 = readReplayAnchors(anchorFile(dir));
  assert.equal(anchors2.valid, true);
  assert.equal(anchors2.anchors.length, 2);
  const anchor2 = anchors2.anchors[1];
  assert.ok(anchor2);
  assert.equal(anchor2.reason, 'archive');
  assert.equal(anchor2.archive, archive2Name);
  assert.equal(anchor2.prev, anchor1.hash);
  assert.equal(anchor2.oldHead, run3Head);
  assert.equal(anchor2.keptFrames, 2);
  const archived2 = parseLines(join(dir, archive2Name));
  assert.deepEqual(archived2.map((frame) => frame.runId), ['run-2', 'run-3']);
  assert.equal(archived2[0]?.prev, anchor2.hash);
  assert.equal(verifyRun('run-2', archived2.slice(0, 1), anchor2.hash).ok, true);
  assert.equal(verifyRun('run-3', archived2.slice(1), anchor2.hash).ok, true);
  assert.equal(log.verify().anchors.count, 2);
  assert.equal(log.verify().anchors.head, anchor2.hash);

  const reloaded = createReplay(dir, { archiveMaxAgeMs: 1000, now: () => ANCHOR_NOW });
  assert.deepEqual(reloaded.archives(), log.archives());
  assert.deepEqual(reloaded.runs().map((run) => run.runId), ['run-4']);
  assert.equal(reloaded.verify().ok, true);
  assert.equal(reloaded.verify().anchors.head, anchor2.hash);
  assert.equal(reloaded.begin('fall-living-room', 5, T(3)), 'run-5', 'run ids continue past archived runs');
  recordFrame(reloaded, 0, T(3));
  reloaded.end();
  assert.equal(reloaded.at('run-5', 0)?.prev, anchor2.hash);
  assert.equal(reloaded.verify().ok, true);

  // A reopened directory whose active file is empty still reserves run ids and archive names already used.
  const dir2 = freshDir();
  const writer = createReplay(dir2, { archiveMaxAgeMs: 1000, now: () => ANCHOR_NOW });
  writer.begin('fall-living-room', 1, T(0));
  recordFrame(writer, 0, T(0));
  writer.end();
  assert.equal(writer.begin('apnea-in-bed', 2, T(2)), 'run-2');
  writer.end();
  assert.equal(statSync(join(dir2, 'replay.jsonl')).size, 0);
  const reopened = createReplay(dir2, { archiveMaxAgeMs: 1000, now: () => ANCHOR_NOW });
  assert.deepEqual(reopened.runs(), []);
  assert.equal(reopened.begin('apnea-in-bed', 3, T(4)), 'run-2', 'archived run ids are not reused after reload');
  recordFrame(reopened, 0, T(4));
  reopened.end();
  assert.equal(reopened.begin('immobility', 4, T(6)), 'run-3');
  reopened.end();
  assert.equal(existsSync(join(dir2, 'replay-archive-0002.jsonl')), true, 'archive numbering continues after reload');
});

test('F8-06 replay rollover waits for a new run, skips corrupt anchors and signs archive anchors', () => {
  const dir = freshDir();
  const longLog = createReplay(dir, { archiveMaxAgeMs: 1000, now: () => ANCHOR_NOW });
  longLog.begin('fall-living-room', 1, T(0));
  recordFrame(longLog, 0, T(0));
  recordFrame(longLog, 1, T(2));
  recordFrame(longLog, 2, T(9));
  longLog.end();
  assert.deepEqual(longLog.archives(), []);
  assert.equal(parseLines(join(dir, 'replay.jsonl')).length, 3, 'a single long run is never split across files');
  longLog.begin('apnea-in-bed', 2, T(10));
  longLog.end();
  assert.equal(existsSync(join(dir, 'replay-archive-0001.jsonl')), true);
  assert.equal(parseLines(join(dir, 'replay-archive-0001.jsonl')).length, 3);

  const corruptDir = freshDir();
  writeFileSync(join(corruptDir, REPLAY_ANCHORS_FILE), 'not json\n');
  const corrupt = createReplay(corruptDir, { archiveMaxAgeMs: 1000, now: () => ANCHOR_NOW });
  corrupt.begin('fall-living-room', 1, T(0));
  recordFrame(corrupt, 0, T(0));
  corrupt.end();
  assert.equal(corrupt.begin('apnea-in-bed', 2, T(5)), 'run-2');
  recordFrame(corrupt, 0, T(5));
  corrupt.end();
  assert.deepEqual(corrupt.archives(), []);
  assert.equal(existsSync(join(corruptDir, 'replay-archive-0001.jsonl')), false);
  assert.deepEqual(parseLines(join(corruptDir, 'replay.jsonl')).map((frame) => frame.runId), ['run-1', 'run-2']);
  assert.equal(readFileSync(join(corruptDir, REPLAY_ANCHORS_FILE), 'utf8'), 'not json\n', 'corrupt anchors are left untouched');
  const corruptVerify = corrupt.verify();
  assert.equal(corruptVerify.ok, false);
  assert.equal(corruptVerify.anchors.valid, false);

  const signedDir = freshDir();
  const signed = createReplay(signedDir, { archiveMaxAgeMs: 1000, anchorKey: ARCHIVE_KEY, now: () => ANCHOR_NOW });
  signed.begin('fall-living-room', 1, T(0));
  recordFrame(signed, 0, T(0));
  signed.end();
  signed.begin('apnea-in-bed', 2, T(2));
  signed.end();
  const anchors = readReplayAnchors(anchorFile(signedDir), ARCHIVE_KEY);
  assert.equal(anchors.valid, true);
  assert.equal(anchors.signed, 1);
  const anchor = anchors.anchors[0];
  assert.ok(anchor);
  assert.equal(anchor.reason, 'archive');
  assert.equal(anchor.signature, anchorSignature(anchor.hash, ARCHIVE_KEY));
  const { hash, signature, ...base } = anchor;
  assert.equal(anchorDigest(base), hash);
  assert.equal(signature.length, 64);
  assert.deepEqual(signed.verify().anchors, { count: 1, valid: true, head: anchor.hash, signed: 1, hmac: true });
  assert.equal(signed.verify().ok, true);
  const wrongKey = createReplay(signedDir, { archiveMaxAgeMs: 1000, anchorKey: 'wrong-key', now: () => ANCHOR_NOW });
  assert.equal(wrongKey.verify().ok, false);
  assert.equal(wrongKey.verify().anchors.valid, false);
  const noKey = createReplay(signedDir, { archiveMaxAgeMs: 1000, now: () => ANCHOR_NOW });
  assert.equal(noKey.verify().ok, true);
  assert.equal(noKey.verify().anchors.signed, 1);
});

test('F8-06 offline audit and CLI verify archived segments, receipts and tamper detection', () => {
  const dir = freshDir();
  const writer = createReplay(dir, { archiveMaxAgeMs: 1000, maxBytes: 0, now: () => ANCHOR_NOW });
  writer.begin('fall-living-room', 1, T(0));
  recordFrame(writer, 0, T(0));
  recordFrame(writer, 1, T(0.1));
  recordFrame(writer, 2, T(0.2));
  writer.end();
  writer.begin('apnea-in-bed', 2, T(5));
  recordFrame(writer, 0, T(5));
  recordFrame(writer, 1, T(5.1));
  writer.end();
  writer.begin('immobility', 3, T(7));
  recordFrame(writer, 0, T(7));
  writer.end();

  const report = auditReplayDir({ dir, now: () => ANCHOR_NOW });
  assert.equal(report.ok, true);
  assert.equal(report.frames, 6);
  assert.equal(report.ignoredLines, 0);
  assert.equal(report.anchors.count, 2);
  assert.deepEqual(report.archives.map((item) => [item.file, item.ok, item.frames, item.missing]), [
    ['replay-archive-0001.jsonl', true, 3, undefined],
    ['replay-archive-0002.jsonl', true, 2, undefined],
  ]);
  assert.deepEqual(report.runs.map((run) => [run.runId, run.frames, run.ok]), [
    ['run-1', 3, true], ['run-2', 2, true], ['run-3', 1, true],
  ]);
  assert.equal(report.archives[0]?.anchor, readReplayAnchors(anchorFile(dir)).anchors[0]?.hash);

  const inspected = cli(['inspect', '--dir', dir]);
  assert.equal(inspected.status, 0, inspected.stderr);
  assert.match(inspected.stdout, /回放离线审计通过：3 个回放 \/ 6 帧，归档 2 个文件，重写锚点 2 条（链有效）/);
  const receiptPath = join(freshDir(), 'receipt.json');
  const exported = cli(['inspect', '--dir', dir, '--out', receiptPath]);
  assert.equal(exported.status, 0, exported.stderr);
  const receiptText = readFileSync(receiptPath, 'utf8');
  assert.equal(receiptText.includes('"tracks"'), false);
  const receipt = parseReplayAuditReceipt(JSON.parse(receiptText) as unknown);
  assert.equal(receipt.archives.length, 2);
  assert.equal(receipt.frames, 6);
  const checked = cli(['check', '--dir', dir, '--receipt', receiptPath]);
  assert.equal(checked.status, 0, checked.stderr);
  assert.match(checked.stdout, /回放数据与离机凭证一致：3 个回放 \/ 6 帧，归档 2 个文件/);

  // A rewritten archive frame breaks its archive chain.
  const tampered = copyDir(dir);
  const archive1Path = join(tampered, 'replay-archive-0001.jsonl');
  const tamperedLines = readFileSync(archive1Path, 'utf8').split('\n').filter((line) => line.trim() !== '');
  const firstFrame = JSON.parse(tamperedLines[0] ?? '{}') as { seq: number };
  firstFrame.seq += 1;
  tamperedLines[0] = JSON.stringify(firstFrame);
  writeFileSync(archive1Path, `${tamperedLines.join('\n')}\n`);
  const tamperedInspect = cli(['inspect', '--dir', tampered]);
  assert.equal(tamperedInspect.status, 1);
  assert.match(tamperedInspect.stderr, /run-1:bad_hash/);
  const tamperedCheck = cli(['check', '--dir', tampered, '--receipt', receiptPath]);
  assert.equal(tamperedCheck.status, 1);
  assert.match(tamperedCheck.stderr, /run-1 回放链校验失败/);

  // Tail truncation inside an archive stays a valid shorter chain but differs from the receipt.
  const truncated = copyDir(dir);
  const archive2Path = join(truncated, 'replay-archive-0002.jsonl');
  writeFileSync(archive2Path, `${readFileSync(archive2Path, 'utf8').split('\n').filter((line) => line.trim() !== '').slice(0, -1).join('\n')}\n`);
  const truncatedCheck = cli(['check', '--dir', truncated, '--receipt', receiptPath]);
  assert.equal(truncatedCheck.status, 1);
  assert.match(truncatedCheck.stderr, /run-2 帧数 1 ≠ 凭证 2/);
  assert.match(truncatedCheck.stderr, /归档 replay-archive-0002\.jsonl 帧数 1 ≠ 凭证 2/);

  // Deleting an archive named by an anchor fails closed.
  const removed = copyDir(dir);
  const removedAnchor = readReplayAnchors(anchorFile(removed)).anchors[0]?.hash;
  rmSync(join(removed, 'replay-archive-0001.jsonl'));
  const removedReport = auditReplayDir({ dir: removed });
  assert.equal(removedReport.ok, false);
  assert.deepEqual(removedReport.archives[0], {
    file: 'replay-archive-0001.jsonl', anchor: removedAnchor, ok: false, frames: 0, missing: true,
  });
  const removedInspect = cli(['inspect', '--dir', removed]);
  assert.equal(removedInspect.status, 1);
  assert.match(removedInspect.stderr, /归档 replay-archive-0001\.jsonl 文件缺失/);
  const removedCheck = cli(['check', '--dir', removed, '--receipt', receiptPath]);
  assert.equal(removedCheck.status, 1);
  assert.match(removedCheck.stderr, /缺少归档 replay-archive-0001\.jsonl/);
  assert.match(removedCheck.stderr, /缺少回放 run-1/);

  // An archive file without its archive anchor is not trusted.
  const orphan = copyDir(dir);
  const orphanAnchorLines = readFileSync(anchorFile(orphan), 'utf8').split('\n').filter((line) => line.trim() !== '');
  writeFileSync(anchorFile(orphan), `${orphanAnchorLines[0]}\n`);
  const orphanReport = auditReplayDir({ dir: orphan });
  assert.equal(orphanReport.ok, false);
  assert.equal(orphanReport.anchors.valid, true);
  assert.deepEqual(orphanReport.archives[1], { file: 'replay-archive-0002.jsonl', ok: false, frames: 0 });
  const orphanInspect = cli(['inspect', '--dir', orphan]);
  assert.equal(orphanInspect.status, 1);
  assert.match(orphanInspect.stderr, /归档 replay-archive-0002\.jsonl 缺少对应锚点/);

  // Older receipts without archives still parse and report newly appeared archives.
  const legacy = parseReplayAuditReceipt({ ...receipt, archives: undefined } as unknown);
  assert.deepEqual(legacy.archives, []);
  const legacyCompare = compareReplayAudit(report, legacy);
  assert.equal(legacyCompare.ok, false);
  assert.ok(legacyCompare.differences.includes('新增归档 replay-archive-0001.jsonl（凭证未包含）'));
  assert.throws(() => parseReplayAuditReceipt({ ...receipt, archives: 'x' }), /archives 必须是数组/);
  assert.throws(() => parseReplayAuditReceipt({ ...receipt, archives: [{ file: 'bad.jsonl', ok: true, frames: 0 }] }), /archives\.file 无效/);
  assert.throws(() => parseReplayAuditReceipt({ ...receipt, archives: [{ file: 'replay-archive-0001.jsonl', ok: true, frames: 0, anchor: 'xyz' }] }), /archives\.anchor/);
  assert.throws(() => parseReplayAuditReceipt({ ...receipt, archives: [{ file: 'replay-archive-0001.jsonl', ok: true, frames: -1 }] }), /archives 字段不完整/);
  assert.throws(() => parseReplayAuditReceipt({ ...receipt, archives: [{ file: 'replay-archive-0001.jsonl', ok: true, frames: 0, missing: 'no' }] }), /archives\.missing/);

  const signedDir = freshDir();
  const signedWriter = createReplay(signedDir, { archiveMaxAgeMs: 1000, maxBytes: 0, anchorKey: ARCHIVE_KEY, now: () => ANCHOR_NOW });
  signedWriter.begin('fall-living-room', 1, T(0));
  recordFrame(signedWriter, 0, T(0));
  signedWriter.end();
  signedWriter.begin('apnea-in-bed', 2, T(3));
  recordFrame(signedWriter, 0, T(3));
  signedWriter.end();
  const signedReport = auditReplayDir({ dir: signedDir, anchorKey: ARCHIVE_KEY });
  assert.equal(signedReport.ok, true);
  assert.equal(signedReport.archives.length, 1);
  assert.equal(signedReport.anchors.signed, 1);
  assert.equal(signedReport.archives[0]?.anchor, readReplayAnchors(anchorFile(signedDir), ARCHIVE_KEY).anchors[0]?.hash);
  const noKeyReport = auditReplayDir({ dir: signedDir });
  assert.equal(noKeyReport.ok, false);
  assert.equal(noKeyReport.anchors.valid, false);
});

test('F8-06 hub rolls replay segments by time and the gateway command line or env enables rollover', async () => {
  const dataDir = freshDir();
  let clock = T(0);
  const hub = await createHub({
    scene, plan, dataDir, port: 0, clock: false, stateEverySteps: 1, accounts: ACCOUNTS,
    now: () => clock, replayArchiveMaxAgeMs: 1000,
  });
  try {
    hub.startDrill('fall-living-room', 1);
    hub.tick(2);
    hub.stopDrill();
    const firstRuns = ReplayRunsResponseSchema.parse(
      await (await fetch(`${hub.url}/api/replay/runs`, { headers: { authorization: 'Bearer care-token' } })).json(),
    );
    assert.deepEqual(firstRuns.runs.map((run) => run.runId), ['run-1']);
    assert.ok((firstRuns.runs[0]?.frames ?? 0) >= 2);
    clock = T(3);
    hub.startDrill('apnea-in-bed', 2);
    hub.tick(1);
    hub.stopDrill();
    const secondRuns = ReplayRunsResponseSchema.parse(
      await (await fetch(`${hub.url}/api/replay/runs`, { headers: { authorization: 'Bearer care-token' } })).json(),
    );
    assert.deepEqual(secondRuns.runs.map((run) => run.runId), ['run-2'], 'archived runs leave the live list');
    assert.equal(existsSync(join(dataDir, 'replay-archive-0001.jsonl')), true);
    const verify = ReplayVerifyResponseSchema.parse(
      await (await fetch(`${hub.url}/api/replay/verify`, { headers: { authorization: 'Bearer care-token' } })).json(),
    );
    assert.equal(verify.ok, true);
    assert.equal(verify.anchors.count, 1);
    assert.deepEqual(verify.runs.map((run) => run.runId), ['run-2']);
    for (const frame of parseLines(join(dataDir, 'replay.jsonl'))) ReplayFrameSchema.parse(frame);
  } finally {
    await hub.close();
  }
  const report = auditReplayDir({ dir: dataDir });
  assert.equal(report.ok, true);
  assert.equal(report.archives.length, 1);
  assert.deepEqual(report.runs.map((run) => run.runId), ['run-1', 'run-2']);
  assert.ok((report.runs[0]?.frames ?? 0) >= 2);
  assert.equal(report.frames, report.runs.reduce((sum, run) => sum + run.frames, 0));

  const child: ChildProcess = spawn(process.execPath, [
    'apps/hub/src/main.ts', '--port', '0', '--token', 'spawn-token', '--data', freshDir(), '--drill', 'none',
    '--no-data-lock', '--replay-archive-max-age-ms', '120000',
  ], {
    cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, HEARTH_REPLAY_ARCHIVE_MAX_AGE_MS: '60000' },
  });
  let out = '';
  let err = '';
  child.stdout?.setEncoding('utf8');
  child.stdout?.on('data', (chunk: string) => { out += chunk; });
  child.stderr?.setEncoding('utf8');
  child.stderr?.on('data', (chunk: string) => { err += chunk; });
  const rolloverLog = '回放归档：活动日志超过 120000 ms 后在新回放开始时滚动归档';
  try {
    let port: number | undefined;
    const deadline = Date.now() + 15_000;
    while (Date.now() < deadline && (port === undefined || !out.includes(rolloverLog))) {
      const match = /Hearth 网关已启动：http:\/\/127\.0\.0\.1:(\d+)/.exec(out);
      if (match) port = Number(match[1]);
      await wait(50);
    }
    assert.ok(port !== undefined, `网关未启动：${err || out}`);
    assert.ok(out.includes(rolloverLog), `启动日志缺少归档配置：${out}`);
    const response = await fetch(`http://127.0.0.1:${port}/api/replay/verify`, { headers: { authorization: 'Bearer spawn-token' } });
    const parsed = ReplayVerifyResponseSchema.parse(await response.json());
    assert.equal(parsed.ok, true);
    assert.equal(parsed.anchors.count, 0);
  } finally {
    child.kill('SIGKILL');
    await wait(150);
  }
});
