// F8-06 / NFR-S 回放日志帧哈希链（WU-080）：每帧记录 prev/hash、按 run 从创世接链、重载可校验，
// 篡改/删行/去 hash 可发现，legacy 无 hash 旧帧兼容计数，裁剪与 purge 重写后从创世重链，API 返回校验结果。
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { ReplayVerifyResponseSchema, type AlertRecord } from '@hearth/protocol';
import { REPLAY_CHAIN_GENESIS, createReplay, type ReplayLog } from '../src/replay.ts';
import { REPLAY_ANCHORS_FILE, readReplayAnchors } from '../src/replayChain.ts';
import type { AccountConfig } from '../src/auth.ts';
import { demoPlan, demoScene } from '../src/demo.ts';
import { createHubWithFixtureConsent as createHub } from './hubConsentFixture.ts';

const scene = demoScene();
const plan = demoPlan(scene);
const NOW = '2026-12-17T00:00:00.000Z';
const ACCOUNTS: AccountConfig[] = [
  { id: 'owner', role: 'owner', token: 'owner-token' },
  { id: 'caregiver', role: 'caregiver', token: 'care-token' },
  { id: 'guest', role: 'guest', token: 'guest-token' },
];
const freshDir = (): string => mkdtempSync(join(tmpdir(), 'hearth-f8-chain-'));
const recordFrame = (log: ReplayLog, t: number, alert?: AlertRecord): void => {
  log.record({
    at: NOW, seq: t, t, mode: 'care', drill: { id: 'fall-living-room', seed: 1, elapsedS: t }, doors: [], tracks: [],
    ...(alert === undefined ? {} : { alerts: [alert] }),
  });
};
const alert = (id: string): AlertRecord => ({
  id, type: 'fall', severity: 'severe', status: 'open', recurrences: 0, raisedAt: 1,
  message: '哈希链测试告警', evidence: ['规则'], modalities: ['rf'], suppressed: false,
});
const readLines = (dir: string): string[] => readFileSync(join(dir, 'replay.jsonl'), 'utf8').split('\n').filter((line) => line.trim() !== '');
const writeLines = (dir: string, lines: readonly string[]): void => {
  writeFileSync(join(dir, 'replay.jsonl'), lines.length === 0 ? '' : `${lines.join('\n')}\n`);
};

test('F8-06 replay frames carry a per-run hash chain that survives reload and continues in new runs', () => {
  const dir = freshDir();
  const log = createReplay(dir);
  log.begin('fall-living-room', 1, NOW);
  recordFrame(log, 0);
  recordFrame(log, 1, alert('fall:1'));
  recordFrame(log, 2);
  log.end();
  log.begin('apnea-in-bed', 2, NOW);
  recordFrame(log, 0);
  recordFrame(log, 1);
  log.end();
  const first = log.at('run-1', 0);
  const second = log.at('run-1', 1);
  const third = log.at('run-1', 2);
  assert.ok(first && second && third);
  assert.equal(first.prev, REPLAY_CHAIN_GENESIS, 'first frame links to genesis');
  assert.match(first.hash ?? '', /^[0-9a-f]{64}$/);
  assert.equal(second.prev, first.hash, 'second frame links to the first hash');
  assert.equal(third.prev, second.hash, 'third frame links to the second hash');
  assert.notEqual(second.hash, first.hash);
  const other = log.at('run-2', 0);
  assert.ok(other);
  assert.equal(other.prev, REPLAY_CHAIN_GENESIS, 'each run starts its own chain');
  const verified = log.verify();
  assert.equal(verified.ok, true);
  assert.deepEqual(
    verified.runs.map((run) => [run.runId, run.ok, run.frames, run.hashed, run.legacy]),
    [['run-1', true, 3, 3, 0], ['run-2', true, 2, 2, 0]],
  );
  const reloaded = createReplay(dir);
  assert.deepEqual(reloaded.at('run-1', 1), second, 'hashed frames survive reload unchanged');
  assert.equal(reloaded.verify().ok, true, 'reloaded chain verifies');
  assert.equal(reloaded.begin('immobility', 3, NOW), 'run-3');
  recordFrame(reloaded, 0);
  reloaded.end();
  const after = reloaded.verify();
  assert.equal(after.ok, true);
  assert.deepEqual(after.runs.map((run) => [run.runId, run.hashed, run.legacy]), [['run-1', 3, 0], ['run-2', 2, 0], ['run-3', 1, 0]]);
  assert.equal(reloaded.at('run-3', 0)?.prev, REPLAY_CHAIN_GENESIS);
});

test('F8-06 replay verification detects tampered content, removed lines and stripped hashes, and counts legacy frames', () => {
  const dir = freshDir();
  const log = createReplay(dir);
  log.begin('fall-living-room', 1, NOW);
  for (let t = 0; t < 4; t++) recordFrame(log, t);
  log.end();
  const lines = readLines(dir);
  assert.equal(lines.length, 4);

  const tamperedDir = freshDir();
  const tampered = lines.map((line, index) => {
    if (index !== 2) return line;
    const frame = JSON.parse(line) as { seq: number };
    frame.seq += 7;
    return JSON.stringify(frame);
  });
  writeLines(tamperedDir, tampered);
  const tamperedResult = createReplay(tamperedDir).verify();
  assert.equal(tamperedResult.ok, false);
  assert.equal(tamperedResult.runs[0]?.reason, 'bad_hash');
  assert.equal(tamperedResult.runs[0]?.brokenAt, 2);
  assert.equal(tamperedResult.runs[0]?.hashed, 2, 'hashes before the tampered frame still verify');

  const deletedDir = freshDir();
  writeLines(deletedDir, [lines[0] ?? '', lines[1] ?? '', lines[3] ?? '']);
  const deletedResult = createReplay(deletedDir).verify();
  assert.equal(deletedResult.ok, false);
  assert.equal(deletedResult.runs[0]?.reason, 'broken_link');
  assert.equal(deletedResult.runs[0]?.brokenAt, 2);

  const strippedDir = freshDir();
  const stripped = lines.map((line, index) => {
    if (index !== 1) return line;
    const frame = JSON.parse(line) as Record<string, unknown>;
    delete frame.prev;
    delete frame.hash;
    return JSON.stringify(frame);
  });
  writeLines(strippedDir, stripped);
  const strippedResult = createReplay(strippedDir).verify();
  assert.equal(strippedResult.ok, false);
  assert.equal(strippedResult.runs[0]?.reason, 'missing_hash');
  assert.equal(strippedResult.runs[0]?.brokenAt, 1);

  const prevOnlyDir = freshDir();
  const prevOnly = lines.map((line, index) => {
    if (index !== 0) return line;
    const frame = JSON.parse(line) as Record<string, unknown>;
    delete frame.hash;
    return JSON.stringify(frame);
  });
  writeLines(prevOnlyDir, prevOnly);
  assert.equal(createReplay(prevOnlyDir).verify().runs[0]?.reason, 'missing_hash');

  const firstLinkDir = freshDir();
  const wrongGenesis = lines.map((line, index) => {
    if (index !== 0) return line;
    const frame = JSON.parse(line) as { prev: string };
    frame.prev = 'f'.repeat(64);
    return JSON.stringify(frame);
  });
  writeLines(firstLinkDir, wrongGenesis);
  assert.equal(createReplay(firstLinkDir).verify().runs[0]?.reason, 'broken_link');

  const legacyDir = freshDir();
  const legacyFrames = lines.map((line) => {
    const frame = JSON.parse(line) as Record<string, unknown>;
    delete frame.prev;
    delete frame.hash;
    return JSON.stringify(frame);
  });
  writeLines(legacyDir, legacyFrames);
  const legacyResult = createReplay(legacyDir).verify();
  assert.equal(legacyResult.ok, true, 'legacy frames without hashes stay readable and are reported as legacy');
  assert.deepEqual(legacyResult.runs.map((run) => [run.frames, run.hashed, run.legacy]), [[4, 0, 4]]);

  const corruptTailDir = freshDir();
  writeLines(corruptTailDir, [lines[0] ?? '', lines[1] ?? '', '{not json', lines[2] ?? '', lines[3] ?? '']);
  const corruptResult = createReplay(corruptTailDir).verify();
  assert.equal(corruptResult.ok, true, 'corrupt non-frame lines are skipped and the kept hashed chain still verifies');
  assert.equal(corruptResult.ignoredLines, 1, 'skipped malformed lines are counted in verification (WU-105)');
  assert.equal(corruptResult.runs[0]?.hashed, 4);
});

test('F8-06 trimming and retention purge re-chain kept frames from a new anchor so verification stays valid', () => {
  const trimDir = freshDir();
  const bounded = createReplay(trimDir, { maxBytes: 1800, now: () => NOW });
  bounded.begin('fall-living-room', 1, NOW);
  for (let t = 0; t < 8; t++) recordFrame(bounded, t, alert(`fall:${t}`));
  bounded.end();
  const run = bounded.runs()[0];
  assert.ok(run && run.frames >= 1 && run.frames < 8, 'some older frames were trimmed');
  const trimAnchors = readReplayAnchors(join(trimDir, REPLAY_ANCHORS_FILE));
  assert.equal(trimAnchors.valid, true);
  assert.ok(trimAnchors.anchors.length >= 1, 'trimming appends at least one anchor');
  const trimAnchor = trimAnchors.anchors.at(-1);
  assert.ok(trimAnchor && trimAnchor.reason === 'trim' && trimAnchor.cutoffAt === undefined);
  assert.equal(trimAnchor.at, NOW);
  assert.equal(trimAnchor.keptFrames, run.frames);
  assert.ok(trimAnchor.removedFrames > 0);
  assert.equal(trimAnchor.removedRuns, 0);
  assert.match(trimAnchor.oldHead, /^[0-9a-f]{64}$/);
  const keptFrames = readLines(trimDir).map((line) => JSON.parse(line) as { prev: string; hash: string; t: number });
  assert.equal(keptFrames[0]?.prev, trimAnchor.hash, 'the first kept frame re-anchors at the newest anchor hash');
  for (let index = 1; index < keptFrames.length; index++) {
    assert.equal(keptFrames[index]?.prev, keptFrames[index - 1]?.hash, 'kept frames form a fresh chain');
  }
  const trimmedVerify = bounded.verify();
  assert.equal(trimmedVerify.ok, true);
  assert.equal(trimmedVerify.anchors.count, trimAnchors.anchors.length);
  assert.equal(trimmedVerify.anchors.valid, true);
  assert.equal(trimmedVerify.anchors.head, trimAnchor.hash);
  assert.deepEqual(
    trimmedVerify.runs.map((item) => [item.ok, item.frames, item.hashed, item.legacy]),
    [[true, run.frames, run.frames, 0]],
  );
  const reloaded = createReplay(trimDir, { maxBytes: 1800 });
  assert.equal(reloaded.verify().ok, true, 'trimmed file verifies after reload');
  assert.equal(reloaded.verify().anchors.head, trimAnchor.hash);

  const purgeDir = freshDir();
  const purgeLog = createReplay(purgeDir, { maxBytes: 100_000, now: () => NOW });
  purgeLog.begin('fall-living-room', 1, NOW);
  purgeLog.record({
    at: '2026-12-17T00:00:00.000Z', seq: 0, t: 0, mode: 'care', drill: { id: 'fall-living-room', seed: 1, elapsedS: 0 }, doors: [], tracks: [],
  });
  purgeLog.record({
    at: '2026-12-17T01:00:00.000Z', seq: 1, t: 1, mode: 'care', drill: { id: 'fall-living-room', seed: 1, elapsedS: 1 }, doors: [], tracks: [],
  });
  purgeLog.record({
    at: '2026-12-17T02:00:00.000Z', seq: 2, t: 2, mode: 'care', drill: { id: 'fall-living-room', seed: 1, elapsedS: 2 }, doors: [], tracks: [],
  });
  const oldHead = purgeLog.at('run-1', 2)?.hash;
  const result = purgeLog.purgeBefore('2026-12-17T00:30:00.000Z');
  assert.equal(result.removedFrames, 1);
  assert.equal(result.keptFrames, 2);
  const purgeAnchors = readReplayAnchors(join(purgeDir, REPLAY_ANCHORS_FILE));
  assert.equal(purgeAnchors.valid, true);
  const purgeAnchor = purgeAnchors.anchors.at(-1);
  assert.ok(purgeAnchor && purgeAnchor.reason === 'purge' && purgeAnchor.cutoffAt === '2026-12-17T00:30:00.000Z');
  assert.equal(purgeAnchor.oldHead, oldHead, 'the anchor records the head before the rewrite');
  assert.equal(purgeAnchor.removedFrames, 1);
  assert.equal(purgeAnchor.keptFrames, 2);
  const purgedLines = readLines(purgeDir).map((line) => JSON.parse(line) as { prev: string; hash: string; t: number });
  assert.deepEqual(purgedLines.map((frame) => frame.t), [1, 2]);
  assert.equal(purgedLines[0]?.prev, purgeAnchor.hash, 'purge re-chains kept frames from the anchor hash');
  assert.equal(purgedLines[1]?.prev, purgedLines[0]?.hash);
  assert.notEqual(purgedLines[1]?.hash, oldHead, 're-chaining changes hashes of kept frames');
  assert.equal(purgeLog.verify().ok, true);
  assert.equal(createReplay(purgeDir).verify().ok, true, 'purged file verifies after reload');
});

test('F8-06 replay verification is exposed over HTTP for authenticated roles', async () => {
  const dataDir = freshDir();
  const hub = await createHub({ scene, plan, dataDir, port: 0, clock: false, stateEverySteps: 1, accounts: ACCOUNTS, now: () => NOW });
  try {
    hub.startDrill('fall-living-room', 1);
    hub.tick(10);
    hub.stopDrill();
    const response = await fetch(`${hub.url}/api/replay/verify`, { headers: { authorization: 'Bearer care-token' } });
    assert.equal(response.status, 200);
    const parsed = ReplayVerifyResponseSchema.parse(await response.json());
    assert.equal(parsed.at, NOW);
    assert.equal(parsed.ok, true);
    assert.deepEqual(parsed.anchors, { count: 0, valid: true });
    assert.equal(parsed.runs.length, 1);
    const run = parsed.runs[0];
    assert.ok(run && run.runId === 'run-1' && run.ok && run.frames > 1);
    assert.equal(run.hashed, run.frames);
    assert.equal(run.legacy, 0);
    assert.equal(run.brokenAt, undefined);
    assert.equal(run.reason, undefined);
    const guest = await fetch(`${hub.url}/api/replay/verify`, { headers: { authorization: 'Bearer guest-token' } });
    assert.equal(guest.status, 200, 'guests may verify replay integrity too');
    assert.equal((await fetch(`${hub.url}/api/replay/verify`)).status, 401);
  } finally {
    await hub.close();
  }
});
