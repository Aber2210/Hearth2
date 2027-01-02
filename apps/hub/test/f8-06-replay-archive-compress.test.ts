// F8-06 / NFR-S 回放归档 gzip 压缩（WU-130）：开启 archiveCompress 后新归档写为 replay-archive-NNNN.jsonl.gz，
// 锚点记录压缩文件名；离线审计/CLI 按扩展名解压校验，损坏或缺失压缩归档 fail-closed。
import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { gunzipSync, gzipSync } from 'node:zlib';
import { ReplayRunsResponseSchema, ReplayVerifyResponseSchema, type AlertRecord, type ReplayFrame } from '@hearth/protocol';
import { createReplay, type ReplayLog } from '../src/replay.ts';
import { REPLAY_ANCHORS_FILE, anchorDigest, readReplayAnchors, verifyRun } from '../src/replayChain.ts';
import { auditReplayDir, parseReplayAuditReceipt } from '../src/replayAudit.ts';
import type { AccountConfig } from '../src/auth.ts';
import { demoPlan, demoScene } from '../src/demo.ts';
import { createHubWithFixtureConsent as createHub } from './hubConsentFixture.ts';

const scene = demoScene();
const plan = demoPlan(scene);
const ROOT = join(import.meta.dirname, '..', '..', '..');
const CLI = join(ROOT, 'tools', 'replay', 'audit-replay.ts');
const NOW = '2026-12-17T00:00:00.000Z';
const ANCHOR_NOW = '2026-12-17T03:00:00.000Z';
const ARCHIVE_KEY = 'compress-anchor-key-1';
const ACCOUNTS: AccountConfig[] = [
  { id: 'owner', role: 'owner', token: 'owner-token' },
  { id: 'caregiver', role: 'caregiver', token: 'care-token' },
];
const freshDir = (): string => mkdtempSync(join(tmpdir(), 'hearth-f8-archive-gz-'));
const T = (seconds: number): string => new Date(Date.parse(NOW) + seconds * 1000).toISOString();
const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
const alert = (id: string): AlertRecord => ({
  id, type: 'fall', severity: 'severe', status: 'open', recurrences: 0, raisedAt: 1,
  message: '压缩归档测试告警', evidence: ['规则'], modalities: ['rf'], suppressed: false,
});
const recordFrame = (log: ReplayLog, t: number, at = NOW): void => {
  log.record({
    at, seq: t, t, mode: 'care', drill: { id: 'fall-living-room', seed: 1, elapsedS: t }, doors: [], tracks: [],
    ...(t % 2 === 0 ? { alerts: [alert(`fall:${t}`)] } : {}),
  });
};
const parseLines = (path: string): ReplayFrame[] => readFileSync(path, 'utf8')
  .split('\n').filter((line) => line.trim() !== '').map((line) => JSON.parse(line) as ReplayFrame);
const gzipText = (path: string): string => gunzipSync(readFileSync(path)).toString('utf8');
const anchorFile = (dir: string): string => join(dir, REPLAY_ANCHORS_FILE);
const cli = (args: string[]) => spawnSync(process.execPath, [CLI, ...args], {
  cwd: ROOT, encoding: 'utf8', env: { ...process.env, HEARTH_REPLAY_ANCHOR_KEY: '' },
});
const copyDir = (dir: string): string => {
  const dst = join(freshDir(), 'data');
  cpSync(dir, dst, { recursive: true });
  return dst;
};

test('F8-06 compressed archive rollover writes gzip segments, reloads counters and mixes with plain archives', () => {
  const dir = freshDir();
  const log = createReplay(dir, { archiveMaxAgeMs: 1000, archiveCompress: true, now: () => ANCHOR_NOW });
  log.begin('fall-living-room', 1, T(0));
  recordFrame(log, 0, T(0));
  recordFrame(log, 1, T(0.5));
  const run1Head = log.at('run-1', 1)?.hash;
  assert.ok(run1Head);
  log.end();
  assert.equal(log.begin('apnea-in-bed', 2, T(1)), 'run-2');
  recordFrame(log, 0, T(1));
  log.end();
  const gzName = 'replay-archive-0001.jsonl.gz';
  const gzPath = join(dir, gzName);
  assert.equal(existsSync(gzPath), true);
  assert.equal(existsSync(join(dir, 'replay-archive-0001.jsonl')), false);
  const raw = readFileSync(gzPath);
  assert.deepEqual([...raw.subarray(0, 2)], [0x1f, 0x8b], 'archive file carries the gzip magic bytes');
  const anchors = readReplayAnchors(anchorFile(dir));
  assert.equal(anchors.valid, true);
  assert.equal(anchors.anchors.length, 1);
  const anchor1 = anchors.anchors[0];
  assert.ok(anchor1);
  assert.equal(anchor1.reason, 'archive');
  assert.equal(anchor1.archive, gzName);
  assert.equal(anchor1.oldHead, run1Head);
  assert.equal(anchor1.keptFrames, 2);
  const { hash: anchor1Hash, ...anchor1Base } = anchor1;
  assert.equal(anchorDigest(anchor1Base), anchor1Hash);
  const archived = parseLinesText(gzipText(gzPath));
  assert.deepEqual(archived.map((frame) => frame.runId), ['run-1', 'run-1']);
  assert.equal(archived[0]?.prev, anchor1.hash);
  assert.equal(verifyRun('run-1', archived, anchor1.hash).ok, true);
  assert.equal(parseLines(join(dir, 'replay.jsonl'))[0]?.prev, anchor1.hash);
  assert.deepEqual(log.archives(), [{ file: gzName, bytes: statSync(gzPath).size }]);
  assert.equal(log.verify().ok, true);
  assert.equal(log.verify().anchors.head, anchor1.hash);

  log.begin('fall-living-room', 3, T(1.2));
  recordFrame(log, 0, T(1.2));
  log.end();
  log.begin('apnea-in-bed', 4, T(2.5));
  recordFrame(log, 0, T(2.5));
  log.end();
  assert.equal(existsSync(join(dir, 'replay-archive-0002.jsonl.gz')), true);
  const anchors2 = readReplayAnchors(anchorFile(dir));
  assert.equal(anchors2.anchors.length, 2);
  assert.equal(anchors2.anchors[1]?.archive, 'replay-archive-0002.jsonl.gz');
  assert.equal(anchors2.anchors[1]?.prev, anchor1.hash);
  assert.equal(anchors2.anchors[1]?.keptFrames, 2);

  const reloaded = createReplay(dir, { archiveMaxAgeMs: 1000, archiveCompress: true, now: () => ANCHOR_NOW });
  assert.deepEqual(reloaded.archives(), log.archives());
  assert.deepEqual(reloaded.runs().map((run) => run.runId), ['run-4']);
  assert.equal(reloaded.verify().ok, true);
  assert.equal(reloaded.begin('immobility', 5, T(3)), 'run-5', 'run ids continue from gzip archives');
  recordFrame(reloaded, 0, T(3));
  reloaded.end();
  assert.equal(reloaded.at('run-5', 0)?.prev, anchors2.anchors[1]?.hash);
  assert.equal(reloaded.verify().ok, true);

  // Plain and gzip archives coexist in one data directory and still form one anchor chain.
  const mixedDir = freshDir();
  const plain = createReplay(mixedDir, { archiveMaxAgeMs: 1000, now: () => ANCHOR_NOW });
  plain.begin('fall-living-room', 1, T(0));
  recordFrame(plain, 0, T(0));
  plain.end();
  plain.begin('apnea-in-bed', 2, T(2));
  recordFrame(plain, 0, T(2));
  plain.end();
  assert.equal(existsSync(join(mixedDir, 'replay-archive-0001.jsonl')), true);
  const zipped = createReplay(mixedDir, { archiveMaxAgeMs: 1000, archiveCompress: true, now: () => ANCHOR_NOW });
  assert.equal(zipped.begin('fall-living-room', 3, T(4)), 'run-3');
  recordFrame(zipped, 0, T(4));
  zipped.end();
  assert.equal(existsSync(join(mixedDir, 'replay-archive-0002.jsonl.gz')), true);
  assert.equal(zipped.verify().ok, true);
  assert.equal(readReplayAnchors(anchorFile(mixedDir)).anchors.length, 2);
  const mixedReport = auditReplayDir({ dir: mixedDir });
  assert.equal(mixedReport.ok, true);
  assert.equal(mixedReport.frames, 3);
  assert.deepEqual(mixedReport.archives.map((item) => [item.file, item.ok, item.frames]), [
    ['replay-archive-0001.jsonl', true, 1], ['replay-archive-0002.jsonl.gz', true, 1],
  ]);
  assert.deepEqual(mixedReport.runs.map((run) => [run.runId, run.ok]), [['run-1', true], ['run-2', true], ['run-3', true]]);

  // Signed anchors sign compressed archive segments too.
  const signedDir = freshDir();
  const signed = createReplay(signedDir, {
    archiveMaxAgeMs: 1000, archiveCompress: true, anchorKey: ARCHIVE_KEY, now: () => ANCHOR_NOW,
  });
  signed.begin('fall-living-room', 1, T(0));
  recordFrame(signed, 0, T(0));
  signed.end();
  signed.begin('apnea-in-bed', 2, T(2));
  signed.end();
  assert.equal(existsSync(join(signedDir, 'replay-archive-0001.jsonl.gz')), true);
  assert.equal(readReplayAnchors(anchorFile(signedDir), ARCHIVE_KEY).valid, true);
  const signedVerify = signed.verify();
  assert.equal(signedVerify.ok, true);
  assert.equal(signedVerify.anchors.signed, 1);
  assert.equal(signedVerify.anchors.hmac, true);
  const signedReport = auditReplayDir({ dir: signedDir, anchorKey: ARCHIVE_KEY });
  assert.equal(signedReport.ok, true);
  assert.equal(signedReport.archives[0]?.file, 'replay-archive-0001.jsonl.gz');
  assert.equal(auditReplayDir({ dir: signedDir }).ok, false, 'key is still required for signed compressed anchors');
});

function parseLinesText(text: string): ReplayFrame[] {
  return text.split('\n').filter((line) => line.trim() !== '').map((line) => JSON.parse(line) as ReplayFrame);
}

test('F8-06 offline audit and CLI handle compressed archives and fail closed on damaged gzip', () => {
  const dir = freshDir();
  const writer = createReplay(dir, { archiveMaxAgeMs: 1000, maxBytes: 0, archiveCompress: true, now: () => ANCHOR_NOW });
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
  const gz1 = join(dir, 'replay-archive-0001.jsonl.gz');
  const gz2 = join(dir, 'replay-archive-0002.jsonl.gz');
  assert.equal(existsSync(gz1) && existsSync(gz2), true);

  const report = auditReplayDir({ dir, now: () => ANCHOR_NOW });
  assert.equal(report.ok, true);
  assert.equal(report.frames, 6);
  assert.deepEqual(report.archives.map((item) => [item.file, item.ok, item.frames, item.missing]), [
    ['replay-archive-0001.jsonl.gz', true, 3, undefined],
    ['replay-archive-0002.jsonl.gz', true, 2, undefined],
  ]);
  assert.deepEqual(report.runs.map((run) => [run.runId, run.frames, run.ok]), [
    ['run-1', 3, true], ['run-2', 2, true], ['run-3', 1, true],
  ]);

  const inspected = cli(['inspect', '--dir', dir]);
  assert.equal(inspected.status, 0, inspected.stderr);
  assert.match(inspected.stdout, /回放离线审计通过：3 个回放 \/ 6 帧，归档 2 个文件，重写锚点 2 条（链有效）/);
  const receiptPath = join(freshDir(), 'receipt.json');
  const exported = cli(['inspect', '--dir', dir, '--out', receiptPath]);
  assert.equal(exported.status, 0, exported.stderr);
  const receipt = parseReplayAuditReceipt(JSON.parse(readFileSync(receiptPath, 'utf8')) as unknown);
  assert.deepEqual(receipt.archives.map((item) => item.file), ['replay-archive-0001.jsonl.gz', 'replay-archive-0002.jsonl.gz']);
  assert.equal(receipt.frames, 6);
  assert.equal(cli(['check', '--dir', dir, '--receipt', receiptPath]).status, 0);

  // Re-zipping an edited frame breaks the archive chain.
  const tampered = copyDir(dir);
  const tamperedGz = join(tampered, 'replay-archive-0001.jsonl.gz');
  const lines = parseLinesText(gzipText(tamperedGz));
  const first = lines[0];
  assert.ok(first);
  first.seq += 1;
  writeFileSync(tamperedGz, gzipSync(Buffer.from(`${lines.map((frame) => JSON.stringify(frame)).join('\n')}\n`, 'utf8')));
  const tamperedInspect = cli(['inspect', '--dir', tampered]);
  assert.equal(tamperedInspect.status, 1);
  assert.match(tamperedInspect.stderr, /run-1:bad_hash/);
  const tamperedCheck = cli(['check', '--dir', tampered, '--receipt', receiptPath]);
  assert.equal(tamperedCheck.status, 1);
  assert.match(tamperedCheck.stderr, /run-1 回放链校验失败/);

  // A corrupt gzip archive fails the audit instead of crashing it.
  const corrupt = copyDir(dir);
  writeFileSync(join(corrupt, 'replay-archive-0002.jsonl.gz'), 'not gzip');
  const corruptReport = auditReplayDir({ dir: corrupt });
  assert.equal(corruptReport.ok, false);
  assert.equal(corruptReport.archives[1]?.file, 'replay-archive-0002.jsonl.gz');
  assert.equal(corruptReport.archives[1]?.ok, false);
  assert.equal(corruptReport.archives[1]?.frames, 0);
  assert.ok(corruptReport.archives[1]?.anchor);
  const corruptInspect = cli(['inspect', '--dir', corrupt]);
  assert.equal(corruptInspect.status, 1);
  assert.match(corruptInspect.stderr, /归档 replay-archive-0002\.jsonl\.gz 校验失败/);
  const corruptCheck = cli(['check', '--dir', corrupt, '--receipt', receiptPath]);
  assert.equal(corruptCheck.status, 1);
  assert.match(corruptCheck.stderr, /归档 replay-archive-0002\.jsonl\.gz 校验结果不一致/);

  // Deleting a compressed archive referenced by an anchor fails closed.
  const removed = copyDir(dir);
  const removedAnchor = readReplayAnchors(anchorFile(removed)).anchors[0]?.hash;
  rmSync(join(removed, 'replay-archive-0001.jsonl.gz'));
  const removedReport = auditReplayDir({ dir: removed });
  assert.equal(removedReport.ok, false);
  assert.deepEqual(removedReport.archives[0], {
    file: 'replay-archive-0001.jsonl.gz', anchor: removedAnchor, ok: false, frames: 0, missing: true,
  });
  const removedInspect = cli(['inspect', '--dir', removed]);
  assert.equal(removedInspect.status, 1);
  assert.match(removedInspect.stderr, /归档 replay-archive-0001\.jsonl\.gz 文件缺失/);
  assert.throws(
    () => parseReplayAuditReceipt({ ...receipt, archives: [{ file: 'replay-archive-1.jsonl.gz', ok: true, frames: 0 }] }),
    /archives\.file 无效/,
  );
});

test('F8-06 hub and gateway options enable compressed archive rollover', async () => {
  const dataDir = freshDir();
  let clock = T(0);
  const hub = await createHub({
    scene, plan, dataDir, port: 0, clock: false, stateEverySteps: 1, accounts: ACCOUNTS,
    now: () => clock, replayArchiveMaxAgeMs: 1000, replayArchiveCompress: true,
  });
  try {
    hub.startDrill('fall-living-room', 1);
    hub.tick(2);
    hub.stopDrill();
    const firstRuns = ReplayRunsResponseSchema.parse(
      await (await fetch(`${hub.url}/api/replay/runs`, { headers: { authorization: 'Bearer care-token' } })).json(),
    );
    assert.deepEqual(firstRuns.runs.map((run) => run.runId), ['run-1']);
    clock = T(3);
    hub.startDrill('apnea-in-bed', 2);
    hub.tick(1);
    hub.stopDrill();
    assert.equal(existsSync(join(dataDir, 'replay-archive-0001.jsonl.gz')), true);
    assert.equal(existsSync(join(dataDir, 'replay-archive-0001.jsonl')), false);
    const verify = ReplayVerifyResponseSchema.parse(
      await (await fetch(`${hub.url}/api/replay/verify`, { headers: { authorization: 'Bearer care-token' } })).json(),
    );
    assert.equal(verify.ok, true);
    assert.equal(verify.anchors.count, 1);
    assert.deepEqual(verify.runs.map((run) => run.runId), ['run-2']);
  } finally {
    await hub.close();
  }
  const report = auditReplayDir({ dir: dataDir });
  assert.equal(report.ok, true);
  assert.equal(report.archives[0]?.file, 'replay-archive-0001.jsonl.gz');
  assert.deepEqual(report.runs.map((run) => run.runId), ['run-1', 'run-2']);

  const logLine = '回放归档压缩：已启用 gzip（replay-archive-*.jsonl.gz）';
  const probe = async (args: string[], env: Record<string, string>): Promise<void> => {
    const child: ChildProcess = spawn(process.execPath, [
      'apps/hub/src/main.ts', '--port', '0', '--token', 'spawn-token', '--data', freshDir(), '--drill', 'none',
      '--no-data-lock', ...args,
    ], { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, HEARTH_REPLAY_ARCHIVE_COMPRESS: '', ...env } });
    let out = '';
    let err = '';
    child.stdout?.setEncoding('utf8');
    child.stdout?.on('data', (chunk: string) => { out += chunk; });
    child.stderr?.setEncoding('utf8');
    child.stderr?.on('data', (chunk: string) => { err += chunk; });
    try {
      let port: number | undefined;
      const deadline = Date.now() + 15_000;
      while (Date.now() < deadline && (port === undefined || !out.includes(logLine))) {
        const match = /Hearth 网关已启动：http:\/\/127\.0\.0\.1:(\d+)/.exec(out);
        if (match) port = Number(match[1]);
        await wait(50);
      }
      assert.ok(port !== undefined, `网关未启动：${err || out}`);
      assert.ok(out.includes(logLine), `启动日志缺少压缩归档配置：${out}`);
      const response = await fetch(`http://127.0.0.1:${port}/api/replay/verify`, { headers: { authorization: 'Bearer spawn-token' } });
      const parsed = ReplayVerifyResponseSchema.parse(await response.json());
      assert.equal(parsed.ok, true);
    } finally {
      child.kill('SIGKILL');
      await wait(150);
    }
  };
  await probe([], { HEARTH_REPLAY_ARCHIVE_COMPRESS: '1' });
  await probe(['--replay-archive-compress'], {});
});
