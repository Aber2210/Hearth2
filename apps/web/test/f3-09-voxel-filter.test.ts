// F3-09 Web 3D overlay requirement filter (WU-158): selecting one requirement restricts which 3D targets are
// judged/required and the required/met counters, while all requirement summaries stay available as options.
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  Plan, buildScene, makePlacement, type Furniture, type OpeningSpec, type Requirement, type RoomSpec, type Scene,
} from '@hearth/spec';
import { buildVoxelOverlay, describeVoxelRequirement } from '../src/recon/voxel.ts';

const ROOMS: RoomSpec[] = [
  { id: 'living', name: '客厅', kind: 'living', rect: [0, 0, 4.2, 3.6] },
  { id: 'bedroom', name: '卧室', kind: 'bedroom', rect: [4.2, 0, 3.2, 3.6] },
];
const OPENINGS: OpeningSpec[] = [
  { id: 'door-bed', kind: 'door', rooms: ['living', 'bedroom'], at: 1.8, widthM: 0.9, state: 'open' },
];
const BED: Furniture = {
  id: 'bed', name: '床', kind: 'bed', rect: [4.8, 0.6, 1.7, 2.0], heightM: 0.5, lieOn: true, rfDensity: 'low', color: '#e8dcc8',
};
const REQUIREMENTS: Requirement[] = [
  { id: 'living:fall', zoneId: 'living', capability: 'fall', minLevel: 2, weight: 1 },
  { id: 'bedroom:breathing', zoneId: 'bedroom', capability: 'breathing', minLevel: 2, weight: 1 },
];

function sceneOf(): Scene {
  return buildScene({ id: 'voxel-filter', name: '三维筛选测试', rooms: ROOMS, openings: OPENINGS, furniture: [BED], requirements: REQUIREMENTS });
}

function planOf(scene: Scene): Plan {
  return Plan.parse({
    schemaVersion: 1, sceneId: scene.id, seed: 0, placements: [
      makePlacement({ id: 'mat-living', techId: 'pressure-floor', mount: 'floor', pos: [2.1, 1.8], heightM: 0, region: [0, 0, 4.2, 3.6] }),
      makePlacement({ id: 'cap-bed', techId: 'capacitive', mount: 'furniture', pos: [5.65, 1.6], heightM: 0.5, furnitureId: 'bed' }),
    ], bom: [], totalCostCny: 0, requirements: [], overallScore: 0, privacy: { meanIntrusion: 0, violations: [] },
    modalityDiversity: 0, warnings: [], coverage: [], elapsedMs: 0,
  });
}

test('F3-09 the Web overlay filters required targets and counters by one requirement (WU-158)', () => {
  const scene = sceneOf();
  const plan = planOf(scene);
  const all = buildVoxelOverlay(scene, plan);
  assert.equal(all.stats.filterRequirementId, null);
  assert.deepEqual(buildVoxelOverlay(scene, plan, undefined, null), all, 'omitted filter equals explicit null');
  const fall = all.stats.requirements.find((item) => item.requirementId === 'living:fall');
  const breath = all.stats.requirements.find((item) => item.requirementId === 'bedroom:breathing');
  assert.ok(fall && breath);
  assert.ok(fall.targetCount > 10 && breath.targetCount > 5);
  assert.equal(fall.met, fall.targetCount);
  assert.equal(breath.met, breath.targetCount);
  assert.equal(all.stats.requiredTargets, fall.targetCount + breath.targetCount);
  assert.equal(all.stats.metTargets, all.stats.requiredTargets);

  const fallOverlay = buildVoxelOverlay(scene, plan, 0.5, 'living:fall');
  assert.equal(fallOverlay.stats.filterRequirementId, 'living:fall');
  assert.deepEqual(fallOverlay.stats.requirements, all.stats.requirements, 'all requirement summaries remain for the selector');
  assert.equal(fallOverlay.stats.targetCount, all.stats.targetCount);
  assert.equal(fallOverlay.stats.requiredTargets, fall.targetCount);
  assert.equal(fallOverlay.stats.metTargets, fall.met);
  const requiredFall = fallOverlay.targets.filter((target) => target.required);
  assert.equal(requiredFall.length, fall.targetCount);
  assert.ok(requiredFall.every((target) => target.field === 'down' && target.state === 'lying-floor' && target.met && target.level >= target.need));
  for (const target of fallOverlay.targets) {
    if (target.required) continue;
    assert.equal(target.level, 0);
    assert.equal(target.need, 0);
    assert.equal(target.met, false);
  }

  const breathOverlay = buildVoxelOverlay(scene, plan, 0.5, 'bedroom:breathing');
  assert.equal(breathOverlay.stats.filterRequirementId, 'bedroom:breathing');
  assert.equal(breathOverlay.stats.requiredTargets, breath.targetCount);
  assert.equal(breathOverlay.stats.metTargets, breath.met);
  assert.ok(breathOverlay.stats.requiredTargets < all.stats.requiredTargets);
  assert.ok(breathOverlay.targets.filter((target) => target.required)
    .every((target) => target.state === 'sitting' || target.state === 'lying-rest'));

  assert.equal(
    describeVoxelRequirement(scene, fall),
    `客厅 · 跌倒 ≥ 2（达标 100%，${fall.met}/${fall.targetCount}）`,
  );
  assert.equal(
    describeVoxelRequirement(scene, breath),
    `卧室 · 呼吸 ≥ 2（达标 100%，${breath.met}/${breath.targetCount}）`,
  );
  assert.equal(
    describeVoxelRequirement(scene, {
      requirementId: 'x', capability: 'fall', zoneId: 'attic', minLevel: 2, targetCount: 2, met: 1, ratio: 0.5, satisfaction: 0.2,
    }),
    'attic · 跌倒 ≥ 2（达标 50%，1/2）',
  );
});

test('F3-09 an unknown requirement filter judges no target and keeps summary options (WU-158)', () => {
  const scene = sceneOf();
  const plan = planOf(scene);
  const all = buildVoxelOverlay(scene, plan);
  const unknown = buildVoxelOverlay(scene, plan, 0.5, 'missing:req');
  assert.equal(unknown.stats.filterRequirementId, 'missing:req');
  assert.deepEqual(unknown.stats.requirements, all.stats.requirements);
  assert.equal(unknown.stats.targetCount, all.stats.targetCount);
  assert.equal(unknown.stats.requiredTargets, 0);
  assert.equal(unknown.stats.metTargets, 0);
  assert.ok(unknown.targets.every((target) => !target.required && target.level === 0 && target.need === 0 && !target.met));
  assert.equal(unknown.cells.length, all.cells.length);
  assert.throws(() => buildVoxelOverlay(scene, plan, 0, 'living:fall'), /cellM/);
});
