// F3-07 runtime history clear (WU-157): clearing history is separate from learned baselines and open
// advisories; cleared history does not come back from later cycles or a restored snapshot.
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createRuntimeAdaptation, plan, type RuntimeAdaptationThresholds,
} from '@hearth/planner';
import { oneBedroomScene, requirementTemplate, type Detection, type Scene } from '@hearth/spec';

const demoScene = (): Scene => {
  const base = oneBedroomScene();
  return { ...base, requirements: requirementTemplate(base, 'both'), constraints: { ...base.constraints, budgetCny: 5000 } };
};
const report = (confidence: number): Detection => ({
  t: 0, sensorId: 'mmwave-fmcw-17', techId: 'mmwave-fmcw', kind: 'point', pos: [1.8, 4.6], heightM: 1,
  posture: 'standing', identity: 'unknown', confidence,
});
const many = (count: number, confidence: number): Detection[] => Array.from({ length: count }, () => report(confidence));

test('F3-07 clearHistory drops history only and keeps baselines, views and open advisories (WU-157)', () => {
  const scene = demoScene();
  const runtimePlan = plan(scene, { coarseCellM: 1, fineCellM: 0.5 }).plan;
  const thresholds: Partial<RuntimeAdaptationThresholds> = {
    windowS: 100, baselineWindows: 3, degradeRatio: 0.2, minReports: 5, confirmWindows: 2, clearAfterS: 200,
  };

  // Active advisory: history holds one open cycle; clearing removes it without touching the advice.
  const active = createRuntimeAdaptation(scene, runtimePlan, thresholds);
  for (let w = 0; w < 3; w++) active.observe(many(6, 0.8), w * 100 + 10);
  active.observe(many(6, 0.4), 310);
  active.observe(many(6, 0.4), 410);
  active.observe(many(6, 0.4), 510);
  assert.equal(active.advisories().length, 1);
  assert.equal(active.history().length, 1);
  assert.equal(active.history()[0]?.clearedAt, undefined);
  const viewsBefore = active.views();
  const advisoriesBefore = active.advisories();
  active.clearHistory();
  assert.deepEqual(active.history(), []);
  assert.deepEqual(active.snapshot().history, []);
  assert.deepEqual(active.views(), viewsBefore);
  assert.deepEqual(active.advisories(), advisoriesBefore);
  active.clearHistory();
  assert.deepEqual(active.history(), [], 'clearHistory is idempotent');
  // Recovery still clears the open advice, but no cleared history entry is resurrected.
  active.observe(many(6, 0.4), 610);
  active.observe(many(6, 0.8), 710);
  active.observe(many(6, 0.8), 810);
  active.observe(many(6, 0.8), 910);
  assert.equal(active.advisories().length, 0);
  assert.deepEqual(active.history(), []);

  // Closed cycle: history is cleared while learned views stay intact and a restored snapshot keeps it empty.
  const closed = createRuntimeAdaptation(scene, runtimePlan, thresholds);
  for (const t of [10, 110, 210, 310]) closed.observe(many(6, 0.8), t);
  for (const t of [410, 510]) closed.observe(many(6, 0.4), t);
  for (const t of [610, 710, 810]) closed.observe(many(6, 0.8), t);
  const cycles = closed.history();
  assert.equal(cycles.length, 1);
  assert.ok(cycles[0]?.clearedAt !== undefined);
  const closedViews = closed.views();
  closed.clearHistory();
  assert.deepEqual(closed.history(), []);
  assert.deepEqual(closed.views(), closedViews);
  const restored = createRuntimeAdaptation(scene, runtimePlan, thresholds);
  assert.equal(restored.restore(JSON.parse(JSON.stringify(closed.snapshot())) as unknown), true);
  assert.deepEqual(restored.history(), []);
  assert.deepEqual(restored.views(), closedViews);
  assert.ok(restored.views().some((zone) => zone.baseline !== undefined), 'learned baseline survives restore');
});
