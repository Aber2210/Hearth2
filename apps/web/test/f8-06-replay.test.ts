// F8-06 回放辅助纯函数：时间钳制、时间标签、帧→快照转换与帧解析。
import assert from 'node:assert/strict';
import test from 'node:test';
import { NotifyPolicySchema, SnapshotSchema, type NotifyDelivery, type ReplayFrame, type ReplayVerifyResponse } from '@hearth/protocol';
import {
  clampReplayT, describeReplayVerify, formatReplayTime, parseReplayFrame, REPLAY_STEP_S, shownDeliveries, shownPolicy, toReplaySnapshot,
} from '../src/lib/replay.ts';

const frame: ReplayFrame = {
  at: '2026-12-17T00:00:06.000Z',
  runId: 'run-1',
  drillId: 'fall-living-room',
  seed: 1,
  seq: 30,
  t: 6,
  mode: 'care',
  drill: { id: 'fall-living-room', seed: 1, elapsedS: 6 },
  doors: ['door-living'],
  tracks: [],
  alerts: [],
  deliveries: [],
};

test('F8-06 replay helpers clamp scrubber time to the run and to the 0.1 s frame step', () => {
  assert.equal(REPLAY_STEP_S, 0.1);
  assert.equal(clampReplayT(2.34, 10), 2.3);
  assert.equal(clampReplayT(2.36, 10), 2.4);
  assert.equal(clampReplayT(-5, 10), 0);
  assert.equal(clampReplayT(12, 10), 10);
  assert.equal(clampReplayT(Number.NaN, 10), 0);
  assert.equal(clampReplayT(Number.POSITIVE_INFINITY, 10), 0);
  assert.equal(clampReplayT(5, Number.NaN), 0);
  assert.equal(clampReplayT(5, 0), 0);
});

test('F8-06 replay helpers format the timeline label in mm:ss.s', () => {
  assert.equal(formatReplayTime(0), '00:00.0');
  assert.equal(formatReplayTime(6), '00:06.0');
  assert.equal(formatReplayTime(6.04), '00:06.0');
  assert.equal(formatReplayTime(6.06), '00:06.1');
  assert.equal(formatReplayTime(60), '01:00.0');
  assert.equal(formatReplayTime(75.34), '01:15.3');
  assert.equal(formatReplayTime(-3), '00:00.0');
  assert.equal(formatReplayTime(Number.NaN), '00:00.0');
});

test('F8-06 a replay frame becomes a drawable snapshot and malformed frames are rejected', () => {
  const snapshot = toReplaySnapshot(frame);
  assert.equal(SnapshotSchema.safeParse(snapshot).success, true);
  assert.deepEqual(snapshot, {
    seq: 30, t: 6, mode: 'care', drill: { id: 'fall-living-room', seed: 1, elapsedS: 6 }, doors: ['door-living'], tracks: [],
  });
  assert.deepEqual(parseReplayFrame(JSON.stringify(frame)), frame);
  const legacy = JSON.parse(JSON.stringify(frame)) as Record<string, unknown>;
  delete legacy.alerts;
  delete legacy.deliveries;
  const parsedLegacy = parseReplayFrame(JSON.stringify(legacy));
  assert.deepEqual(parsedLegacy.alerts, [], 'older frames without alerts parse as empty');
  assert.deepEqual(parsedLegacy.deliveries, [], 'older frames without deliveries parse as empty');
  const alert = {
    id: 'fall:1', type: 'fall', severity: 'severe', status: 'open', recurrences: 0, raisedAt: 0.3,
    message: '疑似跌倒', evidence: ['规则'], modalities: ['rf'], suppressed: false,
  };
  const withAlert = parseReplayFrame(JSON.stringify({ ...frame, alerts: [alert] }));
  assert.deepEqual(withAlert.alerts, [alert]);
  assert.deepEqual(toReplaySnapshot(withAlert), toReplaySnapshot(frame), 'alert timeline does not change the 3D snapshot');
  const delivery: NotifyDelivery = {
    at: '2026-12-17T00:00:05.000Z', alertId: 'fall:1', type: 'fall', severity: 'severe', channelId: 'in-app',
    kind: 'in_app', escalation: 0, outcome: 'suppressed', reason: 'drill',
  };
  const withDelivery = parseReplayFrame(JSON.stringify({ ...frame, deliveries: [delivery] }));
  assert.deepEqual(withDelivery.deliveries, [delivery]);
  assert.deepEqual(shownDeliveries(null, [delivery]), [delivery], 'live mode shows the live delivery list');
  assert.deepEqual(shownDeliveries(withDelivery, []), [delivery], 'replay mode shows the frame snapshot instead');
  assert.deepEqual(shownDeliveries(withDelivery, [{ ...delivery, alertId: 'live-only' }]), [delivery]);
  const policy = NotifyPolicySchema.parse({});
  const withPolicy = parseReplayFrame(JSON.stringify({ ...frame, notifyPolicy: policy }));
  assert.deepEqual(withPolicy.notifyPolicy, policy);
  assert.equal(parseReplayFrame(JSON.stringify(frame)).notifyPolicy, undefined, 'older frames without a policy snapshot parse as undefined');
  const livePolicy = NotifyPolicySchema.parse({ quietHours: { enabled: true, start: '22:00', end: '07:00', utcOffsetMinutes: 0 } });
  assert.deepEqual(shownPolicy(null, livePolicy), livePolicy, 'live mode shows the live policy');
  assert.deepEqual(shownPolicy(withPolicy, livePolicy), policy, 'replay mode shows the frame policy snapshot instead');
  assert.equal(shownPolicy(parseReplayFrame(JSON.stringify(frame)), livePolicy), undefined, 'replay frames without a snapshot show none');
  assert.throws(() => parseReplayFrame('not json'));
  assert.throws(() => parseReplayFrame(JSON.stringify({ ...frame, t: -1 })));
  assert.throws(() => parseReplayFrame(JSON.stringify({ ...frame, mode: 'party' })));
});

test('F8-06 replay verify summary reports pass, anchors and legacy frames', () => {
  const noAnchors: ReplayVerifyResponse = {
    at: '2026-12-17T00:00:00.000Z', ok: true, anchors: { count: 0, valid: true },
    runs: [
      { runId: 'run-1', ok: true, frames: 12, hashed: 10, legacy: 2 },
      { runId: 'run-2', ok: true, frames: 5, hashed: 5, legacy: 0 },
    ],
  };
  assert.deepEqual(describeReplayVerify(noAnchors), {
    ok: true,
    text: '回放链校验通过：2 个回放，无重写锚点，旧格式无哈希帧 2 帧。',
  });
  const withAnchors: ReplayVerifyResponse = {
    at: '2026-12-17T00:00:00.000Z', ok: true,
    anchors: { count: 2, valid: true, head: 'a'.repeat(64) },
    runs: [{ runId: 'run-1', ok: true, frames: 4, hashed: 4, legacy: 0 }],
  };
  assert.deepEqual(describeReplayVerify(withAnchors), {
    ok: true,
    text: '回放链校验通过：1 个回放，重写锚点 2 条（链有效）。',
  });
  assert.deepEqual(describeReplayVerify({ ...withAnchors, ignoredLines: 3 }), {
    ok: true,
    text: '回放链校验通过：1 个回放，重写锚点 2 条（链有效）；已忽略 3 行无法解析或不合法记录（可能为截断/损坏）。',
  });
  assert.deepEqual(describeReplayVerify({ ...withAnchors, anchors: { ...withAnchors.anchors, hmac: true, signed: 2 } }), {
    ok: true,
    text: '回放链校验通过：1 个回放，重写锚点 2 条（链有效，HMAC 签名 2 条）。',
  });
  assert.deepEqual(describeReplayVerify({ ...withAnchors, anchors: { ...withAnchors.anchors, hmac: true, signed: 1 } }), {
    ok: true,
    text: '回放链校验通过：1 个回放，重写锚点 2 条（链有效，HMAC 签名 1 条）。',
  });
});

test('F8-06 replay verify summary explains broken runs and invalid anchors', () => {
  const brokenRuns: ReplayVerifyResponse = {
    at: '2026-12-17T00:00:00.000Z', ok: false,
    anchors: { count: 1, valid: true, head: 'b'.repeat(64) },
    runs: [
      { runId: 'run-1', ok: true, frames: 3, hashed: 3, legacy: 0 },
      { runId: 'run-2', ok: false, frames: 4, hashed: 1, legacy: 0, brokenAt: 2, reason: 'bad_hash' },
      { runId: 'run-3', ok: false, frames: 2, hashed: 0, legacy: 1, reason: 'missing_hash' },
    ],
  };
  assert.deepEqual(describeReplayVerify(brokenRuns), {
    ok: false,
    text: '回放链校验失败：2 个回放链异常（run-2:哈希不符@第3帧、run-3:缺少哈希）；重写锚点 1 条（链有效）。',
  });
  const brokenAnchors: ReplayVerifyResponse = {
    at: '2026-12-17T00:00:00.000Z', ok: false, anchors: { count: 1, valid: false }, runs: [],
  };
  assert.deepEqual(describeReplayVerify(brokenAnchors), {
    ok: false,
    text: '回放链校验失败：重写锚点链损坏。',
  });
  const generic: ReplayVerifyResponse = {
    at: '2026-12-17T00:00:00.000Z', ok: false, anchors: { count: 0, valid: true }, runs: [],
  };
  assert.deepEqual(describeReplayVerify(generic), {
    ok: false,
    text: '回放链校验失败：网关报告校验未通过。',
  });
  assert.deepEqual(describeReplayVerify({ ...brokenRuns, ignoredLines: 1 }), {
    ok: false,
    text: '回放链校验失败：2 个回放链异常（run-2:哈希不符@第3帧、run-3:缺少哈希）；重写锚点 1 条（链有效）；已忽略 1 行无法解析或不合法记录（可能为截断/损坏）。',
  });
});
