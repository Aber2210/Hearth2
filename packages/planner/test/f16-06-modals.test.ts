// F16-06: modality-specific models — camera permitted coverage, through-wall attenuation/granularity, fusion degradation.
import test from 'node:test';
import assert from 'node:assert/strict';
import { getTech } from '@hearth/catalog';
import {
  cameraCoverageReport, fusionReport, throughWallReport, topPlansForFamily,
} from '@hearth/planner';
import { benchmarkHome, type Scene } from '@hearth/spec';

const FAST = { coarseCellM: 1, fineCellM: 0.5 } as const;

function consentedH1(): Scene {
  const base = benchmarkHome('H1');
  return { ...base, constraints: { ...base.constraints, allowCameras: true } };
}

test('F16-06 camera model reports permitted coverage, overlap, blind spot, occlusion and zero privacy coverage', () => {
  const scene = consentedH1();
  const top = topPlansForFamily(scene, 'camera', { topN: 1, planOptions: FAST });
  const plan = top.result.plans[0]?.plan;
  assert.ok(plan);
  const report = cameraCoverageReport(scene, plan, { cellM: 0.5 });
  assert.ok(report.cameras >= 2);
  assert.ok(report.permittedCells > 0);
  assert.ok(report.coveredCells > 0 && report.coveredCells <= report.permittedCells);
  assert.ok(report.permittedCoverageRatio > 0 && report.permittedCoverageRatio <= 1);
  assert.ok(report.overlapCells >= 0 && report.overlapCells <= report.coveredCells);
  assert.ok(report.overlapRatio >= 0 && report.overlapRatio <= 1);
  assert.ok(report.worstBlindSpotM >= 0);
  assert.ok(report.occlusionCells >= 0);
  assert.equal(report.privacyCoveredCells, 0);
  assert.equal(report.privacyRespected, true);

  const empty = cameraCoverageReport(scene, { placements: [] }, { cellM: 0.5 });
  assert.equal(empty.cameras, 0);
  assert.equal(empty.permittedCoverageRatio, 0);
  assert.equal(empty.privacyRespected, true);

  const xs = scene.rooms.flatMap((room) => room.polygon.map((point) => point[0]));
  const ys = scene.rooms.flatMap((room) => room.polygon.map((point) => point[1]));
  const x0 = Math.min(...xs);
  const y0 = Math.min(...ys);
  const x1 = Math.max(...xs);
  const y1 = Math.max(...ys);
  const guarded: Scene = {
    ...scene,
    privacyZones: [...scene.privacyZones, { id: 'pz-all', name: '全屋禁拍', polygon: [[x0, y0], [x1, y0], [x1, y1], [x0, y1]], maxIntrusion: 1 }],
  };
  const leak = cameraCoverageReport(guarded, plan, { cellM: 0.5 });
  assert.equal(leak.privacyRespected, false);
  assert.ok(leak.privacyCoveredCells > 0);
});

test('F16-06 through-wall model gives band×material attenuation and semantic-only granularity', () => {
  const scene = benchmarkHome('H1');
  const top = topPlansForFamily(scene, 'through-wall', { topN: 1, planOptions: FAST });
  const plan = top.result.plans[0]?.plan;
  assert.ok(plan);
  const report = throughWallReport(scene, plan);
  assert.equal(report.imaging, false);
  assert.equal(report.matrix.length, 11 * 6);
  const brick24 = report.matrix.find((cell) => cell.material === 'brick' && cell.bandGHz === 2.4);
  const brick60 = report.matrix.find((cell) => cell.material === 'brick' && cell.bandGHz === 60);
  assert.ok(brick24 && brick60 && brick60.dbPerNominalWall > brick24.dbPerNominalWall);
  assert.ok(report.materialsPresent.length > 0);
  assert.ok(report.devices.length > 0);
  const granularities = new Set(['none', 'presence-only', 'presence-and-motion', 'regional-tracking', 'vitals-trend']);
  for (const device of report.devices) {
    assert.equal(device.semanticOnly, true);
    assert.ok(granularities.has(device.granularity));
    assert.ok(device.freqGHz > 0);
    assert.ok(device.verdicts.length > 0);
    assert.ok(device.note.includes('不输出图像'));
  }
  assert.ok(report.note.includes('不承诺成像'));
  const other = throughWallReport(scene, { placements: [] });
  assert.equal(other.devices.length, 0);
  assert.equal(other.matrix.length, 66);
});

test('F16-06 fusion model reports complementarity, degradation paths and evidence chain', () => {
  const scene = consentedH1();
  const top = topPlansForFamily(scene, 'fusion', { topN: 1, planOptions: FAST });
  const plan = top.result.plans[0]?.plan;
  assert.ok(plan);
  const report = fusionReport(scene, plan, { cellM: 0.5 });
  assert.ok(report.modalities.length >= 1);
  assert.equal(report.singleModality, report.modalities.length <= 1);
  assert.ok(report.overallScore >= 0 && report.overallScore <= 1);
  assert.ok(report.complementarity >= 0 && report.complementarity <= 1);
  assert.equal(report.degradations.length, report.modalities.length);
  const placementIds = new Set(plan.placements.map((placement) => placement.id));
  for (const degradation of report.degradations) {
    assert.ok(report.modalities.includes(degradation.removedModality));
    assert.ok(degradation.delta >= -1e-9, 'removing a modality must not improve the score');
    assert.ok(degradation.fallback.length > 0);
    assert.ok(Array.isArray(degradation.requirementsDropped));
  }
  assert.ok(report.requirements.length > 0);
  for (const requirement of report.requirements) {
    for (const source of requirement.sources) {
      assert.ok(placementIds.has(source.placementId));
      assert.ok(getTech(source.techId));
      assert.ok(source.intrinsicLevel > 0);
    }
    if (requirement.ratio > 0) assert.ok(requirement.modalities.length >= 1);
  }
  assert.ok(report.requirements.some((requirement) => requirement.sources.length > 0));
});
