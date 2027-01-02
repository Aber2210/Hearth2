// F3-07 runtime adaptation snapshots (WU-135): a snapshot round-trips learned room baselines and open
// advisories through JSON, continues learning and raising advisories after restore, and rejects malformed or
// mismatched snapshots without touching the current state.
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  RUNTIME_HISTORY_LIMIT, RUNTIME_SNAPSHOT_VERSION, createRuntimeAdaptation, plan,
  type RuntimeAdaptationThresholds, type RuntimeAdvisory,
} from '@hearth/planner';
import { oneBedroomScene, requirementTemplate, type Detection, type Scene } from '@hearth/spec';

const demoScene = (): Scene => {
  const base = oneBedroomScene();
  return { ...base, requirements: requirementTemplate(base, 'both'), constraints: { ...base.constraints, budgetCny: 5000 } };
};

const report = (confidence: number, sensorId = 'mmwave-fmcw-17'): Detection => ({
  t: 0, sensorId, techId: 'mmwave-fmcw', kind: 'point', pos: [1.8, 4.6], heightM: 1, posture: 'standing', identity: 'unknown', confidence,
});

const many = (count: number, confidence: number): Detection[] =>
  Array.from({ length: count }, () => report(confidence));

const thresholds: Partial<RuntimeAdaptationThresholds> = {
  windowS: 100, baselineWindows: 2, degradeRatio: 0.2, minReports: 5, confirmWindows: 2, clearAfterS: 200,
};

test('F3-07 runtime snapshots round-trip learned baselines and continue raising advisories after restore (WU-135)', () => {
  const scene = demoScene();
  const runtimePlan = plan(scene, { coarseCellM: 1, fineCellM: 0.5 }).plan;
  const first = createRuntimeAdaptation(scene, runtimePlan, thresholds);
  first.observe(many(6, 0.8), 10);
  first.observe(many(6, 0.8), 110);
  first.observe(many(6, 0.8), 210);
  const snap = first.snapshot();
  assert.equal(snap.version, RUNTIME_SNAPSHOT_VERSION);
  assert.equal(snap.windowS, 100);
  assert.equal(snap.currentWin, 2);
  assert.deepEqual(snap.history, [], 'no advisory cycle yet');
  const living = snap.zones.find((zone) => zone.zoneId === 'living');
  assert.ok(living !== undefined);
  assert.ok(living.baseline !== undefined && Math.abs(living.baseline - 0.8) < 1e-9);
  assert.equal(living.baselineSamples.length, 2);
  assert.ok(living.baselineSamples.every((sample) => Math.abs(sample - 0.8) < 1e-9));
  assert.ok(living.sensor.some((tally) => tally.sensorId === 'mmwave-fmcw-17' && tally.reports === 6));

  const restored = createRuntimeAdaptation(scene, runtimePlan, thresholds);
  assert.equal(restored.restore(JSON.parse(JSON.stringify(snap)) as unknown), true);
  assert.deepEqual(restored.views(), first.views());
  assert.deepEqual(restored.history(), first.history());

  const firstEvents: RuntimeAdvisory[] = [];
  const restoredEvents: RuntimeAdvisory[] = [];
  for (const t of [310, 410, 510]) {
    firstEvents.push(...first.observe(many(6, 0.4), t));
    restoredEvents.push(...restored.observe(many(6, 0.4), t));
  }
  assert.equal(firstEvents.filter((event) => event.phase === 'raised').length, 1);
  assert.equal(restoredEvents.length, firstEvents.length);
  assert.deepEqual(restoredEvents, firstEvents, 'the restored runtime raises the same advisory as an uninterrupted one');
  assert.equal(restored.advisories().length, 1);
  assert.equal(restored.advisories()[0]?.id, 'zone-degraded:living');
  assert.deepEqual(restored.advisories(), first.advisories());
  assert.deepEqual(restored.views(), first.views());
  assert.equal(restored.history().length, 1);
  assert.equal(restored.history()[0]?.clearedAt, undefined, 'open cycle stays open in history');
  assert.equal(restored.history()[0]?.raisedAt, 510);
  assert.ok((restored.history()[0]?.suggestions.length ?? 0) >= 1);
  assert.deepEqual(restored.history(), first.history());
});

test('F3-07 restored open advisories clear after recovery and malformed snapshots are rejected untouched (WU-135)', () => {
  const scene = demoScene();
  const runtimePlan = plan(scene, { coarseCellM: 1, fineCellM: 0.5 }).plan;
  const source = createRuntimeAdaptation(scene, runtimePlan, thresholds);
  source.observe(many(6, 0.8), 10);
  source.observe(many(6, 0.8), 110);
  source.observe(many(6, 0.8), 210);
  for (const t of [310, 410, 510]) source.observe(many(6, 0.4), t);
  const raisedSnap = source.snapshot();
  assert.ok(raisedSnap.zones.some((zone) => zone.active?.id === 'zone-degraded:living'));
  assert.equal(raisedSnap.history?.length, 1);
  const openEntry = raisedSnap.history?.[0];
  assert.ok(openEntry);

  const restored = createRuntimeAdaptation(scene, runtimePlan, thresholds);
  assert.equal(restored.restore(JSON.parse(JSON.stringify(raisedSnap)) as unknown), true);
  assert.deepEqual(restored.advisories(), source.advisories());
  assert.equal(restored.advisories()[0]?.phase, 'raised');

  const before = JSON.stringify(restored.snapshot());
  const badInputs: unknown[] = [
    null, 42, 'snapshot', [], {}, { ...raisedSnap, version: RUNTIME_SNAPSHOT_VERSION + 1 },
    { ...raisedSnap, windowS: (thresholds.windowS ?? 0) + 1 },
    { ...raisedSnap, currentWin: -2 },
    { ...raisedSnap, currentWin: 1.5 },
    { ...raisedSnap, zones: raisedSnap.zones.slice(1) },
    { ...raisedSnap, zones: raisedSnap.zones.map((zone, index) => (index === 0 ? { ...zone, zoneId: 'other' } : zone)) },
    { ...raisedSnap, zones: raisedSnap.zones.map((zone, index) => (index === 0 ? { ...zone, baselineSamples: [0.8, Number.NaN] } : zone)) },
    {
      ...raisedSnap,
      zones: raisedSnap.zones.map((zone, index) => (index === 0
        ? { ...zone, sensor: [{ sensorId: 'mmwave-fmcw-17', reports: -1, confSum: 0 }] }
        : zone)),
    },
    {
      ...raisedSnap,
      zones: raisedSnap.zones.map((zone, index) => (index === 0
        ? { ...zone, active: { ...(zone.active ?? {}), phase: 'cleared' } }
        : zone)),
    },
    { ...raisedSnap, history: 'nope' },
    { ...raisedSnap, history: [{ ...openEntry, raisedAt: -1 }] },
    { ...raisedSnap, history: [{ ...openEntry, clearedAt: openEntry.raisedAt - 1 }] },
    { ...raisedSnap, history: [{ ...openEntry, suggestions: [{ kind: 'teleport' }] }] },
    { ...raisedSnap, history: Array.from({ length: RUNTIME_HISTORY_LIMIT + 1 }, () => openEntry) },
  ];
  badInputs.forEach((input, index) => {
    assert.equal(restored.restore(input), false, `rejects malformed snapshot #${index}`);
    assert.equal(JSON.stringify(restored.snapshot()), before, `snapshot #${index} leaves the state untouched`);
  });
  assert.equal(restored.views().find((zone) => zone.zoneId === 'living')?.status, 'degraded');

  const cleared: RuntimeAdvisory[] = [];
  for (const t of [610, 710, 810]) cleared.push(...restored.observe(many(6, 0.8), t));
  const clearEvent = cleared.find((event) => event.phase === 'cleared');
  assert.ok(clearEvent !== undefined);
  assert.equal(clearEvent.id, 'zone-degraded:living');
  assert.deepEqual(clearEvent.suggestions, []);
  assert.equal(restored.advisories().length, 0);
  const withHistory = restored.snapshot();
  assert.equal(withHistory.history?.length, 1);
  const clearedEntry = withHistory.history?.[0];
  assert.ok(clearedEntry);
  assert.equal(clearedEntry.clearedAt, clearEvent.t);
  assert.ok(clearedEntry.clearedQuality !== undefined && Math.abs(clearedEntry.clearedQuality - 0.8) < 1e-9);
  const fresh = createRuntimeAdaptation(scene, runtimePlan, thresholds);
  assert.equal(fresh.restore(JSON.parse(JSON.stringify(withHistory)) as unknown), true);
  assert.deepEqual(fresh.history(), restored.history());
  const legacy = JSON.parse(JSON.stringify(withHistory)) as Record<string, unknown>;
  delete legacy.history;
  const legacyTarget = createRuntimeAdaptation(scene, runtimePlan, thresholds);
  assert.equal(legacyTarget.restore(legacy), true, 'snapshots from before WU-150 still restore');
  assert.deepEqual(legacyTarget.history(), []);
  const guarded = createRuntimeAdaptation(scene, runtimePlan, thresholds);
  assert.equal(guarded.restore(JSON.parse(JSON.stringify(withHistory)) as unknown), true);
  const guardedBefore = JSON.stringify(guarded.snapshot());
  const badHistory: unknown[] = [
    { ...withHistory, history: [{ ...(withHistory.history?.[0] ?? {}), type: 'other' }] },
    { ...withHistory, history: [{ ...(withHistory.history?.[0] ?? {}), clearedAt: 0, raisedAt: 500 }] },
    { ...withHistory, history: [{ ...(withHistory.history?.[0] ?? {}), clearedQuality: 'high' }] },
  ];
  badHistory.forEach((input, index) => {
    assert.equal(guarded.restore(input), false, `rejects bad cleared history #${index}`);
    assert.equal(JSON.stringify(guarded.snapshot()), guardedBefore, `bad cleared history #${index} leaves state untouched`);
  });
  restored.reset();
  assert.ok(restored.views().every((zone) => zone.status === 'learning' && zone.baseline === undefined));
  assert.deepEqual(restored.history(), []);
});
