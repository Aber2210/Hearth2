// F3-09 Web 3D overlay legend + requirement summary + deterministic export contract (WU-161).
// Pure functions only; the LivePage buttons/legend wiring is covered by typecheck/build and existing e2e.
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  Plan, buildScene, makePlacement, type Furniture, type OpeningSpec, type Requirement, type RoomSpec, type Scene,
} from '@hearth/spec';
import { HEAT_COLORS, buildVoxelOverlay, describeVoxelRequirement } from '../src/recon/voxel.ts';
import {
  VOXEL_LEGEND, buildVoxelExport, serializeVoxelOverlay, voxelExportFileName,
} from '../src/recon/voxelExport.ts';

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
  return buildScene({ id: 'voxel-export', name: '三维导出测试', rooms: ROOMS, openings: OPENINGS, furniture: [BED], requirements: REQUIREMENTS });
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

test('F3-09 voxel legend matches heat colours and export round-trips summary, targets and JSON (WU-161)', () => {
  assert.equal(VOXEL_LEGEND.length, 6);
  assert.deepEqual(VOXEL_LEGEND.map((item) => item.level), [0, 1, 2, 3, 4, 5]);
  assert.deepEqual(
    VOXEL_LEGEND.map((item) => item.color),
    HEAT_COLORS.map((color) => `#${color.toString(16).padStart(6, '0')}`),
  );
  assert.ok(VOXEL_LEGEND.every((item) => item.label.length > 0));

  const scene = sceneOf();
  const plan = planOf(scene);
  const overlay = buildVoxelOverlay(scene, plan);
  const exported = buildVoxelExport(scene, overlay);
  assert.equal(exported.schemaVersion, 1);
  assert.equal(exported.sceneId, 'voxel-export');
  assert.equal(exported.filterRequirementId, null);
  assert.deepEqual(exported.legend, VOXEL_LEGEND);
  assert.notEqual(exported.legend, VOXEL_LEGEND);
  assert.notEqual(exported.legend[0], VOXEL_LEGEND[0]);
  assert.deepEqual(exported.stats, {
    cellM: overlay.stats.cellM,
    cols: overlay.stats.cols,
    rows: overlay.stats.rows,
    layers: overlay.stats.layers,
    heightM: overlay.stats.heightM,
    wallVoxels: overlay.stats.wallVoxels,
    furnitureVoxels: overlay.stats.furnitureVoxels,
    airVoxels: overlay.stats.airVoxels,
    targetCount: overlay.stats.targetCount,
    requiredTargets: overlay.stats.requiredTargets,
    metTargets: overlay.stats.metTargets,
    coverageRatio: 1,
  });
  assert.ok(exported.stats.requiredTargets > 10);
  assert.equal(exported.requirements.length, 2);
  const fall = exported.requirements.find((item) => item.requirementId === 'living:fall');
  const breath = exported.requirements.find((item) => item.requirementId === 'bedroom:breathing');
  const summaryFall = overlay.stats.requirements.find((item) => item.requirementId === 'living:fall');
  const summaryBreath = overlay.stats.requirements.find((item) => item.requirementId === 'bedroom:breathing');
  assert.ok(fall && breath && summaryFall && summaryBreath);
  assert.equal(fall.zoneName, '客厅');
  assert.equal(fall.capabilityLabel, '跌倒');
  assert.equal(fall.label, describeVoxelRequirement(scene, summaryFall));
  assert.match(fall.label, /^客厅 · 跌倒 ≥ 2（达标 100%，\d+\/\d+）$/);
  assert.equal(breath.zoneName, '卧室');
  assert.equal(breath.capabilityLabel, '呼吸');
  assert.equal(breath.label, `卧室 · 呼吸 ≥ 2（达标 100%，${summaryBreath.met}/${summaryBreath.targetCount}）`);
  for (const item of [fall, breath]) {
    const summary = overlay.stats.requirements.find((candidate) => candidate.requirementId === item.requirementId);
    assert.ok(summary);
    assert.equal(item.targetCount, summary.targetCount);
    assert.equal(item.met, summary.met);
    assert.equal(item.ratio, summary.ratio);
    assert.equal(item.satisfaction, summary.satisfaction);
  }
  assert.equal(exported.targets.length, overlay.targets.length);
  for (const [index, target] of exported.targets.entries()) {
    const source = overlay.targets[index];
    assert.ok(source);
    assert.deepEqual(target, {
      index: source.index, x: source.x, y: source.y, h: source.h, state: source.state, field: source.field,
      level: source.level, need: source.need, required: source.required, met: source.met,
    });
  }
  const text = serializeVoxelOverlay(scene, overlay);
  assert.equal(text, serializeVoxelOverlay(scene, buildVoxelOverlay(scene, plan)), 'deterministic bytes');
  assert.deepEqual(JSON.parse(text), exported);
  assert.equal(voxelExportFileName(scene, overlay), 'voxel-export-voxel-overlay.json');
  exported.targets[0]!.level = 99;
  exported.legend[0]!.label = 'changed';
  exported.requirements[0]!.met = -1;
  assert.notEqual(overlay.targets[0]?.level, 99);
  assert.notEqual(VOXEL_LEGEND[0]?.label, 'changed');
  assert.notEqual(overlay.stats.requirements[0]?.met, -1);
});

test('F3-09 filtered voxel exports keep the filter id, filename suffix and zero-coverage fallback (WU-161)', () => {
  const scene = sceneOf();
  const plan = planOf(scene);
  const all = buildVoxelOverlay(scene, plan);
  const fallSummary = all.stats.requirements.find((item) => item.requirementId === 'living:fall');
  assert.ok(fallSummary);

  const filtered = buildVoxelOverlay(scene, plan, 0.5, 'living:fall');
  const exported = buildVoxelExport(scene, filtered);
  assert.equal(exported.filterRequirementId, 'living:fall');
  assert.equal(exported.stats.requiredTargets, fallSummary.targetCount);
  assert.equal(exported.stats.metTargets, fallSummary.met);
  assert.equal(exported.stats.coverageRatio, 1);
  assert.equal(exported.requirements.length, 2, 'all requirement summaries stay in the export');
  assert.equal(exported.targets.length, all.stats.targetCount);
  const required = exported.targets.filter((target) => target.required);
  assert.equal(required.length, fallSummary.targetCount);
  assert.ok(required.every((target) => target.field === 'down' && target.state === 'lying-floor' && target.met));
  assert.ok(exported.targets.filter((target) => !target.required).every((target) => target.level === 0 && target.need === 0 && !target.met));
  assert.equal(voxelExportFileName(scene, filtered), 'voxel-export-voxel-overlay-living_fall.json');

  const unknown = buildVoxelOverlay(scene, plan, 0.5, 'missing:req');
  const unknownExport = buildVoxelExport(scene, unknown);
  assert.equal(unknownExport.filterRequirementId, 'missing:req');
  assert.equal(unknownExport.stats.requiredTargets, 0);
  assert.equal(unknownExport.stats.metTargets, 0);
  assert.equal(unknownExport.stats.coverageRatio, 0);
  assert.ok(unknownExport.targets.every((target) => !target.required && target.level === 0 && target.need === 0 && !target.met));
  assert.equal(voxelExportFileName(scene, unknown), 'voxel-export-voxel-overlay-missing_req.json');
  assert.equal(voxelExportFileName({ ...scene, id: '测试 / 一居' }, filtered), 'scene-voxel-overlay-living_fall.json');
  assert.equal(voxelExportFileName({ ...scene, id: 'home-2 / test' }, all), 'home-2_test-voxel-overlay.json');
});
