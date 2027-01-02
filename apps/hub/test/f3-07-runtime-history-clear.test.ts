// F3-07 runtime history clear API (WU-157): owner-only POST clears recorded history with an audit entry while
// learned zone views and open advisories stay; other roles are refused and reads still write no audit.
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createRuntimeAdaptation, type RuntimeAdaptationThresholds } from '@hearth/planner';
import { RuntimeAdaptationResponseSchema } from '@hearth/protocol';
import type { Detection } from '@hearth/spec';
import type { AccountConfig } from '../src/auth.ts';
import { demoPlan, demoScene } from '../src/demo.ts';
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

test('F3-07 owner clears runtime advisory history through the API without losing baselines (WU-157)', async () => {
  const thresholds: Partial<RuntimeAdaptationThresholds> = {
    windowS: 100, baselineWindows: 3, degradeRatio: 0.2, minReports: 5, confirmWindows: 2, clearAfterS: 200,
  };
  const source = createRuntimeAdaptation(scene, planResult, thresholds);
  for (const t of [10, 110, 210, 310]) source.observe(many(6, 0.8), t);
  for (const t of [410, 510]) source.observe(many(6, 0.4), t);
  for (const t of [610, 710, 810]) source.observe(many(6, 0.8), t);
  assert.equal(source.history().length, 1);
  assert.ok(source.history()[0]?.clearedAt !== undefined);

  const dataDir = mkdtempSync(join(tmpdir(), 'hearth-f3-07-history-clear-'));
  const hub = await createHub({
    scene, plan: planResult, dataDir, port: 0, clock: false, accounts: ACCOUNTS,
    runtimeThresholds: thresholds, purgeEveryMs: 0, notifications: { tickMs: 0 },
  });
  try {
    assert.equal(hub.driver.restoreRuntimeSnapshot(JSON.parse(JSON.stringify(source.snapshot())) as unknown), true);
    const before = await fetch(`${hub.url}/api/runtime/adaptation`, { headers: auth('guest-token') });
    assert.equal(before.status, 200);
    const beforeData = RuntimeAdaptationResponseSchema.parse(await before.json());
    assert.equal(beforeData.history?.length, 1);
    const viewsBefore = hub.driver.runtimeViews();
    const advisoriesBefore = hub.driver.runtimeAdvisories();
    assert.equal(advisoriesBefore.length, 0);

    assert.equal((await fetch(`${hub.url}/api/runtime/adaptation/history/clear`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}',
    })).status, 401);
    for (const token of ['care-token', 'guest-token']) {
      const refused = await fetch(`${hub.url}/api/runtime/adaptation/history/clear`, {
        method: 'POST', headers: auth(token), body: '{}',
      });
      assert.equal(refused.status, 403);
      assert.equal(((await refused.json()) as { error: string }).error, 'forbidden');
    }
    assert.equal(hub.driver.runtimeHistory().length, 1, 'denied calls do not clear history');
    assert.ok(hub.journal.read('audit').some((line) => line.kind === 'authz.denied' && line.data.action === 'runtime.write'));

    const auditBeforeClear = hub.journal.read('audit').length;
    const cleared = await fetch(`${hub.url}/api/runtime/adaptation/history/clear`, {
      method: 'POST', headers: auth('owner-token'), body: '{}',
    });
    assert.equal(cleared.status, 200);
    const clearedBody = (await cleared.json()) as { ok: boolean; at: string };
    assert.equal(clearedBody.ok, true);
    assert.ok(Number.isFinite(Date.parse(clearedBody.at)));
    assert.deepEqual(hub.driver.runtimeHistory(), []);
    assert.deepEqual(hub.driver.runtimeViews(), viewsBefore, 'learned views survive history clearing');
    assert.deepEqual(hub.driver.runtimeAdvisories(), advisoriesBefore);
    const auditAfterClear = hub.journal.read('audit');
    assert.equal(auditAfterClear.length, auditBeforeClear + 1);
    const clearAudit = auditAfterClear.at(-1);
    assert.equal(clearAudit?.kind, 'runtime.history_cleared');
    assert.equal(clearAudit?.data.by, 'owner');
    assert.equal(clearAudit?.data.role, 'owner');

    const after = await fetch(`${hub.url}/api/runtime/adaptation`, { headers: auth('care-token') });
    assert.equal(after.status, 200);
    const afterData = RuntimeAdaptationResponseSchema.parse(await after.json());
    assert.deepEqual(afterData.history, []);
    assert.deepEqual(afterData.zones, beforeData.zones);
    assert.deepEqual(afterData.advisories, beforeData.advisories);
    assert.equal(hub.journal.read('audit').length, auditBeforeClear + 1, 'reading the cleared view writes no audit');

    // Clearing an already empty history is still a valid owner action.
    const again = await fetch(`${hub.url}/api/runtime/adaptation/history/clear`, {
      method: 'POST', headers: auth('owner-token'), body: '{}',
    });
    assert.equal(again.status, 200);
    assert.equal(hub.journal.read('audit').filter((line) => line.kind === 'runtime.history_cleared').length, 2);
  } finally {
    await hub.close();
  }
});
