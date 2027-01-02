// Camera-permitted zone coverage model (F16-06): permitted coverage, view overlap, worst blind spot,
// occlusion and the hard check that cameras never see into stricter privacy zones.
import { getTech } from '@hearth/catalog';
import {
  angleDiffDeg, buildContext, QUALITY_FLOOR, sensorField, traceRay, UPRIGHT_HEIGHT_M,
  type PhysicsContext,
} from '@hearth/physics';
import type { Plan, Placement, Scene } from '@hearth/spec';
import { isCameraTech } from './taxonomy.ts';
import type { TechType } from '@hearth/catalog';

export interface CameraCoverageReport {
  cellM: number;
  /** Number of camera placements in the plan. */
  cameras: number;
  /** Habitable cells outside every privacy zone stricter than the highest camera intrusion. */
  permittedCells: number;
  coveredCells: number;
  permittedCoverageRatio: number;
  /** Permitted cells seen by two or more cameras. */
  overlapCells: number;
  /** Overlap among covered cells. */
  overlapRatio: number;
  /** Farthest uncovered permitted cell from its nearest camera (metres); 0 when all are covered. */
  worstBlindSpotM: number;
  /** Uncovered permitted cells that lie within a camera's range/FOV but are blocked by an opaque obstacle. */
  occlusionCells: number;
  /** Cells in stricter privacy zones that any camera could see when privacy masking is removed. Must stay 0. */
  privacyCoveredCells: number;
  privacyRespected: boolean;
}

interface CameraEntry {
  placement: Placement;
  tech: TechType;
}

const round = (v: number): number => Math.round(v * 1000) / 1000;

function inCameraRangeAndFov(placement: Placement, tech: TechType, x: number, y: number): boolean {
  const coverage = tech.coverage;
  if (coverage.type !== 'cone' && coverage.type !== 'ceiling') return false;
  const dx = x - placement.pos[0];
  const dy = y - placement.pos[1];
  const horizontal = Math.hypot(dx, dy);
  if (horizontal > coverage.nominalRangeM) return false;
  if (coverage.type === 'ceiling') return true;
  const bearing = (Math.atan2(dy, dx) * 180) / Math.PI;
  if (Math.abs(angleDiffDeg(bearing, placement.yawDeg)) > coverage.fovDeg / 2) return false;
  const elevation = (Math.atan2(UPRIGHT_HEIGHT_M - placement.heightM, Math.max(horizontal, 1e-6)) * 180) / Math.PI;
  return Math.abs(angleDiffDeg(elevation, -placement.tiltDeg)) <= coverage.vfovDeg / 2;
}

/** Evaluate the camera coverage of a plan on a grid; never claims photo-level coverage, only permitted-zone visibility. */
export function cameraCoverageReport(
  scene: Scene,
  plan: Pick<Plan, 'placements'>,
  options: { cellM?: number } = {},
): CameraCoverageReport {
  const cellM = options.cellM ?? 0.5;
  const ctx = buildContext(scene, cellM);
  const cameras: CameraEntry[] = [];
  for (const placement of plan.placements) {
    const tech = getTech(placement.techId);
    if (tech && isCameraTech(tech)) cameras.push({ placement, tech });
  }
  const empty: CameraCoverageReport = {
    cellM, cameras: cameras.length, permittedCells: 0, coveredCells: 0, permittedCoverageRatio: 0,
    overlapCells: 0, overlapRatio: 0, worstBlindSpotM: 0, occlusionCells: 0, privacyCoveredCells: 0, privacyRespected: true,
  };
  if (cameras.length === 0) return empty;

  const grid = ctx.grid;
  // Fields over an unmasked context tell us what a camera *could* see, so we can verify privacy is truly zero.
  const open: PhysicsContext = { ...ctx, privacy: [] };
  const fields = cameras.map((camera) => sensorField(open, camera.placement, camera.tech));
  const maxIntrusion = Math.max(...cameras.map((camera) => camera.tech.privacy.intrusion));
  const permitted = grid.habitable.filter((i) => (grid.privacyMax[i] ?? 5) >= maxIntrusion);
  const coveredCount = new Map<number, number>();
  let privacyCoveredCells = 0;

  for (const i of grid.habitable) {
    let covered = 0;
    let leaks = false;
    cameras.forEach((camera, index) => {
      if ((fields[index]?.upright[i] ?? 0) < QUALITY_FLOOR) return;
      if ((grid.privacyMax[i] ?? 5) < camera.tech.privacy.intrusion) leaks = true;
      else covered++;
    });
    if (leaks) privacyCoveredCells++;
    if (covered > 0) coveredCount.set(i, covered);
  }

  let coveredCells = 0;
  let overlapCells = 0;
  let worstBlindSpotM = 0;
  for (const i of permitted) {
    const count = coveredCount.get(i) ?? 0;
    if (count > 0) coveredCells++;
    if (count >= 2) overlapCells++;
    if (count === 0) {
      const x = grid.centerX(i);
      const y = grid.centerY(i);
      let nearest = Number.POSITIVE_INFINITY;
      for (const camera of cameras) nearest = Math.min(nearest, Math.hypot(x - camera.placement.pos[0], y - camera.placement.pos[1]));
      worstBlindSpotM = Math.max(worstBlindSpotM, nearest);
    }
  }

  let occlusionCells = 0;
  for (const i of permitted) {
    if ((coveredCount.get(i) ?? 0) > 0) continue;
    const x = grid.centerX(i);
    const y = grid.centerY(i);
    const blocked = cameras.some((camera) => {
      if (!inCameraRangeAndFov(camera.placement, camera.tech, x, y)) return false;
      return traceRay(ctx, camera.placement.pos[0], camera.placement.pos[1], camera.placement.heightM,
        x, y, UPRIGHT_HEIGHT_M, camera.tech.wave, camera.tech.freqGHz).blocked;
    });
    if (blocked) occlusionCells++;
  }

  return {
    cellM,
    cameras: cameras.length,
    permittedCells: permitted.length,
    coveredCells,
    permittedCoverageRatio: permitted.length === 0 ? 0 : round(coveredCells / permitted.length),
    overlapCells,
    overlapRatio: coveredCells === 0 ? 0 : round(overlapCells / coveredCells),
    worstBlindSpotM: round(worstBlindSpotM),
    occlusionCells,
    privacyCoveredCells,
    privacyRespected: privacyCoveredCells === 0,
  };
}
