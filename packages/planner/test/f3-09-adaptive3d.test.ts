// F3-09 adaptive 3D deployment: build the voxel model of a home, score 3D body targets and greedily place sensors
// within budget, count, consent and privacy limits.
import assert from 'node:assert/strict';
import test from 'node:test';
import { getTech } from '@hearth/catalog';
import {
  buildContext, buildVolumeModel, buildVolumeTargets, privacyExposure,
} from '@hearth/physics';
import { planAdaptive3D } from '@hearth/planner';
import {
  Scene, buildScene, type Furniture, type OpeningSpec, type Requirement, type RoomSpec,
} from '@hearth/spec';

const ROOMS: RoomSpec[] = [
  { id: 'living', name: '客厅', kind: 'living', rect: [0, 0, 4.2, 3.6] },
  { id: 'bedroom', name: '卧室', kind: 'bedroom', rect: [4.2, 0, 3.2, 3.6] },
];

const OPENINGS: OpeningSpec[] = [
  { id: 'door-bedroom', kind: 'door', rooms: ['living', 'bedroom'], at: 1.8, widthM: 0.9, state: 'open' },
  { id: 'entry-living', kind: 'door', rooms: ['living'], side: 's', at: 1.2, widthM: 0.95, leafMaterial: 'metal' },
];

const FURNITURE: Furniture[] = [
  { id: 'bed', name: '床', kind: 'bed', rect: [4.8, 0.6, 1.7, 2.0], heightM: 0.5, lieOn: true, rfDensity: 'low', color: '#e8dcc8' },
  { id: 'sofa', name: '沙发', kind: 'sofa', rect: [0.4, 0.6, 0.9, 2.0], heightM: 0.85, lieOn: true, rfDensity: 'medium', color: '#4e7a8a' },
];

const DEFAULT_REQUIREMENTS: Requirement[] = [
  { id: 'living:fall', zoneId: 'living', capability: 'fall', minLevel: 2, weight: 1 },
  { id: 'bedroom:presence', zoneId: 'bedroom', capability: 'presence', minLevel: 2, weight: 1 },
];

function adaptiveHome(
  constraints: Partial<Scene['constraints']> = {}, requirements: Requirement[] = DEFAULT_REQUIREMENTS,
): Scene {
  return buildScene({
    id: 'adaptive-3d',
    name: '三维自适应测试',
    rooms: ROOMS,
    openings: OPENINGS,
    furniture: FURNITURE,
    powerPoints: [[0.3, 3.3], [5.8, 0.3]],
    entries: [[1.2, 3.6]],
    interference: [{ id: 'it-router', kind: 'wifi-ap', pos: [3.6, 0.4], radiusM: 10, strength: 0.5 }],
    requirements,
    constraints: {
      budgetCny: 600, forbiddenTechs: [], includeResearch: false, allowCameras: false, allowDrilling: true, maxSensors: 4,
      ...constraints,
    },
  });
}

test('F3-09 adaptive 3D deployment builds the voxel model, stays within limits and is deterministic', () => {
  const scene = adaptiveHome();
  const first = planAdaptive3D(scene, { cellM: 0.5 });
  const second = planAdaptive3D(scene, { cellM: 0.5 });
  assert.ok(first.placements.length > 0, 'selects at least one sensor');
  assert.ok(first.placements.length <= scene.constraints.maxSensors);
  assert.equal(first.steps.length, first.placements.length);
  assert.equal(first.totalCostCny, first.steps.reduce((s, x) => s + x.costCny, 0));
  assert.ok(first.totalCostCny <= (scene.constraints.budgetCny ?? Infinity));
  assert.equal(first.targetCount, buildVolumeTargets(buildContext(scene, 0.5), buildVolumeModel(scene, 0.5)).length);
  assert.ok(first.targetCount > 20);
  assert.ok(first.volume.wallVoxels > 0 && first.volume.furnitureVoxels > 0 && first.volume.airVoxels > 0);
  assert.equal(first.volume.totalVoxels, first.volume.cols * first.volume.rows * first.volume.layers);
  assert.equal(first.volume.cellM, 0.5);
  assert.ok(first.considered <= first.generated);
  assert.deepEqual(second.placements, first.placements);
  assert.deepEqual(second.steps, first.steps);
  assert.equal(second.objective, first.objective);

  let previous = 0;
  for (const step of first.steps) {
    assert.ok(step.gain > 0);
    assert.ok(step.objectiveAfter >= previous - 1e-9);
    assert.ok(step.objectiveAfter <= 1 + 1e-9);
    assert.ok(step.totalCostCny <= first.totalCostCny);
    previous = step.objectiveAfter;
  }
  assert.equal(first.steps.at(-1)?.objectiveAfter, first.objective);
  assert.ok(first.objective > 0);
  assert.ok(first.requirements.length >= 1);
  const totalWeight = first.requirements.reduce((s, r) => s + r.weight, 0);
  const weighted = first.requirements.reduce((s, r) => s + r.weight * r.satisfaction, 0) / totalWeight;
  assert.ok(Math.abs(weighted - first.objective) < 1e-9);
  for (const r of first.requirements) {
    assert.ok(r.targetCount > 0);
    assert.ok(r.ratio >= 0 && r.ratio <= 1);
    assert.ok(r.satisfaction >= 0 && r.satisfaction <= 1);
  }
  assert.ok(first.requirements.some((r) => r.ratio > 0 || r.satisfaction > 0));
});

test('F3-09 adaptive deployment honours sensor count, budget, forbidden techs, consent and privacy exposure', () => {
  const single = planAdaptive3D(adaptiveHome({ maxSensors: 1 }), { cellM: 0.5 });
  assert.ok(single.placements.length <= 1);

  const tiny = planAdaptive3D(adaptiveHome({ budgetCny: 20 }), { cellM: 0.5 });
  assert.equal(tiny.placements.length, 0);
  assert.equal(tiny.totalCostCny, 0);
  assert.equal(tiny.objective, 0);
  assert.ok(tiny.warnings.length > 0);

  const forbidden = new Set(['mmwave-fmcw', 'pressure-floor', 'bed-sensor']);
  const limited = planAdaptive3D(adaptiveHome({ forbiddenTechs: [...forbidden] }), { cellM: 0.5 });
  for (const p of limited.placements) {
    assert.ok(!forbidden.has(p.techId), `${p.techId} must stay forbidden`);
    const tech = getTech(p.techId);
    assert.ok(tech);
    assert.ok(tech.privacy.intrusion < 4, `${p.techId} needs consent and must not appear`);
  }
  assert.throws(() => planAdaptive3D(adaptiveHome(), { cellM: 0 }), /cellM/);
  assert.throws(() => planAdaptive3D(adaptiveHome(), { maxSensors: 1.5 }), /maxSensors/);
  assert.throws(() => planAdaptive3D(adaptiveHome(), { budgetCny: -1 }), /budgetCny/);
  assert.throws(() => planAdaptive3D(adaptiveHome(), { minGain: -1 }), /minGain/);

  const zoneScene = Scene.parse({
    ...adaptiveHome({ maxSensors: 3 }),
    privacyZones: [{
      id: 'pz-bed', name: '床侧隐私', maxIntrusion: 1,
      polygon: [[5.0, 0.8], [6.4, 0.8], [6.4, 2.6], [5.0, 2.6]],
    }],
  });
  const privateResult = planAdaptive3D(zoneScene, { cellM: 0.5 });
  assert.ok(privateResult.placements.length > 0, 'allowed low-intrusion sensors still deploy');
  assert.ok(privateResult.excludedExposure > 0, 'candidates seeing into the private bed area are excluded');
  const ctx = buildContext(zoneScene, 0.5);
  for (const p of privateResult.placements) {
    const tech = getTech(p.techId);
    assert.ok(tech);
    assert.deepEqual(privacyExposure(ctx, p, tech), [], `${p.id} must not reach beyond the privacy ceiling`);
  }
});
