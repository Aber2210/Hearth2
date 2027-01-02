// F3-07 runtime adaptation visibility (WU-133): authenticated read-only API returns the same zone views
// as the driver's runtime adaptation, and planner advisories round-trip through the protocol schema.
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createRuntimeAdaptation, plan } from '@hearth/planner';
import { RuntimeAdaptationResponseSchema } from '@hearth/protocol';
import { oneBedroomScene, requirementTemplate, type Detection } from '@hearth/spec';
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
const auth = (token: string): Record<string, string> => ({ authorization: `Bearer ${token}` });
const detection = (confidence: number, sensorId = 'mmwave-fmcw-17'): Detection => ({
  t: 0, sensorId, techId: 'mmwave-fmcw', kind: 'point', pos: [1.8, 4.6], heightM: 1,
  posture: 'standing', identity: 'unknown', confidence,
});
const many = (count: number, confidence: number): Detection[] =>
  Array.from({ length: count }, () => detection(confidence));

test('F3-07 runtime adaptation API is authenticated read-only, matches the driver views and writes no audit (WU-133)', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'hearth-f3-07-api-'));
  const hub = await createHub({
    scene, plan: planResult, dataDir, port: 0, clock: false, accounts: ACCOUNTS,
  });
  try {
    const unauth = await fetch(`${hub.url}/api/runtime/adaptation`);
    assert.equal(unauth.status, 401);
    const auditBefore = hub.journal.read('audit').length;
    for (const token of ['care-token', 'guest-token']) {
      const response = await fetch(`${hub.url}/api/runtime/adaptation`, { headers: auth(token) });
      assert.equal(response.status, 200);
      const parsed = RuntimeAdaptationResponseSchema.parse(await response.json());
      assert.ok(Number.isFinite(Date.parse(parsed.at)));
      assert.equal(parsed.zones.length, scene.rooms.length, 'every room is listed with its current learning state');
      assert.ok(parsed.zones.every((zone) => zone.status === 'learning' && zone.baselineProgress === 0 && zone.reports === 0));
      assert.ok(parsed.zones.every((zone) => zone.baseline === undefined && zone.quality === undefined && zone.dropRatio === undefined));
      assert.deepEqual(parsed.advisories, []);
      assert.deepEqual(parsed.history, []);
    }
    assert.equal(hub.journal.read('audit').length, auditBefore, 'viewing runtime adaptation writes no audit entry');
    hub.startDrill('fall-living-room', 1);
    hub.tick(2);
    const during = RuntimeAdaptationResponseSchema.parse(
      await (await fetch(`${hub.url}/api/runtime/adaptation`, { headers: auth('care-token') })).json(),
    );
    assert.equal(during.zones.length, hub.driver.runtimeViews().length);
    assert.equal(during.zones.length, scene.rooms.length);
    assert.deepEqual(during.advisories, hub.driver.runtimeAdvisories());
    assert.deepEqual(during.history, hub.driver.runtimeHistory());
    assert.ok(during.zones.every((zone) => zone.status === 'learning'));
    hub.stopDrill();
    const after = RuntimeAdaptationResponseSchema.parse(
      await (await fetch(`${hub.url}/api/runtime/adaptation`, { headers: auth('guest-token') })).json(),
    );
    assert.equal(after.zones.length, scene.rooms.length);
    assert.deepEqual(after.advisories, []);
  } finally {
    await hub.close();
  }
});

test('F3-07 planner runtime advisories round-trip through the protocol response schema (WU-133)', () => {
  const base = oneBedroomScene();
  const synthetic = { ...base, requirements: requirementTemplate(base, 'both'), constraints: { ...base.constraints, budgetCny: 5000 } };
  const runtimePlan = plan(synthetic, { coarseCellM: 1, fineCellM: 0.5 }).plan;
  const runtime = createRuntimeAdaptation(synthetic, runtimePlan, {
    windowS: 100, baselineWindows: 3, degradeRatio: 0.2, minReports: 5, confirmWindows: 2, clearAfterS: 200,
  });
  const events = [];
  for (let w = 0; w < 3; w += 1) events.push(...runtime.observe(many(6, 0.8), w * 100 + 10));
  events.push(...runtime.observe(many(6, 0.4), 310));
  events.push(...runtime.observe(many(6, 0.4), 410));
  events.push(...runtime.observe(many(6, 0.4), 510));
  const raised = events.filter((event) => event.phase === 'raised');
  assert.equal(raised.length, 1);
  assert.equal(runtime.advisories().length, 1);
  const parsed = RuntimeAdaptationResponseSchema.parse({
    at: '2026-12-17T00:00:00.000Z', zones: runtime.views(), advisories: runtime.advisories(),
  });
  const advisory = parsed.advisories[0];
  assert.ok(advisory);
  assert.equal(advisory.id, 'zone-degraded:living');
  assert.equal(advisory.type, 'zone-degraded');
  assert.equal(advisory.phase, 'raised');
  assert.equal(advisory.zoneId, 'living');
  assert.equal(advisory.zoneName, '客厅');
  assert.ok(Math.abs(advisory.dropRatio - 0.5) < 1e-9);
  assert.ok(advisory.suggestions.length >= 1);
  assert.ok(advisory.suggestions.every((suggestion) => ['relocate', 'retune', 'add'].includes(suggestion.kind)));
  assert.ok(advisory.suggestions.some((suggestion) => suggestion.techId !== undefined && suggestion.pos !== undefined));
  const degraded = parsed.zones.find((zone) => zone.zoneId === 'living');
  assert.equal(degraded?.status, 'degraded');
  assert.equal(degraded?.baselineProgress, 3);
  assert.ok((degraded?.degradedWindows ?? 0) >= 2);
  const learning = parsed.zones.find((zone) => zone.zoneId !== 'living');
  assert.ok(learning !== undefined);
  assert.equal(learning.baseline, undefined);
  assert.equal(RuntimeAdaptationResponseSchema.safeParse({ at: parsed.at, zones: parsed.zones }).success, false, 'advisories are required');
  assert.equal(
    RuntimeAdaptationResponseSchema.safeParse({ ...parsed, advisories: [{ ...advisory, type: 'other' }] }).success,
    false,
    'unknown advisory types are rejected',
  );
});

test('F3-07 runtime API exposes raised and cleared advisory history from the restored snapshot (WU-150)', async () => {
  const thresholds = { windowS: 100, baselineWindows: 2, degradeRatio: 0.2, minReports: 5, confirmWindows: 2, clearAfterS: 200 };
  const source = createRuntimeAdaptation(scene, planResult, thresholds);
  for (const t of [10, 110, 210, 310]) source.observe(many(6, 0.8), t);
  for (const t of [410, 510]) source.observe(many(6, 0.4), t);
  for (const t of [610, 710, 810]) source.observe(many(6, 0.8), t);
  const sourceHistory = source.history();
  assert.equal(sourceHistory.length, 1);
  assert.equal(sourceHistory[0]?.raisedAt, 610);
  assert.equal(sourceHistory[0]?.clearedAt, 810);

  const dataDir = mkdtempSync(join(tmpdir(), 'hearth-f3-07-history-'));
  const hub = await createHub({ scene, plan: planResult, dataDir, port: 0, clock: false, accounts: ACCOUNTS, runtimeThresholds: thresholds });
  try {
    assert.equal(hub.driver.restoreRuntimeSnapshot(JSON.parse(JSON.stringify(source.snapshot())) as unknown), true);
    assert.deepEqual(hub.driver.runtimeHistory(), sourceHistory);
    const response = await fetch(`${hub.url}/api/runtime/adaptation`, { headers: auth('care-token') });
    assert.equal(response.status, 200);
    const parsed = RuntimeAdaptationResponseSchema.parse(await response.json());
    assert.deepEqual(parsed.history, hub.driver.runtimeHistory());
    const entry = parsed.history?.[0];
    assert.ok(entry);
    assert.equal(entry.id, 'zone-degraded:living');
    assert.equal(entry.zoneId, 'living');
    assert.equal(entry.zoneName, '客厅');
    assert.equal(entry.raisedAt, 610);
    assert.equal(entry.clearedAt, 810);
    assert.ok(entry.clearedQuality !== undefined && Math.abs(entry.clearedQuality - 0.8) < 1e-9);
    assert.ok(entry.suggestions.length >= 1, 'raise-time suggestions survive in history');
    assert.deepEqual(parsed.advisories, []);
    assert.equal(
      RuntimeAdaptationResponseSchema.safeParse({
        at: parsed.at, zones: parsed.zones, advisories: parsed.advisories,
        history: [{ ...entry, type: 'other' }],
      }).success,
      false,
      'unknown history types are rejected',
    );
  } finally {
    await hub.close();
  }
});
