// F3-09 Web 3D overlay combined requirement filter (WU-201): an array of requirement ids judges targets by
// the union of the requested requirements, takes the max level/need among them and exports the id list.
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  Plan, buildScene, makePlacement, type Furniture, type OpeningSpec, type Requirement, type RoomSpec, type Scene,
} from '@hearth/spec';
import {
  buildVoxelOverlay, normalizeVoxelRequirementIds, type VoxelOverlay, type VoxelOverlayTarget,
} from '../src/recon/voxel.ts';
import { buildVoxelExport, serializeVoxelOverlay, voxelExportFileName } from '../src/recon/voxelExport.ts';

const FALL = 'living:fall';
const PRESENCE = 'living:presence';
const BREATH = 'bedroom:breathing';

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
  { id: FALL, zoneId: 'living', capability: 'fall', minLevel: 2, weight: 1 },
  { id: PRESENCE, zoneId: 'living', capability: 'presence', minLevel: 2, weight: 1 },
  { id: BREATH, zoneId: 'bedroom', capability: 'breathing', minLevel: 2, weight: 1 },
];

function sceneOf(): Scene {
  return buildScene({ id: 'voxel-combo', name: '三维组合筛选测试', rooms: ROOMS, openings: OPENINGS, furniture: [BED], requirements: REQUIREMENTS });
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

test('F3-09 the Web overlay combines requested requirements by union with max level/need (WU-201)', () => {
  const scene = sceneOf();
  const plan = planOf(scene);
  const all = buildVoxelOverlay(scene, plan);
  assert.equal(all.stats.filterRequirementId, null);
  assert.deepEqual(all.stats.filterRequirementIds, []);
  assert.deepEqual(normalizeVoxelRequirementIds(null), []);
  assert.deepEqual(normalizeVoxelRequirementIds(undefined), []);
  assert.deepEqual(normalizeVoxelRequirementIds(FALL), [FALL]);
  assert.deepEqual(normalizeVoxelRequirementIds([BREATH, FALL, BREATH]), [BREATH, FALL]);
  assert.deepEqual(normalizeVoxelRequirementIds([]), []);

  const singleFall = buildVoxelOverlay(scene, plan, 0.5, FALL);
  const singlePresence = buildVoxelOverlay(scene, plan, 0.5, PRESENCE);
  const singleBreath = buildVoxelOverlay(scene, plan, 0.5, BREATH);
  const singles: ReadonlyArray<readonly [string, VoxelOverlay]> = [
    [FALL, singleFall], [PRESENCE, singlePresence], [BREATH, singleBreath],
  ];
  for (const [id, single] of singles) {
    assert.equal(single.stats.filterRequirementId, id);
    assert.deepEqual(single.stats.filterRequirementIds, [id]);
    assert.ok(single.stats.requiredTargets > 0, `single requirement ${id} should require some targets`);
  }

  const checkCombo = (ids: readonly string[]): VoxelOverlay => {
    const combo = buildVoxelOverlay(scene, plan, 0.5, ids);
    assert.equal(combo.stats.filterRequirementId, null, 'array filters leave the legacy single-id field null');
    const requested = normalizeVoxelRequirementIds(ids);
    assert.deepEqual(combo.stats.filterRequirementIds, requested);
    const active = singles.filter(([id]) => requested.includes(id)).map(([, overlay]) => overlay);
    const label = ids.join('+');
    for (const [index, target] of combo.targets.entries()) {
      const judging = active
        .map((overlay) => overlay.targets[index])
        .filter((row): row is VoxelOverlayTarget => row !== undefined && row.required);
      const required = judging.length > 0;
      const level = judging.reduce((max, row) => Math.max(max, row.level), 0);
      const need = judging.reduce((max, row) => Math.max(max, row.need), 0);
      const met = required && judging.every((row) => row.met);
      assert.equal(target.required, required, `required mismatch at #${index} for ${label}`);
      assert.equal(target.level, level, `level mismatch at #${index} for ${label}`);
      assert.equal(target.need, need, `need mismatch at #${index} for ${label}`);
      assert.equal(target.met, met, `met mismatch at #${index} for ${label}`);
    }
    assert.equal(combo.stats.targetCount, all.stats.targetCount);
    assert.equal(combo.stats.requiredTargets, combo.targets.filter((target) => target.required).length);
    assert.equal(combo.stats.metTargets, combo.targets.filter((target) => target.met).length);
    return combo;
  };

  const both = checkCombo([FALL, PRESENCE]);
  const reversed = checkCombo([PRESENCE, FALL]);
  assert.deepEqual(both.targets, reversed.targets, 'request order does not change targets');
  assert.deepEqual(both.stats.filterRequirementIds, [FALL, PRESENCE]);
  assert.deepEqual(reversed.stats.filterRequirementIds, [PRESENCE, FALL]);
  const expectedUnion = all.targets
    .filter((_, index) => singleFall.targets[index]?.required === true || singlePresence.targets[index]?.required === true)
    .length;
  assert.equal(both.stats.requiredTargets, expectedUnion);
  assert.ok(both.stats.requiredTargets >= Math.max(singleFall.stats.requiredTargets, singlePresence.stats.requiredTargets));

  checkCombo([FALL, BREATH]);
  const every = checkCombo([FALL, PRESENCE, BREATH]);
  assert.deepEqual(every.targets, all.targets, 'combining every requirement equals the unfiltered overlay');
  assert.equal(every.stats.requiredTargets, all.stats.requiredTargets);
  assert.equal(every.stats.metTargets, all.stats.metTargets);

  const dedup = checkCombo([FALL, FALL]);
  assert.deepEqual(dedup.targets, singleFall.targets);
  assert.deepEqual(dedup.stats.filterRequirementIds, [FALL]);

  const unknown = checkCombo(['missing:req', FALL]);
  assert.deepEqual(unknown.targets, singleFall.targets);
  assert.deepEqual(unknown.stats.filterRequirementIds, ['missing:req', FALL]);
  const unknownOnly = checkCombo(['missing:req']);
  assert.equal(unknownOnly.stats.requiredTargets, 0);
  assert.equal(unknownOnly.stats.metTargets, 0);

  const empty = buildVoxelOverlay(scene, plan, 0.5, []);
  assert.equal(empty.stats.filterRequirementId, null);
  assert.deepEqual(empty.stats.filterRequirementIds, []);
  assert.deepEqual(empty.targets, all.targets, 'an empty id list means every requirement');
  assert.equal(empty.stats.requiredTargets, all.stats.requiredTargets);
  assert.deepEqual(buildVoxelOverlay(scene, plan, 0.5, null).targets, all.targets);
});

test('F3-09 combined requirement filters export ids and a stable filename suffix (WU-201)', () => {
  const scene = sceneOf();
  const plan = planOf(scene);
  const multi = buildVoxelOverlay(scene, plan, 0.5, [FALL, BREATH]);
  assert.equal(multi.stats.filterRequirementId, null);
  assert.deepEqual(multi.stats.filterRequirementIds, [FALL, BREATH]);

  const exported = buildVoxelExport(scene, multi);
  assert.equal(exported.filterRequirementId, null);
  assert.deepEqual(exported.filterRequirementIds, [FALL, BREATH]);
  assert.notEqual(exported.filterRequirementIds, multi.stats.filterRequirementIds, 'export copies the id list');
  exported.filterRequirementIds.push('tamper');
  assert.deepEqual(multi.stats.filterRequirementIds, [FALL, BREATH], 'export cannot change overlay stats');

  const text = serializeVoxelOverlay(scene, multi);
  assert.equal(text, serializeVoxelOverlay(scene, buildVoxelOverlay(scene, plan, 0.5, [FALL, BREATH])), 'deterministic bytes');
  assert.deepEqual(JSON.parse(text), buildVoxelExport(scene, multi), 'JSON round-trips the combined filter');
  assert.equal(voxelExportFileName(scene, multi), 'voxel-combo-voxel-overlay-living_fall_bedroom_breathing.json');

  const single = buildVoxelOverlay(scene, plan, 0.5, FALL);
  assert.equal(single.stats.filterRequirementId, FALL);
  assert.deepEqual(single.stats.filterRequirementIds, [FALL]);
  assert.equal(buildVoxelExport(scene, single).filterRequirementId, FALL);
  assert.equal(voxelExportFileName(scene, single), 'voxel-combo-voxel-overlay-living_fall.json');

  const oneArray = buildVoxelOverlay(scene, plan, 0.5, [FALL]);
  assert.equal(oneArray.stats.filterRequirementId, null);
  assert.deepEqual(oneArray.stats.filterRequirementIds, [FALL]);
  assert.deepEqual(oneArray.targets, single.targets);
  assert.equal(voxelExportFileName(scene, oneArray), 'voxel-combo-voxel-overlay-living_fall.json');

  const none = buildVoxelOverlay(scene, plan, 0.5, []);
  const noneExport = buildVoxelExport(scene, none);
  assert.equal(noneExport.filterRequirementId, null);
  assert.deepEqual(noneExport.filterRequirementIds, []);
  assert.equal(voxelExportFileName(scene, none), 'voxel-combo-voxel-overlay.json');

  const unknown = buildVoxelOverlay(scene, plan, 0.5, ['missing:req']);
  assert.equal(unknown.stats.filterRequirementId, null);
  assert.deepEqual(unknown.stats.filterRequirementIds, ['missing:req']);
  assert.deepEqual(buildVoxelExport(scene, unknown).filterRequirementIds, ['missing:req']);
  assert.equal(voxelExportFileName(scene, unknown), 'voxel-combo-voxel-overlay-missing_req.json');

  const legacy = buildVoxelOverlay(scene, plan, 0.5, 'missing:req');
  assert.equal(legacy.stats.filterRequirementId, 'missing:req');
  assert.deepEqual(legacy.stats.filterRequirementIds, ['missing:req']);
  assert.equal(voxelExportFileName(scene, legacy), 'voxel-combo-voxel-overlay-missing_req.json');
});
