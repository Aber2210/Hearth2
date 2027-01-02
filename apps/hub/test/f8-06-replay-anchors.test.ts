// F8-06 / NFR-S 回放日志重写锚点（WU-081）：裁剪与留存 purge 在 replay-anchors.jsonl 追加哈希链锚点，
// 保留帧从新锚点 hash 起重新接链；新 run 从链头续接；锚点篡改/删除/损坏时校验失败并阻止重写。
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { ReplayVerifyResponseSchema, type AlertRecord } from '@hearth/protocol';
import { REPLAY_CHAIN_GENESIS, createReplay, type ReplayLog } from '../src/replay.ts';
import { REPLAY_ANCHORS_FILE, anchorDigest, readReplayAnchors, type ReplayAnchorRecord } from '../src/replayChain.ts';
import type { AccountConfig } from '../src/auth.ts';
import { demoPlan, demoScene } from '../src/demo.ts';
import { createHubWithFixtureConsent as createHub } from './hubConsentFixture.ts';

const scene = demoScene();
const plan = demoPlan(scene);
const NOW = '2026-12-17T00:00:00.000Z';
const ANCHOR_NOW = '2026-12-17T03:00:00.000Z';
const ACCOUNTS: AccountConfig[] = [
  { id: 'owner', role: 'owner', token: 'owner-token' },
  { id: 'caregiver', role: 'caregiver', token: 'care-token' },
];
const freshDir = (): string => mkdtempSync(join(tmpdir(), 'hearth-f8-anchor-'));
const alert = (id: string): AlertRecord => ({
  id, type: 'fall', severity: 'severe', status: 'open', recurrences: 0, raisedAt: 1,
  message: '锚点测试告警', evidence: ['规则'], modalities: ['rf'], suppressed: false,
});
const recordFrame = (log: ReplayLog, t: number, at = NOW): void => {
  log.record({
    at, seq: t, t, mode: 'care', drill: { id: 'fall-living-room', seed: 1, elapsedS: t }, doors: [], tracks: [],
    ...(t % 2 === 0 ? { alerts: [alert(`fall:${t}`)] } : {}),
  });
};
const readLines = (dir: string): string[] => readFileSync(join(dir, 'replay.jsonl'), 'utf8').split('\n').filter((line) => line.trim() !== '');
const anchorFile = (dir: string): string => join(dir, REPLAY_ANCHORS_FILE);
const writeAnchorLines = (dir: string, anchors: readonly ReplayAnchorRecord[]): void => {
  writeFileSync(anchorFile(dir), `${anchors.map((anchor) => JSON.stringify(anchor)).join('\n')}\n`);
};

test('F8-06 trim anchors chain together, seed kept frames and new runs, and survive reload', () => {
  const dir = freshDir();
  const log = createReplay(dir, { maxBytes: 1800, now: () => ANCHOR_NOW });
  log.begin('fall-living-room', 1, NOW);
  for (let t = 0; t < 10; t++) recordFrame(log, t);
  log.end();
  const state = readReplayAnchors(anchorFile(dir));
  assert.equal(state.valid, true);
  assert.ok(state.anchors.length >= 1, 'trimming wrote anchors');
  for (let index = 0; index < state.anchors.length; index++) {
    const anchor = state.anchors[index];
    assert.ok(anchor && anchor.reason === 'trim' && anchor.cutoffAt === undefined);
    assert.equal(anchor.at, ANCHOR_NOW);
    assert.equal(anchor.prev, index === 0 ? REPLAY_CHAIN_GENESIS : state.anchors[index - 1]?.hash, 'anchors are hash-chained');
    const { hash, ...base } = anchor;
    assert.equal(anchorDigest(base), hash);
    assert.ok(anchor.removedFrames > 0 && anchor.keptFrames >= 1);
    assert.equal(anchor.removedRuns, 0);
  }
  const head = state.anchors.at(-1)?.hash;
  assert.ok(head);
  const frames = readLines(dir).map((line) => JSON.parse(line) as { prev: string; hash: string; t: number });
  assert.equal(frames[0]?.prev, head);
  for (let index = 1; index < frames.length; index++) assert.equal(frames[index]?.prev, frames[index - 1]?.hash);
  const verified = log.verify();
  assert.equal(verified.ok, true);
  assert.deepEqual(verified.anchors, { count: state.anchors.length, valid: true, head });
  assert.equal(verified.runs[0]?.hashed, frames.length);

  const reloaded = createReplay(dir, { maxBytes: 100_000, now: () => ANCHOR_NOW });
  assert.deepEqual(reloaded.verify().anchors, { count: state.anchors.length, valid: true, head });
  assert.equal(reloaded.verify().ok, true, 'anchored chain verifies after reload');
  assert.equal(reloaded.begin('apnea-in-bed', 2, NOW), 'run-2');
  recordFrame(reloaded, 0);
  reloaded.end();
  const newFrame = reloaded.at('run-2', 0);
  assert.equal(newFrame?.prev, head, 'a new run starts from the latest anchor hash');
  assert.equal(reloaded.verify().ok, true);
  const afterReload = reloaded.verify();
  assert.equal(afterReload.runs.length, 2);
  assert.equal(afterReload.runs[1]?.hashed, 1);
});

test('F8-06 purge anchors record cutoff, removed and kept counts, chain across rewrites and re-anchor each run', () => {
  const dir = freshDir();
  const log = createReplay(dir, { maxBytes: 0, now: () => ANCHOR_NOW });
  log.begin('fall-living-room', 1, NOW);
  recordFrame(log, 0, '2026-12-17T00:00:00.000Z');
  recordFrame(log, 1, '2026-12-17T01:00:00.000Z');
  recordFrame(log, 2, '2026-12-17T02:00:00.000Z');
  log.end();
  log.begin('apnea-in-bed', 2, NOW);
  recordFrame(log, 0, '2026-12-17T01:00:00.000Z');
  recordFrame(log, 1, '2026-12-17T03:00:00.000Z');
  log.end();
  const headBefore = log.at('run-2', 1)?.hash;
  assert.ok(headBefore);
  const first = log.purgeBefore('2026-12-17T01:30:00.000Z');
  assert.equal(first.removedFrames, 3);
  assert.equal(first.keptFrames, 2);
  assert.equal(first.removedRuns, 0);
  const afterFirst = readReplayAnchors(anchorFile(dir));
  assert.equal(afterFirst.valid, true);
  const anchor1 = afterFirst.anchors[0];
  assert.ok(anchor1);
  assert.equal(anchor1.prev, REPLAY_CHAIN_GENESIS);
  assert.equal(anchor1.reason, 'purge');
  assert.equal(anchor1.cutoffAt, '2026-12-17T01:30:00.000Z');
  assert.equal(anchor1.at, ANCHOR_NOW);
  assert.equal(anchor1.oldHead, headBefore);
  assert.equal(anchor1.removedFrames, 3);
  assert.equal(anchor1.keptFrames, 2);
  assert.equal(anchor1.removedRuns, 0);
  const framesAfterFirst = readLines(dir).map((line) => JSON.parse(line) as { runId: string; prev: string; hash: string });
  const run1 = framesAfterFirst.filter((frame) => frame.runId === 'run-1');
  const run2 = framesAfterFirst.filter((frame) => frame.runId === 'run-2');
  assert.equal(run1.length, 1);
  assert.equal(run2.length, 1);
  assert.equal(run1[0]?.prev, anchor1.hash, 'each kept run starts from the anchor hash');
  assert.equal(run2[0]?.prev, anchor1.hash, 'a later run is re-anchored too');

  const second = log.purgeBefore('2026-12-17T02:30:00.000Z');
  assert.equal(second.removedFrames, 1);
  assert.equal(second.keptFrames, 1);
  assert.equal(second.removedRuns, 1);
  const afterSecond = readReplayAnchors(anchorFile(dir));
  assert.equal(afterSecond.valid, true);
  assert.equal(afterSecond.anchors.length, 2);
  const anchor2 = afterSecond.anchors[1];
  assert.ok(anchor2);
  assert.equal(anchor2.prev, anchor1.hash, 'the next anchor chains to the previous one');
  assert.equal(anchor2.oldHead, run2[0]?.hash, 'oldHead is the last frame written before the second rewrite');
  assert.equal(anchor2.removedRuns, 1);
  const remaining = readLines(dir).map((line) => JSON.parse(line) as { runId: string; prev: string; hash: string });
  assert.deepEqual(remaining.map((frame) => frame.runId), ['run-2']);
  assert.equal(remaining[0]?.prev, anchor2.hash);
  const verified = log.verify();
  assert.equal(verified.ok, true);
  assert.deepEqual(verified.anchors, { count: 2, valid: true, head: anchor2.hash });
  assert.equal(createReplay(dir).verify().ok, true, 'multi-rewrite file verifies after reload');

  log.begin('immobility', 3, NOW);
  recordFrame(log, 0);
  log.end();
  assert.equal(log.at('run-3', 0)?.prev, anchor2.hash);
  assert.equal(log.verify().ok, true);
});

test('F8-06 tampered or deleted anchors fail verification, block trimming, and make purge fail closed', () => {
  const prepare = (): string => {
    const dir = freshDir();
    const log = createReplay(dir, { maxBytes: 1500, now: () => ANCHOR_NOW });
    log.begin('fall-living-room', 1, NOW);
    for (let t = 0; t < 9; t++) recordFrame(log, t);
    log.end();
    const state = readReplayAnchors(anchorFile(dir));
    assert.ok(state.valid && state.anchors.length >= 1);
    return dir;
  };

  const tamperedAnchorDir = prepare();
  const anchors = readReplayAnchors(anchorFile(tamperedAnchorDir)).anchors;
  const tampered = anchors.map((anchor, index) => (index === 0 ? { ...anchor, keptFrames: anchor.keptFrames + 5 } : anchor));
  writeAnchorLines(tamperedAnchorDir, tampered);
  const tamperedState = readReplayAnchors(anchorFile(tamperedAnchorDir));
  assert.equal(tamperedState.valid, false);
  const tamperedLog = createReplay(tamperedAnchorDir, { maxBytes: 1500 });
  const tamperedVerify = tamperedLog.verify();
  assert.equal(tamperedVerify.ok, false);
  assert.equal(tamperedVerify.anchors.valid, false);
  assert.deepEqual(tamperedVerify.runs, []);

  const droppedAnchorDir = prepare();
  const dropped = readReplayAnchors(anchorFile(droppedAnchorDir)).anchors;
  writeAnchorLines(droppedAnchorDir, dropped.slice(1));
  const droppedState = readReplayAnchors(anchorFile(droppedAnchorDir));
  const droppedLog = createReplay(droppedAnchorDir, { maxBytes: 1500 });
  if (dropped.length > 1) {
    assert.equal(droppedState.valid, false, 'dropping the first of several anchors breaks the anchor chain');
    assert.equal(droppedLog.verify().ok, false);
    assert.equal(droppedLog.verify().anchors.valid, false);
  } else {
    assert.equal(droppedState.valid, true);
    assert.equal(droppedLog.verify().ok, false, 'losing the only anchor breaks the frame chain link');
    assert.equal(droppedLog.verify().runs[0]?.reason, 'broken_link');
  }

  const deletedAnchorDir = prepare();
  const deletedLog = createReplay(deletedAnchorDir, { maxBytes: 1500 });
  writeFileSync(anchorFile(deletedAnchorDir), '');
  const deletedVerify = deletedLog.verify();
  assert.equal(deletedVerify.ok, false, 'losing the anchors breaks the frame chain link');
  assert.equal(deletedVerify.anchors.valid, true);
  assert.equal(deletedVerify.anchors.count, 0);
  assert.equal(deletedVerify.runs[0]?.reason, 'broken_link');
  assert.equal(deletedVerify.runs[0]?.brokenAt, 0);

  const corruptDir = prepare();
  const replayPath = join(corruptDir, 'replay.jsonl');
  const beforeText = readFileSync(replayPath, 'utf8');
  const beforeAnchors = readFileSync(anchorFile(corruptDir), 'utf8');
  writeFileSync(anchorFile(corruptDir), 'not json\n');
  const shrink = createReplay(corruptDir, { maxBytes: 500, now: () => ANCHOR_NOW });
  assert.equal(readFileSync(replayPath, 'utf8'), beforeText, 'trimming is skipped while anchors are corrupt');
  assert.equal(readFileSync(anchorFile(corruptDir), 'utf8'), 'not json\n', 'corrupt anchors are not overwritten');
  assert.notEqual(beforeAnchors, 'not json\n');
  assert.equal(shrink.verify().ok, false);
  assert.equal(shrink.verify().anchors.valid, false);
  assert.throws(() => shrink.purgeBefore('2030-01-01T00:00:00.000Z'), /回放锚点文件已损坏/);
  assert.equal(readFileSync(replayPath, 'utf8'), beforeText, 'failed purge leaves the replay file untouched');
});

test('F8-06 replay verify API reports the anchor summary after a hub loads anchored replay data', async () => {
  const dataDir = freshDir();
  const writer = createReplay(dataDir, { maxBytes: 1400, now: () => ANCHOR_NOW });
  writer.begin('fall-living-room', 1, NOW);
  for (let t = 0; t < 9; t++) recordFrame(writer, t);
  writer.end();
  const anchorsBefore = readReplayAnchors(anchorFile(dataDir));
  assert.equal(anchorsBefore.valid, true);
  assert.ok(anchorsBefore.anchors.length >= 1);
  const hub = await createHub({ scene, plan, dataDir, port: 0, clock: false, stateEverySteps: 1, accounts: ACCOUNTS, now: () => NOW });
  try {
    const response = await fetch(`${hub.url}/api/replay/verify`, { headers: { authorization: 'Bearer care-token' } });
    assert.equal(response.status, 200);
    const parsed = ReplayVerifyResponseSchema.parse(await response.json());
    assert.equal(parsed.ok, true);
    assert.equal(parsed.anchors.count, anchorsBefore.anchors.length);
    assert.equal(parsed.anchors.valid, true);
    assert.equal(parsed.anchors.head, anchorsBefore.anchors.at(-1)?.hash);
    assert.equal(parsed.runs.length, 1);
    assert.equal(parsed.runs[0]?.hashed, parsed.runs[0]?.frames);
    assert.equal(parsed.runs[0]?.legacy, 0);
  } finally {
    await hub.close();
  }
});
