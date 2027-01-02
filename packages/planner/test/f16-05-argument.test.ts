// F16-05: solution families, Top-N, Pareto frontier, six-dimension comparison, recommendation and sensitivity.
import test from 'node:test';
import assert from 'node:assert/strict';
import { getTech } from '@hearth/catalog';
import {
  FAMILIES, compareFamilies, dominates, familyEligibility, sensitivityReport, topPlansForFamily,
  isCameraTech, isImagingTech, isThroughWallTech,
} from '@hearth/planner';
import { benchmarkHome, type Scene } from '@hearth/spec';

const FAST = { coarseCellM: 1, fineCellM: 0.5 } as const;
const HOMES = ['H0', 'H1', 'H2'] as const;

function consented(scene: Scene): Scene {
  return { ...scene, constraints: { ...scene.constraints, allowCameras: true } };
}

test('F16-05 three representative homes yield Top-3 per family with hard constraints satisfied', () => {
  for (const id of HOMES) {
    const original = consented(benchmarkHome(id));
    const report = compareFamilies(original, { topN: 3, planOptions: FAST, includeModal: false, includeSensitivity: false });
    assert.equal(report.families.length, FAMILIES.length);
    for (const comparison of report.families) {
      assert.equal(comparison.status, 'ok', `${id} ${comparison.family}: ${comparison.reason ?? ''}`);
      assert.ok(comparison.plans.length >= 3, `${id} ${comparison.family} has ${comparison.plans.length} plans`);
      assert.equal(new Set(comparison.plans.map((p) => p.signature)).size, comparison.plans.length);
      for (const entry of comparison.plans) {
        assert.equal(entry.family, comparison.family);
        assert.ok(entry.plan.placements.length > 0);
        assert.ok(entry.plan.totalCostCny <= (original.constraints.budgetCny ?? Number.POSITIVE_INFINITY));
        assert.ok(entry.plan.placements.length <= original.constraints.maxSensors);
        assert.equal(entry.plan.privacy.violations.length, 0);
        for (const placement of entry.plan.placements) {
          const tech = getTech(placement.techId);
          assert.ok(tech);
          if (comparison.family === 'camera') assert.ok(isCameraTech(tech), `${placement.techId} is not a camera`);
          if (comparison.family === 'through-wall') assert.ok(isThroughWallTech(tech), `${placement.techId} is not through-wall`);
          if (comparison.family === 'no-imaging') assert.ok(!isImagingTech(tech), `${placement.techId} is imaging`);
          assert.ok(original.constraints.allowedTechs === undefined || original.constraints.allowedTechs.includes(tech.id));
        }
        for (const key of ['satisfaction', 'coverage', 'costCny', 'privacy', 'installComplexity', 'confidence'] as const) {
          assert.equal(typeof entry.sixDim[key], 'number');
        }
        assert.ok(entry.sixDim.satisfaction >= 0 && entry.sixDim.satisfaction <= 1);
        assert.ok(entry.sixDim.coverage >= 0 && entry.sixDim.coverage <= 1);
        assert.ok(entry.sixDim.privacy >= 0 && entry.sixDim.privacy <= 1);
        assert.ok(entry.sixDim.confidence >= 0 && entry.sixDim.confidence <= 1);
        assert.ok(entry.sixDim.installComplexity >= 0);
        assert.equal(entry.pareto, comparison.paretoIds.includes(entry.id));
        assert.ok(entry.reasons.length >= 3);
        assert.ok(Array.isArray(entry.vetoes));
      }
      assert.ok(comparison.paretoIds.length >= 1);
      for (const plan of comparison.plans) {
        const dominated = comparison.plans.some((other) => other.id !== plan.id && dominates(other.sixDim, plan.sixDim));
        assert.equal(plan.pareto, !dominated, `${plan.id} Pareto mismatch`);
      }
    }
    assert.ok(report.recommendedFamily);
    assert.ok(report.recommendedPlanId);
    const chosen = report.families.flatMap((family) => family.plans).find((plan) => plan.id === report.recommendedPlanId);
    assert.ok(chosen);
    assert.equal(chosen.vetoes.length, 0);
    assert.ok(report.reasoning.some((line) => line.includes('综合推荐')));
    assert.ok(report.reasoning.some((line) => line.includes('六维')));
  }
});

test('F16-05 camera family is skipped without consent; other families never use cameras', () => {
  const scene = benchmarkHome('H0');
  assert.equal(scene.constraints.allowCameras, false);
  const eligibility = familyEligibility(scene, 'camera');
  assert.equal(eligibility.eligible, false);
  assert.match(eligibility.reason ?? '', /未同意/);
  const cameraTop = topPlansForFamily(scene, 'camera', { topN: 3, planOptions: FAST });
  assert.equal(cameraTop.result.status, 'skipped');
  assert.equal(cameraTop.result.plans.length, 0);
  const report = compareFamilies(scene, { topN: 1, planOptions: FAST, includeModal: false, includeSensitivity: false });
  assert.equal(report.families.find((family) => family.family === 'camera')?.status, 'skipped');
  assert.ok(report.reasoning.some((line) => line.includes('跳过') && line.includes('未同意')));
  for (const family of ['fusion', 'no-imaging', 'through-wall'] as const) {
    for (const entry of report.families.find((item) => item.family === family)?.plans ?? []) {
      for (const placement of entry.plan.placements) {
        const tech = getTech(placement.techId);
        assert.ok(tech && !isCameraTech(tech), `${family} leaked a camera`);
        assert.ok(tech.privacy.intrusion < 4, `${family} leaked an intrusive sensor`);
      }
    }
  }
});

test('F16-05 report is reproducible and ±20% perturbations are explained', () => {
  const sceneH0 = consented(benchmarkHome('H0'));
  const first = compareFamilies(sceneH0, { topN: 3, planOptions: FAST, includeModal: false, includeSensitivity: false });
  const second = compareFamilies(sceneH0, { topN: 3, planOptions: FAST, includeModal: false, includeSensitivity: false });
  assert.deepEqual(first, second, 'same scene and seed must reproduce the same report');

  const sceneH1 = consented(benchmarkHome('H1'));
  const report = compareFamilies(sceneH1, { topN: 3, planOptions: FAST, includeModal: false, includeSensitivity: false });
  const sensitivity = sensitivityReport(sceneH1, report, { planOptions: FAST });
  assert.equal(sensitivity.family, report.recommendedFamily);
  assert.equal(sensitivity.cases.length, 4);
  assert.deepEqual(sensitivity.cases.map((item) => `${item.parameter}:${item.deltaPct}`), ['budget:-20', 'budget:20', 'range:-20', 'range:20']);
  for (const item of sensitivity.cases) {
    assert.equal(item.feasible, true);
    assert.ok(item.score >= 0 && item.score <= 1);
    assert.ok(item.costCny >= 0);
    assert.ok(item.placements > 0);
    assert.ok(item.note.includes('%'));
    assert.ok(item.note.length > 10);
  }
  assert.equal(typeof sensitivity.stable, 'boolean');
  assert.ok(sensitivity.conclusion.includes('±20%'));
  assert.ok(sensitivity.cases.every((item) => item.note.includes('方案')));

  const withSensitivity = compareFamilies(sceneH1, { topN: 1, planOptions: FAST, includeModal: false, includeSensitivity: true });
  assert.ok(withSensitivity.sensitivity);
  assert.equal(withSensitivity.sensitivity.cases.length, 4);
});
