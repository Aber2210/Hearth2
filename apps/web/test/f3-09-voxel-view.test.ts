// F3-09 Web 3D voxel and coverage heat overlay (WU-149): pure overlay builder over the WU-148 voxel model and
// a plan's 3D targets, including field-aware requirement targets and link transmitter fallback.
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  Plan, buildScene, makePlacement, type Furniture, type Interference, type OpeningSpec, type Requirement,
  type RoomSpec, type Scene,
} from '@hearth/spec';
import { HEAT_COLORS, VOXEL_VIEW_CELL_M, buildVoxelOverlay, heatColor } from '../src/recon/voxel.ts';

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

function home(requirements: Requirement[] = REQUIREMENTS, interference: Interference[] = []): Scene {
  return buildScene({
    id: 'voxel-web', name: '三维叠加测试', rooms: ROOMS, openings: OPENINGS,
    furniture: [BED], interference, requirements,
  });
}

function makePlan(scene: Scene, placements: Plan['placements']): Plan {
  return Plan.parse({
    schemaVersion: 1, sceneId: scene.id, seed: 0, placements, bom: [], totalCostCny: 0,
    requirements: [], overallScore: 0, privacy: { meanIntrusion: 0, violations: [] },
    modalityDiversity: 0, warnings: [], coverage: [], elapsedMs: 0,
  });
}

test('F3-09 the Web overlay turns the voxel model and a plan into cells, fused 3D target levels and requirement stats', () => {
  const scene = home();
  const plan = makePlan(scene, [
    makePlacement({ id: 'mat-living', techId: 'pressure-floor', mount: 'floor', pos: [2.1, 1.8], heightM: 0, region: [0, 0, 4.2, 3.6] }),
    makePlacement({ id: 'cap-bed', techId: 'capacitive', mount: 'furniture', pos: [5.65, 1.6], heightM: 0.5, furnitureId: 'bed' }),
  ]);
  const overlay = buildVoxelOverlay(scene, plan);
  const snap = overlay.stats;
  assert.equal(snap.cellM, VOXEL_VIEW_CELL_M);
  assert.equal(snap.cellM, 0.5);
  assert.ok(snap.wallVoxels > 0 && snap.furnitureVoxels > 0 && snap.airVoxels > 0);
  assert.equal(snap.totalVoxels, snap.cols * snap.rows * snap.layers);
  assert.equal(overlay.cells.length, snap.wallVoxels + snap.furnitureVoxels);
  assert.equal(overlay.cells.filter((cell) => cell.kind === 'wall').length, snap.wallVoxels);
  assert.equal(overlay.cells.filter((cell) => cell.kind === 'furniture').length, snap.furnitureVoxels);
  for (const cell of overlay.cells) {
    assert.ok(cell.ix >= 0 && cell.ix < snap.cols);
    assert.ok(cell.iy >= 0 && cell.iy < snap.rows);
    assert.ok(cell.iz >= 0 && cell.iz < snap.layers);
    assert.ok(cell.kind === 'wall' || cell.kind === 'furniture');
  }

  // Both monitored requirements reach every required target on this home.
  assert.equal(snap.requirements.length, 2);
  const fall = snap.requirements.find((r) => r.requirementId === 'living:fall');
  const breath = snap.requirements.find((r) => r.requirementId === 'bedroom:breathing');
  assert.ok(fall && breath);
  assert.ok(fall.targetCount > 30 && breath.targetCount > 10);
  assert.equal(fall.ratio, 1);
  assert.equal(breath.ratio, 1);
  assert.equal(fall.satisfaction, 1);
  assert.equal(breath.satisfaction, 1);
  assert.equal(snap.requiredTargets, fall.targetCount + breath.targetCount);
  assert.ok(snap.requiredTargets <= snap.targetCount);
  assert.equal(snap.metTargets, snap.requiredTargets);
  assert.ok(snap.targetCount > snap.requiredTargets, 'stances outside every monitored requirement stay visible');
  for (const target of overlay.targets) {
    assert.ok(target.level >= 0 && target.level <= 5);
    if (target.required) {
      assert.ok(target.met, `required target ${target.index} is met`);
      assert.ok(target.level >= target.need);
      assert.ok(target.state === 'lying-floor' || target.state === 'sitting' || target.state === 'lying-rest');
    } else {
      assert.equal(target.level, 0);
      assert.equal(target.need, 0);
      assert.equal(target.met, false);
    }
  }
  assert.ok(overlay.targets.some((target) => !target.required && target.state === 'standing'));

  // Deterministic, and the colour scale clamps cleanly.
  assert.deepEqual(buildVoxelOverlay(scene, plan), overlay);
  assert.equal(HEAT_COLORS.length, 6);
  assert.equal(heatColor(0), HEAT_COLORS[0]);
  assert.equal(heatColor(5), HEAT_COLORS[5]);
  assert.equal(heatColor(9), HEAT_COLORS[5]);
  assert.equal(heatColor(-2), HEAT_COLORS[0]);
  assert.equal(heatColor(Number.NaN), HEAT_COLORS[0]);
  assert.throws(() => buildVoxelOverlay(scene, plan, 0), /cellM/);
});

test('F3-09 the Web overlay handles no requirements, empty or unknown plans and link transmitter fallback', () => {
  const scene = home();
  const noNeeds = buildVoxelOverlay(home([]), null);
  assert.equal(noNeeds.stats.requirements.length, 0);
  assert.equal(noNeeds.stats.requiredTargets, 0);
  assert.equal(noNeeds.stats.metTargets, 0);
  assert.ok(noNeeds.stats.targetCount > 0);
  assert.ok(noNeeds.cells.length > 0);
  for (const target of noNeeds.targets) {
    assert.equal(target.required, false);
    assert.equal(target.met, false);
    assert.equal(target.level, 0);
  }

  // Requirements but no placements: nothing is met, required targets are still listed.
  const empty = buildVoxelOverlay(scene, makePlan(scene, []));
  assert.ok(empty.stats.requiredTargets > 0);
  assert.equal(empty.stats.metTargets, 0);
  assert.ok(empty.stats.requirements.every((r) => r.met === 0 && r.ratio === 0 && r.satisfaction === 0));

  // Unknown technology ids are skipped instead of throwing.
  const unknown = buildVoxelOverlay(scene, makePlan(scene, [
    makePlacement({ id: 'x', techId: 'no-such-tech', mount: 'wall', pos: [1, 1] }),
  ]));
  assert.equal(unknown.stats.metTargets, 0);

  // A WiFi sensing receiver has no partner in the plan: it falls back to the home's wifi-ap, and without one sees nothing.
  const needs: Requirement[] = [{ id: 'living:presence', zoneId: 'living', capability: 'presence', minLevel: 1, weight: 1 }];
  const receiver = makePlacement({ id: 'rx', techId: 'wifi-csi', mount: 'link-rx', pos: [0.6, 1.8], heightM: 1 });
  const withRouter = home(needs, [{ id: 'ap', kind: 'wifi-ap', pos: [3.0, 1.8], radiusM: 10, strength: 0.2 }]);
  const linked = buildVoxelOverlay(withRouter, makePlan(withRouter, [receiver]));
  const presence = linked.stats.requirements[0];
  assert.ok(presence);
  assert.ok(presence.targetCount > 20, 'presence is judged on upright targets only');
  assert.ok(presence.met > 0, `the receiver senses people along the router line (met ${presence.met})`);
  assert.ok(presence.met < presence.targetCount, 'far-off-line targets stay below the requirement');
  const withoutRouter = home(needs);
  const unlinked = buildVoxelOverlay(withoutRouter, makePlan(withoutRouter, [receiver]));
  assert.equal(unlinked.stats.metTargets, 0, 'a link without a transmitter reaches nothing');
});
