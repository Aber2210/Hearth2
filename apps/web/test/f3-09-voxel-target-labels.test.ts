// F3-09/F10 3D overlay per-target numeric annotations (WU-200): pure helper producing one DOM annotation
// line per body target with state, coordinates, fused level/need and required/met outcome.
import assert from 'node:assert/strict';
import test from 'node:test';
import type { VoxelOverlay, VoxelOverlayTarget } from '../src/recon/voxel.ts';
import {
  VOXEL_TARGET_STATE_LABEL, voxelTargetLabels, type VoxelTargetLabel,
} from '../src/recon/voxelExport.ts';

function target(patch: Partial<VoxelOverlayTarget> & Pick<VoxelOverlayTarget, 'index'>): VoxelOverlayTarget {
  return {
    x: 1, y: 2, h: 1.2, state: 'standing', field: 'upright', level: 0, need: 0, required: false, met: false,
    ...patch,
  };
}

function overlay(targets: VoxelOverlayTarget[]): VoxelOverlay {
  return {
    cells: [],
    targets,
    stats: {
      cellM: 0.5, cols: 1, rows: 1, layers: 1, heightM: 2.5, totalVoxels: 1, wallVoxels: 0, furnitureVoxels: 0,
      airVoxels: 1, targetCount: targets.length, requiredTargets: 2, metTargets: 1,
      filterRequirementId: null, filterRequirementIds: [], requirements: [],
    },
  };
}

test('F3-09 voxel target labels describe state, position, level and outcome (WU-200)', () => {
  assert.deepEqual(VOXEL_TARGET_STATE_LABEL, {
    standing: '站立', sitting: '坐姿', 'lying-floor': '地面躺卧', 'lying-rest': '家具上躺卧',
  });
  const labels = voxelTargetLabels(overlay([
    target({ index: 0, x: 1.234, y: 2.567, h: 1.2, state: 'standing', level: 4.26, need: 4, required: true, met: true }),
    target({ index: 1, x: 2, y: 3, h: 0.25, state: 'lying-floor', field: 'down', level: 1.2, need: 3, required: true, met: false }),
    target({ index: 2, x: 0, y: 0, h: 0.75, state: 'sitting', level: 0, need: 0, required: false, met: false }),
    target({ index: 3, x: 3.06, y: 4.95, h: 1.4, state: 'lying-rest', field: 'down', level: 2, need: 2, required: true, met: true }),
  ]));
  assert.deepEqual(labels.map((item) => item.index), [0, 1, 2, 3]);
  assert.deepEqual(labels.map((item) => item.text), [
    '目标 #0 · 站立 · (1.2, 2.6, h=1.2 m) · 等级 4.3 / 需 4 · 达标',
    '目标 #1 · 地面躺卧 · (2.0, 3.0, h=0.3 m) · 等级 1.2 / 需 3 · 未达标',
    '目标 #2 · 坐姿 · (0.0, 0.0, h=0.8 m) · 等级 0.0 / 需 0 · 未监护',
    '目标 #3 · 家具上躺卧 · (3.1, 5.0, h=1.4 m) · 等级 2.0 / 需 2 · 达标',
  ]);
});

test('F3-09 voxel target labels handle empty lists, unknown states and non-finite levels (WU-200)', () => {
  assert.deepEqual(voxelTargetLabels(overlay([])), []);
  const base = overlay([
    target({ index: 0, state: 'crouching' as VoxelOverlayTarget['state'], level: Number.NaN, need: 2, required: true, met: false }),
    target({ index: 1, x: -0.04, y: 2.5, h: 0.05, state: 'standing', level: Number.POSITIVE_INFINITY, need: 1, required: false, met: false }),
  ]);
  const labels = voxelTargetLabels(base);
  assert.deepEqual(labels.map((item) => item.text), [
    '目标 #0 · crouching · (1.0, 2.0, h=1.2 m) · 等级 — / 需 2 · 未达标',
    '目标 #1 · 站立 · (-0.0, 2.5, h=0.1 m) · 等级 — / 需 1 · 未监护',
  ]);
  assert.equal(new Set(labels.map((item: VoxelTargetLabel) => item.key)).size, 2, 'keys are unique per target');
  assert.notEqual(labels[0], base.targets[0], 'labels are fresh objects');
  labels[0]!.text = 'changed';
  assert.notEqual(base.targets[0]!.state, 'changed');
  assert.equal(base.targets.length, 2, 'source overlay stays intact');
});
