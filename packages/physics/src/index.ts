// @hearth/physics — link quality between sensors and bodies, and the maps built from it.
// Public entry: other packages import from '@hearth/physics' only.
export { angleDiffDeg, distPointSeg, pointInPolygon, pointInRect, segRectHit, segSegHit } from './geom.ts';
export type { SegmentHit } from './geom.ts';
export {
  buildGrid, zoneCells,
  CELL_BLOCKED, CELL_REST, CELL_VOID, CELL_WALK, DOWN_HEIGHT_M, UPRIGHT_HEIGHT_M,
} from './grid.ts';
export type { NavGrid } from './grid.ts';
export { buildContext, privacyMaxAt } from './context.ts';
export type { PhysicsContext, PrivacyMask } from './context.ts';
export { traceRay } from './trace.ts';
export type { RayTrace } from './trace.ts';
export { evaluateLink, clamp01, PORTAL_RADIUS_M } from './link.ts';
export type { LinkQuality, Target } from './link.ts';
export { sensorField, levelMap, fuseLevels, privacyExposure, QUALITY_FLOOR, FUSION_BONUS, CAPABILITY_USES } from './coverage.ts';
export type { SensorField, CapabilityUse } from './coverage.ts';
export {
  buildVolumeModel, occupancyAt, volumeVoxelAt, isVolumeAir, volumeSummary,
  VOL_EMPTY, VOL_WALL, VOL_FURNITURE, VOL_OUTSIDE,
} from './volume.ts';
export type { RoomVolume, VolumeModel, VolumeSummary } from './volume.ts';
export {
  buildVolumeTargets, volumeLinkQualities, volumeLevelMap, volumeSensorLevels, targetIndicesForRequirement,
} from './volumeCoverage.ts';
export type { TargetState, VolumeTarget, VolumeSensorLevels } from './volumeCoverage.ts';
