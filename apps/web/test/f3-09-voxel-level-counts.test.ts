// F3-09 3D coverage legend level counts (WU-181): six target-level buckets mirror voxelLayer.ts so the
// legend numbers match the rendered heat spheres.
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  Plan, buildScene, makePlacement, type Furniture, type OpeningSpec, type Requirement, type RoomSpec, type Scene,
} from '@hearth/spec';
import { buildVoxelOverlay, type VoxelOverlay, type VoxelOverlayTarget } from '../src/recon/voxel.ts';
import { VOXEL_LEGEND, voxelLevelCounts } from '../src/recon/voxelExport.ts';

const ROOMS: RoomSpec[] = [
  { id: 'living', name: '客厅', kind: 'living', rect: [0, 0, 4.2, 3.6] },
  { id: 'bedroom', name: '卧室', kind: 'bedroom', rect: [4.2, 0, 3.2, 3.6] },
];
const OPENINGS: OpeningSpec[] = [{ id: 'door-bed', kind: 'door', rooms: ['living', 'bedroom'], at: 1.8, widthM: 0.9, state: 'open' }];
const BED: Furniture = {
  id: 'bed', name: '床', kind: 'bed', rect: [4.8, 0.6, 1.7, 2.0], heightM: 0.5, lieOn: true, rfDensity: 'low', color: '#e8dcc8',
};
const REQUIREMENTS: Requirement[] = [
  { id: 'living:fall', zoneId: 'living', capability: 'fall', minLevel: 2, weight: 1 },
  { id: 'bedroom:breathing', zoneId: 'bedroom', capability: 'breathing', minLevel: 2, weight: 1 },
];

function overlayOf(): VoxelOverlay {
  const scene: Scene = buildScene({ id: 'voxel-counts', name: '计数测试', rooms: ROOMS, openings: OPENINGS, furniture: [BED], requirements: REQUIREMENTS });
  const plan = Plan.parse({
    schemaVersion: 1, sceneId: scene.id, seed: 0, placements: [
      makePlacement({ id: 'mat-living', techId: 'pressure-floor', mount: 'floor', pos: [2.1, 1.8], heightM: 0, region: [0, 0, 4.2, 3.6] }),
      makePlacement({ id: 'cap-bed', techId: 'capacitive', mount: 'furniture', pos: [5.65, 1.6], heightM: 0.5, furnitureId: 'bed' }),
    ], bom: [], totalCostCny: 0, requirements: [], overallScore: 0, privacy: { meanIntrusion: 0, violations: [] },
    modalityDiversity: 0, warnings: [], coverage: [], elapsedMs: 0,
  });
  return buildVoxelOverlay(scene, plan);
}

const bucket = (overlay: VoxelOverlay): number[] => {
  const counts = [0, 0, 0, 0, 0, 0];
  for (const target of overlay.targets) {
    if (!Number.isFinite(target.level)) continue;
    const bin = Math.max(0, Math.min(5, Math.round(target.level)));
    counts[bin] = (counts[bin] ?? 0) + 1;
  }
  return counts;
};

test('F3-09 voxel level counts bucket finite target levels into six legend bins (WU-181)', () => {
  const overlay = overlayOf();
  const counts = voxelLevelCounts(overlay);
  assert.equal(counts.length, 6);
  assert.equal(counts.length, VOXEL_LEGEND.length);
  assert.deepEqual(counts, bucket(overlay));
  assert.equal(counts.reduce((sum, value) => sum + value, 0), overlay.targets.length);
  assert.ok(counts.every((value) => Number.isInteger(value) && value >= 0));
  assert.deepEqual(voxelLevelCounts({ ...overlay, targets: [] }), [0, 0, 0, 0, 0, 0]);
});

test('F3-09 voxel level counts ignore non-finite levels and clamp out-of-range levels like the renderer (WU-181)', () => {
  const overlay = overlayOf();
  const template = overlay.targets[0]!;
  const make = (level: number, index: number): VoxelOverlayTarget => ({ ...template, index, level });
  const synthetic: VoxelOverlay = {
    ...overlay,
    targets: [make(0, 0), make(0.4, 1), make(2.6, 2), make(3.4, 3), make(5, 4), make(9.2, 5), make(-3, 6), make(Number.NaN, 7), make(Number.POSITIVE_INFINITY, 8)],
  };
  assert.deepEqual(voxelLevelCounts(synthetic), [3, 0, 0, 2, 0, 2]);
});
