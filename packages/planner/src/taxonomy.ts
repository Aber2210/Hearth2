// Technology taxonomy used by the solution-family and modality-specific argumentation (F16-05 / F16-06).
import type { TechType } from '@hearth/catalog';

/** Imaging cameras: visible, depth, event and THz imagers. The camera family requires household consent. */
export const CAMERA_TECH_IDS: ReadonlySet<string> = new Set(['rgb-camera', 'tof-depth', 'event-camera', 'thz']);

/** Every imaging optical technology, including thermal imagers and LiDAR, excluded from the "no imaging" family. */
export const IMAGING_TECH_IDS: ReadonlySet<string> = new Set([...CAMERA_TECH_IDS, 'thermal-ir', 'lidar']);

export function isCameraTech(tech: TechType): boolean {
  return CAMERA_TECH_IDS.has(tech.id);
}

export function isImagingTech(tech: TechType): boolean {
  return IMAGING_TECH_IDS.has(tech.id);
}

/** Radio technologies rated as actually penetrating walls (catalog throughWall dimension 4–5). */
export function isThroughWallTech(tech: TechType): boolean {
  return tech.modality === 'rf' && tech.attributes.throughWall >= 4;
}
