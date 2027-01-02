// F8-06 回放（事件日志重建任意时刻，拖动查询 ≤ 200 ms）与 F8-07 查看审计（谁、何时、看了什么）。
import assert from 'node:assert/strict';
import { appendFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  NotifyPolicySchema, ReplayFrameResponseSchema, ReplayRunsResponseSchema, type HubMessage, type ReplayFrame,
} from '@hearth/protocol';
import { createReplay } from '../src/replay.ts';
import type { AccountConfig } from '../src/auth.ts';
import { demoPlan, demoScene } from '../src/demo.ts';
import { createHubWithFixtureConsent as createHub } from './hubConsentFixture.ts';
import { Client } from './client.ts';

const scene = demoScene();
const plan = demoPlan(scene);
const NOW = '2026-12-17T00:00:00.000Z';
const ACCOUNTS: AccountConfig[] = [
  { id: 'owner', role: 'owner', token: 'owner-token' },
  { id: 'caregiver', role: 'caregiver', token: 'care-token' },
  { id: 'guest', role: 'guest', token: 'guest-token' },
];
const freshDir = (): string => mkdtempSync(join(tmpdir(), 'hearth-f8-replay-'));
const auth = (token: string): Record<string, string> => ({ authorization: `Bearer ${token}` });

test('F8-06 the replay log keeps runs apart, returns the last frame at or before t, and survives reload', () => {
  const dir = freshDir();
  const log = createReplay(dir);
  const alert = {
    id: 'fall:1', type: 'fall' as const, severity: 'severe' as const, status: 'open' as const, recurrences: 0,
    raisedAt: 1, message: '疑似跌倒', evidence: ['规则'], modalities: ['rf'], suppressed: false,
  };
  const delivery = {
    at: NOW, alertId: 'fall:1', type: 'fall', severity: 'severe' as const, channelId: 'in-app', kind: 'in_app' as const,
    escalation: 0, outcome: 'suppressed' as const, reason: 'drill',
  };
  const notifyPolicy = NotifyPolicySchema.parse({});
  log.begin('fall-living-room', 1, NOW);
  for (const t of [0, 1, 2, 3]) {
    log.record({
      at: NOW, seq: t, t, mode: 'care', drill: { id: 'fall-living-room', seed: 1, elapsedS: t }, doors: [], tracks: [],
      ...(t >= 1 ? { alerts: [alert], deliveries: [delivery], notifyPolicy } : {}),
    });
  }
  log.end();
  log.begin('apnea-in-bed', 2, NOW);
  for (const t of [0, 1]) {
    log.record({ at: NOW, seq: 10 + t, t, mode: 'night', drill: { id: 'apnea-in-bed', seed: 2, elapsedS: t }, doors: ['door'], tracks: [] });
  }
  log.end();
  const runs = log.runs();
  assert.deepEqual(runs.map((r) => [r.runId, r.drillId, r.seed, r.durationS, r.frames]), [
    ['run-1', 'fall-living-room', 1, 3, 4],
    ['run-2', 'apnea-in-bed', 2, 1, 2],
  ]);
  assert.equal(log.at('run-1', 2.5)?.t, 2, 'last frame at or before the requested moment');
  assert.equal(log.at('run-1', 0.5)?.t, 0);
  assert.equal(log.at('run-1', -5)?.t, 0, 'before the first frame, the first frame');
  assert.equal(log.at('run-1', 99)?.t, 3);
  assert.equal(log.at('run-2', 0.1)?.mode, 'night');
  assert.equal(log.at('nope', 1), undefined);
  assert.deepEqual(log.at('run-1', 0.5)?.alerts, [], 'no alert before it was raised');
  assert.equal(log.at('run-1', 1.5)?.alerts[0]?.id, 'fall:1', 'frames keep the alert timeline at that moment');
  assert.deepEqual(log.at('run-1', 0.5)?.deliveries, [], 'no delivery before the alert');
  assert.deepEqual(
    log.at('run-1', 1.5)?.deliveries.map((item) => [item.alertId, item.channelId, item.outcome, item.reason]),
    [['fall:1', 'in-app', 'suppressed', 'drill']],
    'frames keep the notification deliveries recorded up to that moment',
  );
  assert.equal(log.at('run-1', 0.5)?.notifyPolicy, undefined, 'no policy snapshot before it was recorded');
  assert.deepEqual(log.at('run-1', 1.5)?.notifyPolicy, notifyPolicy, 'frames keep the notification policy snapshot');
  assert.equal(log.at('run-2', 0.5)?.notifyPolicy, undefined, 'frames recorded without a policy stay compatible');

  appendFileSync(join(dir, 'replay.jsonl'), 'not json\n{"runId":"run-1"}\n');
  const reloaded = createReplay(dir);
  assert.equal(reloaded.verify().ignoredLines, 2, 'bad JSON and schema-invalid lines are counted while reloading');
  assert.equal(reloaded.verify().ok, true);
  assert.deepEqual(reloaded.runs(), runs);
  assert.equal(reloaded.at('run-1', 2.5)?.seq, 2);
  assert.equal(reloaded.at('run-1', 2.5)?.alerts[0]?.id, 'fall:1', 'alert timeline survives reload');
  assert.equal(reloaded.at('run-1', 2.5)?.deliveries[0]?.alertId, 'fall:1', 'notification delivery snapshot survives reload');
  assert.deepEqual(reloaded.at('run-1', 2.5)?.notifyPolicy, notifyPolicy, 'notification policy snapshot survives reload');
  reloaded.begin('fall-living-room', 1, NOW);
  reloaded.record({ at: NOW, seq: 20, t: 0, mode: 'care', drill: { id: 'fall-living-room', seed: 1, elapsedS: 0 }, doors: [], tracks: [] });
  reloaded.end();
  assert.deepEqual(reloaded.runs().map((r) => r.runId), ['run-1', 'run-2', 'run-3'], 'new runs never reuse old ids');
});

test('F8-06 replay rebuilds recorded frames, answers drags fast, audits views, and persists across restart', async (t) => {
  const dataDir = freshDir();
  const hub = await createHub({ scene, plan, dataDir, port: 0, clock: false, stateEverySteps: 1, accounts: ACCOUNTS, now: () => NOW });
  let savedFrame: ReplayFrame | undefined;
  let savedLive: Extract<HubMessage, { type: 'state' }>['snapshot'] | undefined;
  try {
    const watcher = await Client.watch(hub.wsUrl, 'replay-watch', { token: 'care-token' });
    hub.startDrill('fall-living-room', 1);
    const start = await watcher.until((m) => m.type === 'state' && m.snapshot.drill?.id === 'fall-living-room' && m.snapshot.t === 0);
    assert.ok(start.type === 'state');
    hub.observeAlerts([{
      id: 'fall:replay', type: 'fall', severity: 'severe', phase: 'raised', t: 0.1,
      message: '回放告警时间线测试', evidence: ['测试依据'], modalities: ['rf'],
    }]);
    hub.tick(60);
    const last = await watcher.until((m) => m.type === 'state' && m.snapshot.t >= 6);
    assert.ok(last.type === 'state');
    const liveAtTwo = watcher.inbox.find((m): m is Extract<HubMessage, { type: 'state' }> =>
      m.type === 'state' && m.snapshot.t >= 2 && m.snapshot.t < 2.05);
    assert.ok(liveAtTwo, 'the stream carried a frame around two seconds');
    hub.stopDrill();
    watcher.drop();

    const runsResponse = await fetch(`${hub.url}/api/replay/runs`, { headers: auth('care-token') });
    assert.equal(runsResponse.status, 200);
    const runsParsed = ReplayRunsResponseSchema.parse(await runsResponse.json());
    assert.equal(runsParsed.runs.length, 1);
    const run = runsParsed.runs[0];
    assert.ok(run);
    assert.equal(run.drillId, 'fall-living-room');
    assert.equal(run.seed, 1);
    assert.equal(run.startedAt, NOW);
    assert.equal(run.endedAt, NOW);
    assert.ok(Math.abs(run.durationS - last.snapshot.t) < 1e-9);
    assert.equal(run.frames, 61, 'one frame at t=0 plus one per 0.1 s step');

    const fetchFrame = async (runId: string, at: number | undefined) => {
      const query = at === undefined ? `run=${encodeURIComponent(runId)}` : `run=${encodeURIComponent(runId)}&t=${at}`;
      return fetch(`${hub.url}/api/replay?${query}`, { headers: auth('care-token') });
    };

    const atTwo = await fetchFrame(run.runId, liveAtTwo.snapshot.t + 0.05);
    assert.equal(atTwo.status, 200);
    const parsedTwo = ReplayFrameResponseSchema.parse(await atTwo.json());
    assert.equal(parsedTwo.frame.t, liveAtTwo.snapshot.t, 'nearest recorded frame at or before the request');
    assert.ok(parsedTwo.actualT <= parsedTwo.requestedT);
    assert.deepEqual(
      {
        seq: parsedTwo.frame.seq, t: parsedTwo.frame.t, mode: parsedTwo.frame.mode, drill: parsedTwo.frame.drill,
        doors: parsedTwo.frame.doors, tracks: parsedTwo.frame.tracks,
      },
      liveAtTwo.snapshot,
      'the rebuilt frame equals what the live stream carried',
    );
    const zeroFrame = ReplayFrameResponseSchema.parse(await (await fetchFrame(run.runId, 0)).json());
    assert.deepEqual(zeroFrame.frame.alerts, [], 'the t=0 frame was recorded before the alert');
    assert.deepEqual(zeroFrame.frame.deliveries, [], 'the t=0 frame has no notification deliveries yet');
    assert.deepEqual(parsedTwo.frame.alerts.map((alert) => [alert.id, alert.status, alert.message]), [
      ['fall:replay', 'open', '回放告警时间线测试'],
    ], 'each frame carries the alert ledger at that moment');
    const replayDeliveries = parsedTwo.frame.deliveries.filter((item) => item.alertId === 'fall:replay');
    assert.ok(replayDeliveries.length >= 1, 'each frame carries the notification deliveries recorded up to that moment');
    assert.ok(replayDeliveries.every((item) => item.outcome === 'suppressed' && item.reason === 'drill'));
    assert.ok(replayDeliveries.some((item) => item.channelId === 'in-app'));
    assert.deepEqual(parsedTwo.frame.notifyPolicy, hub.notify.policy(), 'each frame carries the notification policy in force');
    assert.deepEqual(zeroFrame.frame.notifyPolicy, hub.notify.policy());
    savedFrame = parsedTwo.frame;
    savedLive = liveAtTwo.snapshot;

    const latestOmitted = await fetchFrame(run.runId, undefined);
    const parsedLatest = ReplayFrameResponseSchema.parse(await latestOmitted.json());
    assert.equal(parsedLatest.actualT, run.durationS, 't omitted returns the latest frame');
    assert.equal(parsedLatest.requestedT, run.durationS);
    const clampedHigh = ReplayFrameResponseSchema.parse(await (await fetchFrame(run.runId, 999)).json());
    assert.equal(clampedHigh.actualT, run.durationS);

    assert.equal((await fetch(`${hub.url}/api/replay`, { headers: auth('care-token') })).status, 400);
    assert.equal((await fetch(`${hub.url}/api/replay?run=${run.runId}&t=-1`, { headers: auth('care-token') })).status, 400);
    assert.equal((await fetch(`${hub.url}/api/replay?run=${run.runId}&t=abc`, { headers: auth('care-token') })).status, 400);
    assert.equal((await fetch(`${hub.url}/api/replay?run=run-404&t=1`, { headers: auth('care-token') })).status, 404);

    const timings: number[] = [];
    for (let i = 0; i < 15; i++) {
      const began = performance.now();
      const response = await fetchFrame(run.runId, (i / 15) * run.durationS);
      assert.equal(response.status, 200);
      await response.arrayBuffer();
      timings.push(performance.now() - began);
    }
    timings.sort((a, b) => a - b);
    const median = timings[Math.floor(timings.length / 2)] ?? Infinity;
    t.diagnostic(`replay drag lookup median ${median.toFixed(1)} ms (max ${(timings.at(-1) ?? 0).toFixed(1)} ms)`);
    assert.ok(median < 200, `median drag response ${median.toFixed(1)} ms should stay within 200 ms`);

    const guestFrame = await fetch(`${hub.url}/api/replay?run=${run.runId}&t=0`, { headers: auth('guest-token') });
    assert.equal(guestFrame.status, 200, 'guests may watch replay too');
    assert.equal((await fetch(`${hub.url}/api/replay?run=${run.runId}&t=0`)).status, 401);

    const viewed = hub.journal.read('audit').filter((line) => line.kind === 'replay.viewed');
    assert.ok(viewed.length >= 18, 'every viewed frame is audited (F8-07)');
    const guestView = viewed.find((line) => line.data.accountId === 'guest');
    assert.ok(guestView);
    assert.equal(guestView.data.role, 'guest');
    assert.equal(guestView.data.runId, run.runId);
    assert.equal(guestView.data.t, 0);
    assert.equal(guestView.data.transport, 'http');
    const firstView = viewed[0];
    assert.ok(firstView && firstView.data.accountId === 'caregiver' && firstView.data.role === 'caregiver');
    assert.equal(typeof firstView.data.t, 'number');
    assert.equal(hub.journal.verify('audit'), true);
    assert.equal(hub.journal.verify('alerts'), true);
  } finally {
    await hub.close();
  }

  assert.ok(savedFrame && savedLive);
  const restarted = await createHub({ scene, plan, dataDir, port: 0, clock: false, accounts: ACCOUNTS, now: () => NOW });
  try {
    const listed = ReplayRunsResponseSchema.parse(await (await fetch(`${restarted.url}/api/replay/runs`, { headers: auth('care-token') })).json());
    assert.equal(listed.runs.length, 1, 'the recorded run survives a hub restart');
    assert.equal(listed.runs[0]?.frames, 61);
    const again = ReplayFrameResponseSchema.parse(
      await (await fetch(`${restarted.url}/api/replay?run=${savedFrame.runId}&t=${savedFrame.t}`, { headers: auth('care-token') })).json(),
    );
    assert.deepEqual(again.frame, savedFrame, 'rebuilt frame after restart matches the original');

    restarted.startDrill('apnea-in-bed', 2);
    restarted.tick(5);
    restarted.stopDrill();
    const after = ReplayRunsResponseSchema.parse(await (await fetch(`${restarted.url}/api/replay/runs`, { headers: auth('care-token') })).json());
    assert.deepEqual(after.runs.map((run) => [run.runId, run.drillId, run.seed]), [
      ['run-1', 'fall-living-room', 1],
      ['run-2', 'apnea-in-bed', 2],
    ]);
    assert.ok((after.runs[1]?.frames ?? 0) >= 2);
  } finally {
    await restarted.close();
  }
});
