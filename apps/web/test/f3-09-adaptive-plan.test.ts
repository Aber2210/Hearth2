// F3-09 Web planner adaptive deployment helpers (WU-151): turn an Adaptive3DResult into a schema-valid Plan
// for giving/reporting/adoption, and summarise the voxel model behind it.
import assert from 'node:assert/strict';
import test from 'node:test';
import type { Adaptive3DResult } from '@hearth/planner';
import { oneBedroomScene, makePlacement } from '@hearth/spec';
import { adaptiveResultToPlan, describeAdaptiveVolume } from '../src/planner/adaptive.ts';

const volume = {
  cellM: 0.25, cols: 28, rows: 27, layers: 11, heightM: 2.7,
  totalVoxels: 28 * 27 * 11, wallVoxels: 100, furnitureVoxels: 50, airVoxels: 5000,
};

test('F3-09 adaptive 3D results convert into a schema-valid Plan with copied placements, BOM and requirements (WU-151)', () => {
  const scene = oneBedroomScene();
  const fall = scene.requirements.find((req) => req.capability === 'fall');
  assert.ok(fall);
  const result: Adaptive3DResult = {
    placements: [
      makePlacement({
        id: 'mat-1', techId: 'pressure-floor', mount: 'floor', pos: [2.1, 1.8], heightM: 0,
        region: [1.5, 1.2, 1.2, 1.2], costCny: 496,
      }),
      makePlacement({
        id: 'mmw-1', techId: 'mmwave-fmcw', mount: 'wall', pos: [0.2, 2], heightM: 2.3,
        yawDeg: 0, tiltDeg: 40, costCny: 990,
      }),
      makePlacement({
        id: 'door-1', techId: 'door-contact', mount: 'portal', pos: [1.2, 6.3], heightM: 1.2, costCny: 41,
      }),
    ],
    steps: [
      { placementId: 'mat-1', techId: 'pressure-floor', mount: 'floor', pos: [2.1, 1.8], costCny: 496, gain: 0.15, objectiveAfter: 0.15, totalCostCny: 496 },
      { placementId: 'mmw-1', techId: 'mmwave-fmcw', mount: 'wall', pos: [0.2, 2], costCny: 990, gain: 0.05, objectiveAfter: 0.2, totalCostCny: 1486 },
    ],
    totalCostCny: 1527,
    objective: 0.2,
    requirements: [{ requirementId: fall.id, capability: 'fall', zoneId: fall.zoneId, weight: fall.weight, targetCount: 10, ratio: 0.5, satisfaction: 0.25 }],
    targetCount: 120,
    generated: 12,
    considered: 8,
    excludedExposure: 2,
    warnings: ['测试警告'],
    volume,
    elapsedMs: 42,
  };
  const plan = adaptiveResultToPlan(scene, result);
  assert.equal(plan.sceneId, scene.id);
  assert.equal(plan.placements.length, 3);
  assert.deepEqual(plan.placements.map((p) => [p.id, p.techId, p.mount, p.pos]), [
    ['mat-1', 'pressure-floor', 'floor', [2.1, 1.8]],
    ['mmw-1', 'mmwave-fmcw', 'wall', [0.2, 2]],
    ['door-1', 'door-contact', 'portal', [1.2, 6.3]],
  ]);
  assert.equal(plan.totalCostCny, 1527);
  assert.equal(plan.overallScore, 0.2);
  assert.equal(plan.elapsedMs, 42);
  assert.deepEqual(plan.warnings, ['测试警告']);
  assert.deepEqual(plan.coverage, []);
  assert.equal(plan.modalityDiversity, 2);
  assert.ok(Math.abs(plan.privacy.meanIntrusion - 5 / 3) < 1e-9);
  assert.deepEqual(plan.privacy.violations, []);

  const matBom = plan.bom.find((line) => line.techId === 'pressure-floor');
  const mmwBom = plan.bom.find((line) => line.techId === 'mmwave-fmcw');
  const doorBom = plan.bom.find((line) => line.techId === 'door-contact');
  assert.ok(matBom && mmwBom && doorBom);
  assert.equal(matBom.qty, 1);
  assert.ok(Math.abs((matBom.areaM2 ?? 0) - 1.44) < 1e-9);
  assert.ok(Math.abs(matBom.unitCostCny - 446 / 1.44) < 1e-9);
  assert.equal(matBom.installCny, 50);
  assert.equal(mmwBom.qty, 1);
  assert.equal(mmwBom.unitCostCny, 950);
  assert.equal(mmwBom.installCny, 40);
  assert.equal(doorBom.qty, 1);
  assert.equal(doorBom.unitCostCny, 36);
  assert.equal(doorBom.installCny, 5);

  const score = plan.requirements[0];
  assert.ok(score);
  assert.equal(score.requirementId, fall.id);
  assert.equal(score.ratio, 0.5);
  assert.ok(Math.abs(score.meanLevel - 0.25 * fall.minLevel) < 1e-9);
  assert.deepEqual(score.sensors, ['mat-1', 'mmw-1'], 'sensors without the fall capability are excluded');

  // The converted plan is a deep copy: mutating the adaptive result leaves the Plan untouched.
  const first = result.placements[0];
  const firstReq = result.requirements[0];
  assert.ok(first && firstReq);
  first.pos[0] = 99;
  first.params = { mutated: true };
  first.region = [9, 9, 9, 9];
  firstReq.ratio = 0.99;
  result.warnings.push('later');
  assert.deepEqual(plan.placements[0]?.pos, [2.1, 1.8]);
  assert.deepEqual(plan.placements[0]?.params, {});
  assert.deepEqual(plan.placements[0]?.region, [1.5, 1.2, 1.2, 1.2]);
  assert.equal(plan.requirements[0]?.ratio, 0.5);
  assert.deepEqual(plan.warnings, ['测试警告']);

  const summary = describeAdaptiveVolume(result);
  assert.ok(summary.includes('28×27×11'));
  assert.ok(summary.includes('墙 100 / 家具 50 / 空气 5000'));
  assert.ok(summary.includes('生成 12 个候选、评估 8 个、排除隐私越界 2 个'));
  assert.ok(summary.includes('用时 42 毫秒'));
});

test('F3-09 an empty adaptive deployment converts to an empty but valid Plan (WU-151)', () => {
  const scene = oneBedroomScene();
  const empty: Adaptive3DResult = {
    placements: [], steps: [], totalCostCny: 0, objective: 0, requirements: [],
    targetCount: 30, generated: 0, considered: 0, excludedExposure: 0, warnings: [],
    volume: { ...volume, cols: 14, rows: 14, layers: 6, cellM: 0.5 }, elapsedMs: 0,
  };
  const plan = adaptiveResultToPlan(scene, empty);
  assert.deepEqual(plan.placements, []);
  assert.deepEqual(plan.bom, []);
  assert.deepEqual(plan.requirements, []);
  assert.equal(plan.totalCostCny, 0);
  assert.equal(plan.overallScore, 0);
  assert.deepEqual(plan.privacy, { meanIntrusion: 0, violations: [] });
  assert.equal(plan.modalityDiversity, 0);
  assert.deepEqual(plan.warnings, []);
  assert.deepEqual(plan.coverage, []);
  assert.ok(describeAdaptiveVolume(empty).includes('14×14×6'));
});
