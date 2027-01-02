// F3-07 runtime advisory history single-cycle removal (WU-192): the planner removes one cycle by newest-first
// index without touching baselines or open advisories, and the hub exposes an owner-only audited POST route.
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createRuntimeAdaptation, type RuntimeAdaptationThresholds } from '@hearth/planner';
import { RuntimeAdaptationResponseSchema, RuntimeHistoryRemoveResponseSchema } from '@hearth/protocol';
import type { Detection } from '@hearth/spec';
import type { AccountConfig } from '../src/auth.ts';
import { demoPlan, demoScene } from '../src/demo.ts';
import { readRuntimeSnapshotFile, runtimeSnapshotFile } from '../src/runtimePersist.ts';
import { createHubWithFixtureConsent as createHub } from './hubConsentFixture.ts';

const scene = demoScene();
const planResult = demoPlan(scene);
const ACCOUNTS: AccountConfig[] = [
  { id: 'owner', role: 'owner', token: 'owner-token' },
  { id: 'care', role: 'caregiver', token: 'care-token' },
  { id: 'guest', role: 'guest', token: 'guest-token' },
];
const auth = (token: string): Record<string, string> => ({
  authorization: `Bearer ${token}`, 'content-type': 'application/json',
});
const detection = (confidence: number): Detection => ({
  t: 0, sensorId: 'mmwave-fmcw-17', techId: 'mmwave-fmcw', kind: 'point', pos: [1.8, 4.6], heightM: 1,
  posture: 'standing', identity: 'unknown', confidence,
});
const many = (count: number, confidence: number): Detection[] => Array.from({ length: count }, () => detection(confidence));
const THRESHOLDS: Partial<RuntimeAdaptationThresholds> = {
  windowS: 100, baselineWindows: 3, degradeRatio: 0.2, minReports: 5, confirmWindows: 2, clearAfterS: 200,
};

/** Build a cleared history snapshot with two distinct cycles (newest at index 0). */
function twoCycleSnapshot(): Record<string, unknown> {
  const source = createRuntimeAdaptation(scene, planResult, THRESHOLDS);
  for (const t of [10, 110, 210, 310]) source.observe(many(6, 0.8), t);
  for (const t of [410, 510]) source.observe(many(6, 0.4), t);
  for (const t of [610, 710, 810]) source.observe(many(6, 0.8), t);
  const snap = JSON.parse(JSON.stringify(source.snapshot())) as { history?: Record<string, unknown>[] };
  const newest = snap.history?.[0];
  assert.ok(newest, 'baseline cycle produced one history entry');
  const raisedAt = newest.raisedAt as number;
  const clearedAt = newest.clearedAt as number;
  snap.history = [
    newest,
    { ...newest, raisedAt: raisedAt - 100, clearedAt: clearedAt - 100, clearedQuality: 0.81 },
  ];
  return snap as unknown as Record<string, unknown>;
}

test('F3-07 runtime removes one advisory history cycle by newest-first index (WU-192)', () => {
  const snapshot = twoCycleSnapshot();
  const runtime = createRuntimeAdaptation(scene, planResult, THRESHOLDS);
  assert.equal(runtime.restore(snapshot), true);
  const before = runtime.history();
  assert.equal(before.length, 2);
  assert.ok(before[0]!.raisedAt > before[1]!.raisedAt);
  const viewsBefore = runtime.views();
  const advisoriesBefore = runtime.advisories();

  assert.equal(runtime.removeHistory(-1), null);
  assert.equal(runtime.removeHistory(2), null);
  assert.equal(runtime.removeHistory(1.5), null);
  assert.equal(runtime.history().length, 2, 'invalid indices leave the history untouched');

  const removed = runtime.removeHistory(1);
  assert.ok(removed);
  assert.equal(removed.raisedAt, before[1]!.raisedAt);
  assert.equal(removed.clearedAt, before[1]!.clearedAt);
  assert.deepEqual(runtime.history().map((entry) => entry.raisedAt), [before[0]!.raisedAt]);
  removed.raisedAt = 1;
  assert.equal(runtime.history()[0]?.raisedAt, before[0]!.raisedAt, 'returned entries are copies');
  const snapAfterOne = JSON.parse(JSON.stringify(runtime.snapshot())) as { history?: { raisedAt: number }[] };
  assert.deepEqual(snapAfterOne.history?.map((entry) => entry.raisedAt), [before[0]!.raisedAt]);
  assert.deepEqual(runtime.views(), viewsBefore);
  assert.deepEqual(runtime.advisories(), advisoriesBefore);

  const newest = runtime.removeHistory(0);
  assert.equal(newest?.raisedAt, before[0]!.raisedAt);
  assert.deepEqual(runtime.history(), []);
  assert.equal(runtime.removeHistory(0), null);
  assert.deepEqual(runtime.views(), viewsBefore, 'learned baselines survive single removals');
  const snapAfterAll = JSON.parse(JSON.stringify(runtime.snapshot())) as { history?: unknown[] };
  assert.deepEqual(snapAfterAll.history, []);
});

test('F3-07 hub removes one runtime history cycle for owner with audit, validation and persistence (WU-192)', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'hearth-f3-07-history-remove-'));
  const snapshot = twoCycleSnapshot();
  const hub = await createHub({
    scene, plan: planResult, dataDir, port: 0, clock: false, accounts: ACCOUNTS, runtimeThresholds: THRESHOLDS,
    persistRuntimeAdaptation: true, purgeEveryMs: 0, notifications: { tickMs: 0 },
  });
  const remove = (token: string | undefined, body: unknown = { index: 0 }): Promise<Response> => fetch(
    `${hub.url}/api/runtime/adaptation/history/remove`,
    {
      method: 'POST',
      headers: { ...(token === undefined ? {} : auth(token)) },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    },
  );
  const history = async (token = 'owner-token') => {
    const response = await fetch(`${hub.url}/api/runtime/adaptation`, { headers: { authorization: `Bearer ${token}` } });
    assert.equal(response.status, 200);
    return RuntimeAdaptationResponseSchema.parse(await response.json());
  };
  try {
    assert.equal(hub.driver.restoreRuntimeSnapshot(snapshot), true);
    const before = await history('guest-token');
    assert.equal(before.history?.length, 2);
    const viewsBefore = hub.driver.runtimeViews();
    const advisoriesBefore = hub.driver.runtimeAdvisories();

    assert.equal((await remove(undefined)).status, 401);
    for (const token of ['care-token', 'guest-token']) {
      const refused = await remove(token);
      assert.equal(refused.status, 403);
      assert.equal(((await refused.json()) as { error: string }).error, 'forbidden');
    }
    const denied = hub.journal.read('audit').filter((line) =>
      line.kind === 'authz.denied' && line.data.path === '/api/runtime/adaptation/history/remove');
    assert.equal(denied.length, 2);
    assert.equal(denied[0]?.data.action, 'runtime.write');
    assert.equal((await history()).history?.length, 2, 'refused calls leave the history untouched');

    for (const bad of [{ index: -1 }, { index: 1.5 }, { index: '0' }, {}, '[0]', '{bad']) {
      const response = await remove('owner-token', bad);
      assert.equal(response.status, 400, `非法请求体应返回 400：${JSON.stringify(bad)}`);
      assert.equal(((await response.json()) as { error: string }).error, 'bad_request');
    }
    const missing = await remove('owner-token', { index: 5 });
    assert.equal(missing.status, 404);
    assert.equal(((await missing.json()) as { error: string }).error, 'no_such_history');

    const firstResponse = await remove('owner-token', { index: 1 });
    assert.equal(firstResponse.status, 200);
    assert.equal(firstResponse.headers.get('content-type'), 'application/json; charset=utf-8');
    const first = RuntimeHistoryRemoveResponseSchema.parse(await firstResponse.json());
    assert.equal(first.ok, true);
    assert.equal(first.removed.raisedAt, before.history![1]!.raisedAt);
    assert.equal(first.remaining, 1);
    assert.ok(first.at.length > 0);
    const removedAudit = hub.journal.read('audit').filter((line) => line.kind === 'runtime.history_removed');
    assert.equal(removedAudit.length, 1);
    assert.deepEqual(removedAudit[0]?.data, {
      index: 1, advisoryId: first.removed.id, zoneId: first.removed.zoneId, zoneName: first.removed.zoneName,
      raisedAt: first.removed.raisedAt, cleared: true, remaining: 1, by: 'owner', role: 'owner',
    });
    const afterOne = await history('care-token');
    assert.deepEqual(afterOne.history?.map((entry) => entry.raisedAt), [before.history![0]!.raisedAt]);
    assert.deepEqual(afterOne.zones, before.zones, 'learned zone views survive history removal');
    assert.deepEqual(afterOne.advisories, before.advisories);
    assert.deepEqual(hub.driver.runtimeViews(), viewsBefore);
    assert.deepEqual(hub.driver.runtimeAdvisories(), advisoriesBefore);
    const persisted = readRuntimeSnapshotFile(runtimeSnapshotFile(dataDir)) as { history?: { raisedAt: number }[] } | undefined;
    assert.deepEqual(persisted?.history?.map((entry) => entry.raisedAt), [before.history![0]!.raisedAt]);

    const second = RuntimeHistoryRemoveResponseSchema.parse(await (await remove('owner-token', { index: 0 })).json());
    assert.equal(second.removed.raisedAt, before.history![0]!.raisedAt);
    assert.equal(second.remaining, 0);
    assert.deepEqual((await history()).history, []);
    const persistedEmpty = readRuntimeSnapshotFile(runtimeSnapshotFile(dataDir)) as { history?: unknown[] } | undefined;
    assert.deepEqual(persistedEmpty?.history, []);
    const again = await remove('owner-token', { index: 0 });
    assert.equal(again.status, 404);
    assert.equal(hub.journal.read('audit').filter((line) => line.kind === 'runtime.history_removed').length, 2);
  } finally {
    await hub.close();
  }
});
