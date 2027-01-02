// F3-07 runtime self-adaptation: per-room quality is learned from incoming report confidence, a sustained drop
// raises a zone-degraded advisory with actionable suggestions, recovers later, and new interference injected into
// a simulated home is caught within the window budget with a relocation suggestion computed on the live scene.
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DEFAULT_RUNTIME_THRESHOLDS, createRuntimeAdaptation, plan,
  type RuntimeAdaptationThresholds, type RuntimeAdvisory,
} from '@hearth/planner';
import { createSimulation } from '@hearth/sim';
import {
  Plan, oneBedroomScene, requirementTemplate,
  type Detection, type Plan as PlanType, type Scenario, type Scene,
} from '@hearth/spec';

const demoScene = (): Scene => {
  const base = oneBedroomScene();
  return { ...base, requirements: requirementTemplate(base, 'both'), constraints: { ...base.constraints, budgetCny: 5000 } };
};

const report = (confidence: number, sensorId = 'mmwave-fmcw-17', pos: [number, number] = [1.8, 4.6]): Detection => ({
  t: 0, sensorId, techId: 'mmwave-fmcw', kind: 'point', pos, heightM: 1, posture: 'standing', identity: 'unknown', confidence,
});

const many = (count: number, confidence: number): Detection[] =>
  Array.from({ length: count }, () => report(confidence));

test('F3-07 defaults and the worst-case detection delay stay inside 24 h', () => {
  assert.deepEqual(DEFAULT_RUNTIME_THRESHOLDS, {
    windowS: 3600, baselineWindows: 6, degradeRatio: 0.2, minReports: 20, confirmWindows: 2,
    clearAfterS: 3 * 3600, minGain: 0.05,
  });
  const worstCaseS = (DEFAULT_RUNTIME_THRESHOLDS.confirmWindows + 1) * DEFAULT_RUNTIME_THRESHOLDS.windowS;
  assert.ok(worstCaseS <= 24 * 3600, `worst case ${worstCaseS} s`);
});

test('F3-07 a room is learned over baseline windows, degraded after sustained drop, and cleared on recovery', () => {
  const scene = demoScene();
  const runtimePlan: PlanType = plan(scene, { coarseCellM: 1, fineCellM: 0.5 }).plan;
  const thresholds: Partial<RuntimeAdaptationThresholds> = {
    windowS: 100, baselineWindows: 3, degradeRatio: 0.2, minReports: 5, confirmWindows: 2, clearAfterS: 200,
  };
  const rt = createRuntimeAdaptation(scene, runtimePlan, thresholds);
  const events: RuntimeAdvisory[] = [];
  // Windows 0-2 at confidence 0.8 build the living-room baseline; other rooms are never seen.
  // Call at t = w*100+10 closes window w-1 and fills window w.
  for (let w = 0; w < 3; w++) events.push(...rt.observe(many(6, 0.8), w * 100 + 10));
  // This fills window 3 (confidence 0.4) and closes window 2, forming the baseline.
  events.push(...rt.observe(many(6, 0.4), 310));
  const learned = rt.views();
  const living = learned.find((v) => v.zoneId === 'living');
  assert.equal(living?.zoneName, '客厅');
  assert.equal(living?.status, 'ok');
  assert.ok(Math.abs((living?.baseline ?? 0) - 0.8) < 1e-9);
  assert.equal(living?.baselineProgress, 3);
  assert.equal(learned.find((v) => v.zoneId === 'bedroom')?.status, 'learning');
  assert.equal(learned.find((v) => v.zoneId === 'bedroom')?.baselineProgress, 0);
  assert.deepEqual(events.slice(), []);

  // Window 3 drops to 0.4 (-50%): after it closes it is only a suspect; window 4 confirms and raises.
  events.push(...rt.observe(many(6, 0.4), 410));
  assert.deepEqual(events.slice(), [], 'one degraded window is not enough');
  assert.equal(rt.views().find((v) => v.zoneId === 'living')?.degradedWindows, 1);
  events.push(...rt.observe(many(6, 0.4), 510));
  const raised = events.filter((e) => e.phase === 'raised');
  assert.equal(raised.length, 1);
  const advisory = raised[0];
  assert.equal(advisory?.id, 'zone-degraded:living');
  assert.equal(advisory?.type, 'zone-degraded');
  assert.equal(advisory?.zoneId, 'living');
  assert.equal(advisory?.zoneName, '客厅');
  assert.ok(Math.abs((advisory?.baseline ?? 0) - 0.8) < 1e-9);
  assert.ok(Math.abs((advisory?.quality ?? 0) - 0.4) < 1e-9);
  assert.ok(Math.abs((advisory?.dropRatio ?? 0) - 0.5) < 1e-9);
  assert.equal(advisory?.reports, 6);
  assert.ok((advisory?.t ?? 0) === 510, `decided when window 4 closed at ${advisory?.t}`);
  assert.ok((advisory?.suggestions.length ?? 0) >= 1, 'every advisory carries at least one suggestion');
  for (const s of advisory?.suggestions ?? []) {
    assert.equal(s.zoneId, 'living');
    assert.equal(s.zoneName, '客厅');
    assert.ok(['relocate', 'retune', 'add'].includes(s.kind));
    assert.ok(s.reason.includes('客厅') && s.reason.includes('下降 50%'));
    assert.ok(Number.isFinite(s.fromQ) && Number.isFinite(s.toQ));
    if (s.kind === 'relocate' || s.kind === 'add') {
      assert.ok(s.techId !== undefined && s.pos !== undefined && s.mount !== undefined, s.kind);
      assert.ok((s.toQ ?? 0) > (s.fromQ ?? 0), `${s.kind} promises a gain`);
    }
  }
  const degraded = rt.views().find((v) => v.zoneId === 'living');
  assert.equal(degraded?.status, 'degraded');
  assert.equal(degraded?.degradedWindows, 2);
  assert.equal(rt.advisories().length, 1);
  // A window that is still degraded keeps the same advisory open, with no duplicate event.
  assert.deepEqual(rt.observe(many(6, 0.4), 610), []);
  assert.equal(rt.advisories().length, 1);
  assert.equal(rt.views().find((v) => v.zoneId === 'living')?.degradedWindows, 3);

  // Back to 0.8 from window 7 on: clearAfterS = 200 s is reached once window 8 closes at t = 910.
  assert.deepEqual(rt.observe(many(6, 0.8), 710), []);
  assert.deepEqual(rt.observe(many(6, 0.8), 810), []);
  assert.equal(rt.views().find((v) => v.zoneId === 'living')?.status, 'degraded');
  const closed = rt.observe(many(6, 0.8), 910);
  assert.equal(closed.length, 1);
  assert.equal(closed[0]?.phase, 'cleared');
  assert.equal(closed[0]?.id, 'zone-degraded:living');
  assert.deepEqual(closed[0]?.suggestions, []);
  assert.equal(rt.advisories().length, 0);
  assert.equal(rt.views().find((v) => v.zoneId === 'living')?.status, 'ok');

  const cycles = rt.history();
  assert.equal(cycles.length, 1);
  const cycle = cycles[0];
  assert.ok(cycle);
  assert.equal(cycle.id, 'zone-degraded:living');
  assert.equal(cycle.type, 'zone-degraded');
  assert.equal(cycle.zoneId, 'living');
  assert.equal(cycle.zoneName, '客厅');
  assert.equal(cycle.raisedAt, 510);
  assert.equal(cycle.clearedAt, 910);
  assert.ok(Math.abs(cycle.baseline - 0.8) < 1e-9);
  assert.ok(Math.abs(cycle.quality - 0.4) < 1e-9);
  assert.ok(Math.abs(cycle.dropRatio - 0.5) < 1e-9);
  assert.equal(cycle.reports, 6);
  assert.ok(cycle.clearedQuality !== undefined && Math.abs(cycle.clearedQuality - 0.8) < 1e-9);
  assert.ok(cycle.suggestions.length >= 1, 'history keeps the raise-time suggestions');
  cycle.clearedAt = 1;
  cycle.suggestions.length = 0;
  const again = rt.history()[0];
  assert.equal(again?.clearedAt, 910, 'callers cannot mutate the runtime history');
  assert.ok((again?.suggestions.length ?? 0) >= 1);

  // Rooms with too few reports are insufficient, never judged, and never degrade.
  const sparse = createRuntimeAdaptation(scene, runtimePlan, thresholds);
  for (let w = 0; w < 3; w++) sparse.observe(many(6, 0.8), w * 100 + 10);
  assert.deepEqual(sparse.observe(many(2, 0.2), 310), []);
  sparse.observe([], 410);
  const thin = sparse.views().find((v) => v.zoneId === 'living');
  assert.equal(thin?.status, 'insufficient');
  assert.equal(thin?.quality, undefined);
  assert.equal(thin?.degradedWindows, 0);

  // Reset forgets baseline and open advisories.
  rt.reset();
  assert.ok(rt.views().every((v) => v.status === 'learning' && v.baseline === undefined && v.baselineProgress === 0));
  assert.deepEqual(rt.advisories(), []);
  assert.deepEqual(rt.history(), [], 'reset also forgets the advisory history');
});

test('F3-07 new interference injected into a simulated home is detected in the window budget with a relocation suggestion', () => {
  const base = oneBedroomScene();
  const scene: Scene = {
    ...base,
    interference: [
      ...base.interference,
      // Off at first; a scenario event switches the new heater on at 40 s.
      { id: 'it-new-heater', kind: 'heater', pos: [0.35, 4.6], radiusM: 1.5, strength: 0 },
    ],
  };
  const runtimePlan = Plan.parse({
    schemaVersion: 1, sceneId: scene.id, seed: 0, totalCostCny: 0, overallScore: 0, elapsedMs: 0,
    privacy: { meanIntrusion: 2, violations: [] }, modalityDiversity: 1, bom: [], requirements: [], warnings: [],
    coverage: [],
    placements: [{
      id: 'thermal-living', techId: 'thermal-ir', mount: 'wall', pos: [0.15, 4.6], heightM: 2.2,
      yawDeg: 0, tiltDeg: 35, costCny: 0, roomId: 'living',
    }],
  });
  const scenario: Scenario = {
    schemaVersion: 1, id: 'runtime-injection', name: '注入新增干扰', description: '新增取暖器在 40 s 开启',
    mode: 'care', durationS: 75,
    actors: [{
      id: 'a1', name: '住户', color: '#4fc3f7', kind: 'human', heightM: 1.7, residentId: 'r1',
      start: [1.8, 4.6], startPosture: 'standing', segments: [{ durationS: 75, fall: false }],
    }],
    events: [{ atS: 40, kind: 'interference', interferenceId: 'it-new-heater', strength: 1 }],
  };
  const thresholds: Partial<RuntimeAdaptationThresholds> = {
    windowS: 10, baselineWindows: 3, degradeRatio: 0.2, minReports: 5, confirmWindows: 2, clearAfterS: 30,
  };
  const sim = createSimulation(scene, runtimePlan, scenario, 1, { loop: false });
  const rt = createRuntimeAdaptation(scene, runtimePlan, thresholds);
  const events: RuntimeAdvisory[] = [];
  while (!sim.finished) {
    const frame = sim.step();
    events.push(...rt.observe(frame.detections, frame.t, sim.scene));
  }
  const raised = events.filter((e) => e.phase === 'raised');
  assert.equal(raised.length, 1, `expected one advisory, got ${JSON.stringify(raised)}`);
  const advisory = raised[0]!;
  assert.equal(advisory.zoneId, 'living');
  assert.equal(advisory.zoneName, '客厅');
  assert.ok(advisory.baseline > 0.5, `baseline ${advisory.baseline}`);
  assert.ok(advisory.quality < advisory.baseline * 0.8, `quality ${advisory.quality} vs baseline ${advisory.baseline}`);
  assert.ok(advisory.dropRatio > 0.2, `drop ${advisory.dropRatio}`);
  assert.equal(advisory.reports >= 5, true);
  const budgetS = (thresholds.confirmWindows! + 1) * thresholds.windowS!;
  assert.ok(advisory.t >= 40 && advisory.t - 40 <= budgetS, `detected at ${advisory.t}, injection at 40 s, budget ${budgetS} s`);
  const moved = advisory.suggestions.filter((s) => s.kind === 'relocate');
  assert.ok(moved.length >= 1, `expected a relocation suggestion, got ${JSON.stringify(advisory.suggestions)}`);
  const suggestion = moved[0]!;
  assert.equal(suggestion.placementId, 'thermal-living');
  assert.equal(suggestion.techId, 'thermal-ir');
  assert.ok(suggestion.pos !== undefined && Math.hypot(suggestion.pos[0] - 0.15, suggestion.pos[1] - 4.6) > 0.25);
  assert.ok(suggestion.toQ > suggestion.fromQ + 0.05, `gain ${suggestion.fromQ} -> ${suggestion.toQ}`);
  assert.ok(suggestion.reason.includes('移位至') && suggestion.reason.includes('客厅'));
  const view = rt.views().find((v) => v.zoneId === 'living');
  assert.equal(view?.status, 'degraded');
  assert.ok(view?.baseline !== undefined && view.baseline > 0.5);
});
