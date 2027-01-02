// F3-09 adaptive 3D coverage 2D projection (WU-204): monitored targets aggregate to the max clamped level
// per cell in deterministic row/col order; the real overlay pipeline projects into bounded tiles.
import assert from 'node:assert/strict';
import test from 'node:test';
import type { Adaptive3DResult } from '@hearth/planner';
import { makePlacement, oneBedroomScene } from '@hearth/spec';
import { adaptiveResultToPlan } from '../src/planner/adaptive.ts';
import { projectAdaptiveHeat } from '../src/planner/adaptiveHeat.ts';
import { buildVoxelOverlay, type VoxelOverlay, type VoxelOverlayTarget } from '../src/recon/voxel.ts';

const target = (index: number, x: number, y: number, level: number, extra: Partial<VoxelOverlayTarget> = {}): VoxelOverlayTarget => ({
  index, x, y, h: 1, state: 'standing', field: 'upright', level, need: 2, required: true, met: level >= 2, ...extra,
});

function overlayOf(targets: VoxelOverlayTarget[], cellM = 0.5): VoxelOverlay {
  return {
    cells: [],
    targets,
    stats: {
      cellM, cols: 10, rows: 10, layers: 4, heightM: 2.7, totalVoxels: 400, wallVoxels: 0, furnitureVoxels: 0, airVoxels: 400,
      targetCount: targets.length, requiredTargets: targets.filter((item) => item.required).length,
      metTargets: targets.filter((item) => item.met).length, filterRequirementId: null, filterRequirementIds: [], requirements: [],
    },
  };
}

test('F3-09 adaptive heat projection aggregates monitored targets per cell (WU-204)', () => {
  const overlay = overlayOf([
    target(0, 0.2, 0.2, 2.4),
    target(1, 0.3, 0.4, 4.6, { state: 'lying-floor', field: 'down' }),
    target(2, 2.6, 0.2, 3.2),
    target(3, 1.1, 1.1, 5, { required: false }),
    target(4, 0.4, 0.4, Number.NaN),
    target(5, Number.NaN, 0.4, 3),
    target(6, 0.4, Number.POSITIVE_INFINITY, 3),
    target(7, 3.0, 1.0, 9),
    target(8, 1.2, 0.1, -1),
  ]);
  const layer = projectAdaptiveHeat(overlay);
  assert.equal(layer.cellM, 0.5);
  assert.deepEqual(layer.tiles, [
    { col: 0, row: 0, level: 4.6 },
    { col: 2, row: 0, level: 0 },
    { col: 5, row: 0, level: 3.2 },
    { col: 6, row: 2, level: 5 },
  ]);
  const again = projectAdaptiveHeat(overlay);
  assert.deepEqual(again, layer);
  assert.notEqual(again, layer);
  assert.notEqual(again.tiles[0], layer.tiles[0]);
  again.tiles[0]!.level = 0;
  assert.equal(layer.tiles[0]?.level, 4.6, 'projection is detached from previous calls');

  assert.deepEqual(projectAdaptiveHeat(overlayOf([])).tiles, []);
  assert.deepEqual(projectAdaptiveHeat(overlayOf([target(0, 1, 1, 4, { required: false })])).tiles, []);
  const fine = projectAdaptiveHeat(overlayOf([target(0, 0.7, 0.7, 2)], 0.25));
  assert.deepEqual(fine, { cellM: 0.25, tiles: [{ col: 2, row: 2, level: 2 }] });
  assert.throws(() => projectAdaptiveHeat(overlayOf([], 0)), /cellM/);
});

test('F3-09 adaptive heat projection projects the real voxel overlay deterministically (WU-204)', () => {
  const scene = oneBedroomScene();
  const fall = scene.requirements.find((req) => req.capability === 'fall');
  assert.ok(fall);
  const result: Adaptive3DResult = {
    placements: [makePlacement({
      id: 'mmw-1', techId: 'mmwave-fmcw', mount: 'wall', pos: [0.2, 2], heightM: 2.3, yawDeg: 0, tiltDeg: 40, costCny: 990,
    })],
    steps: [
      { placementId: 'mmw-1', techId: 'mmwave-fmcw', mount: 'wall', pos: [0.2, 2], costCny: 990, gain: 0.2, objectiveAfter: 0.2, totalCostCny: 990 },
    ],
    totalCostCny: 990,
    objective: 0.2,
    requirements: [{ requirementId: fall.id, capability: 'fall', zoneId: fall.zoneId, weight: fall.weight, targetCount: 10, ratio: 0.5, satisfaction: 0.25 }],
    targetCount: 120,
    generated: 6,
    considered: 4,
    excludedExposure: 1,
    warnings: [],
    volume: { cellM: 0.25, cols: 28, rows: 27, layers: 11, heightM: 2.7, totalVoxels: 28 * 27 * 11, wallVoxels: 100, furnitureVoxels: 50, airVoxels: 5000 },
    elapsedMs: 42,
  };
  const plan = adaptiveResultToPlan(scene, result);
  const overlay = buildVoxelOverlay(scene, plan, 0.5);
  const layer = projectAdaptiveHeat(overlay);
  assert.equal(layer.cellM, 0.5);
  const expected = new Map<string, number>();
  for (const item of overlay.targets) {
    if (!item.required || !Number.isFinite(item.level)) continue;
    const col = Math.floor(item.x / 0.5);
    const row = Math.floor(item.y / 0.5);
    const key = `${col}:${row}`;
    expected.set(key, Math.max(expected.get(key) ?? 0, Math.max(0, Math.min(5, item.level))));
  }
  assert.ok(expected.size > 0, 'scene should have monitored targets');
  assert.equal(layer.tiles.length, expected.size);
  let prevRow = -1;
  let prevCol = -1;
  for (const tile of layer.tiles) {
    assert.ok(Number.isInteger(tile.col) && Number.isInteger(tile.row));
    assert.ok(tile.col >= 0 && tile.row >= 0);
    assert.ok(tile.level >= 0 && tile.level <= 5);
    assert.ok(tile.row > prevRow || (tile.row === prevRow && tile.col > prevCol), 'tiles sorted row then col');
    prevRow = tile.row;
    prevCol = tile.col;
    assert.equal(tile.level, expected.get(`${tile.col}:${tile.row}`));
  }
  assert.deepEqual(projectAdaptiveHeat(buildVoxelOverlay(scene, plan, 0.5)), layer, 'deterministic across rebuilds');
});
