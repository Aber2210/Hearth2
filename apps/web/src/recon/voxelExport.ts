// Exportable legend and deterministic JSON summary for the Web 3D voxel/coverage overlay (F3-09/F10, WU-161).
// Pure helpers: no Three.js or DOM, so the legend/export contract is testable under node:test.
import type { Scene } from '@hearth/spec';
import { CAPABILITY_LABEL } from '../lib/text.ts';
import {
  describeVoxelRequirement, heatPaletteColors, type VoxelOverlay, type VoxelPalette,
} from './voxel.ts';

export interface VoxelLegendItem {
  level: number;
  label: string;
  /** CSS hex colour matching `HEAT_COLORS[level]` in `voxel.ts`. */
  color: string;
}

/** Six fused coverage bins (0 = unmonitored/none, 5 = requirement met), colours mirroring `HEAT_COLORS`. */
export const VOXEL_LEGEND: readonly VoxelLegendItem[] = [
  { level: 0, label: '未监测/无覆盖', color: '#607d8b' },
  { level: 1, label: '很弱', color: '#e53935' },
  { level: 2, label: '弱', color: '#ff7043' },
  { level: 3, label: '中等', color: '#ffca28' },
  { level: 4, label: '良好', color: '#9ccc65' },
  { level: 5, label: '达标', color: '#43a047' },
];

/** Legend entries for the requested palette; labels stay fixed, colours follow `heatPaletteColors`. */
export function voxelLegendFor(palette: VoxelPalette = 'default'): VoxelLegendItem[] {
  const colors = heatPaletteColors(palette);
  return VOXEL_LEGEND.map((item, index) => ({
    ...item,
    color: `#${(colors[index] ?? colors[0] ?? 0).toString(16).padStart(6, '0')}`,
  }));
}

export interface VoxelExportTarget {
  index: number;
  x: number;
  y: number;
  h: number;
  state: string;
  field: 'upright' | 'down';
  level: number;
  need: number;
  required: boolean;
  met: boolean;
}

export interface VoxelExportRequirement {
  requirementId: string;
  zoneId: string;
  zoneName: string;
  capability: string;
  capabilityLabel: string;
  minLevel: number;
  targetCount: number;
  met: number;
  ratio: number;
  satisfaction: number;
  label: string;
}

export interface VoxelOverlayExport {
  schemaVersion: 1;
  sceneId: string;
  /** Heat palette used for the legend and the 3D heat layer (WU-164). */
  palette: VoxelPalette;
  filterRequirementId: string | null;
  /** Requested requirement filter ids in caller order; empty when every requirement is active (WU-201). */
  filterRequirementIds: string[];
  stats: {
    cellM: number;
    cols: number;
    rows: number;
    layers: number;
    heightM: number;
    wallVoxels: number;
    furnitureVoxels: number;
    airVoxels: number;
    targetCount: number;
    requiredTargets: number;
    metTargets: number;
    coverageRatio: number;
  };
  legend: VoxelLegendItem[];
  requirements: VoxelExportRequirement[];
  targets: VoxelExportTarget[];
}

/** Build the deterministic object exported from the live 3D overlay, including copies of targets/requirements. */
export function buildVoxelExport(
  scene: Scene,
  overlay: VoxelOverlay,
  palette: VoxelPalette = 'default',
): VoxelOverlayExport {
  const { stats } = overlay;
  const rooms = new Map(scene.rooms.map((room) => [room.id, room.name] as const));
  return {
    schemaVersion: 1,
    sceneId: scene.id,
    palette,
    filterRequirementId: stats.filterRequirementId,
    filterRequirementIds: [...stats.filterRequirementIds],
    stats: {
      cellM: stats.cellM,
      cols: stats.cols,
      rows: stats.rows,
      layers: stats.layers,
      heightM: stats.heightM,
      wallVoxels: stats.wallVoxels,
      furnitureVoxels: stats.furnitureVoxels,
      airVoxels: stats.airVoxels,
      targetCount: stats.targetCount,
      requiredTargets: stats.requiredTargets,
      metTargets: stats.metTargets,
      coverageRatio: stats.requiredTargets === 0 ? 0 : stats.metTargets / stats.requiredTargets,
    },
    legend: voxelLegendFor(palette),
    requirements: stats.requirements.map((item) => ({
      requirementId: item.requirementId,
      zoneId: item.zoneId,
      zoneName: rooms.get(item.zoneId) ?? item.zoneId,
      capability: item.capability,
      capabilityLabel: CAPABILITY_LABEL[item.capability],
      minLevel: item.minLevel,
      targetCount: item.targetCount,
      met: item.met,
      ratio: item.ratio,
      satisfaction: item.satisfaction,
      label: describeVoxelRequirement(scene, item),
    })),
    targets: overlay.targets.map((target) => ({
      index: target.index,
      x: target.x,
      y: target.y,
      h: target.h,
      state: target.state,
      field: target.field,
      level: target.level,
      need: target.need,
      required: target.required,
      met: target.met,
    })),
  };
}

/** Pretty-printed 2-space JSON for download; key order and rounding are fixed by construction. */
export function serializeVoxelOverlay(
  scene: Scene,
  overlay: VoxelOverlay,
  palette: VoxelPalette = 'default',
): string {
  return JSON.stringify(buildVoxelExport(scene, overlay, palette), null, 2);
}

/** Stable ASCII download filename, suffixed with the single filter id or the combined requested ids (WU-201). */
export function voxelExportFileName(scene: Scene, overlay: VoxelOverlay): string {
  const safe = (value: string): string => value.replace(/[^A-Za-z0-9_-]+/g, '_').replace(/^_+|_+$/g, '') || 'scene';
  const base = `${safe(scene.id)}-voxel-overlay`;
  const filter = overlay.stats.filterRequirementId;
  if (filter !== null) return `${base}-${safe(filter)}.json`;
  const filters = overlay.stats.filterRequirementIds;
  return filters.length === 0 ? `${base}.json` : `${base}-${safe(filters.join('+'))}.json`;
}

/** Target counts per fused 0–5 level bin, bucketed like `voxelLayer.ts` (ignores non-finite levels; WU-181). */
export function voxelLevelCounts(overlay: VoxelOverlay): number[] {
  const counts = [0, 0, 0, 0, 0, 0];
  for (const target of overlay.targets) {
    if (!Number.isFinite(target.level)) continue;
    const bin = Math.max(0, Math.min(5, Math.round(target.level)));
    counts[bin] = (counts[bin] ?? 0) + 1;
  }
  return counts;
}

/** Chinese labels for the four body-target states used by the 3D overlay (WU-200). */
export const VOXEL_TARGET_STATE_LABEL: Record<string, string> = {
  standing: '站立', sitting: '坐姿', 'lying-floor': '地面躺卧', 'lying-rest': '家具上躺卧',
};

export interface VoxelTargetLabel {
  key: string;
  index: number;
  text: string;
}

/** Per-target numeric annotation lines in overlay order (WU-200); DOM list only, not 3D world-space labels. */
export function voxelTargetLabels(overlay: VoxelOverlay): VoxelTargetLabel[] {
  return overlay.targets.map((target) => {
    const state = VOXEL_TARGET_STATE_LABEL[target.state] ?? target.state;
    const level = Number.isFinite(target.level) ? target.level.toFixed(1) : '—';
    const outcome = !target.required ? '未监护' : target.met ? '达标' : '未达标';
    return {
      key: `${target.index}-${target.x}-${target.y}-${target.h}`,
      index: target.index,
      text: `目标 #${target.index} · ${state} · (${target.x.toFixed(1)}, ${target.y.toFixed(1)}, h=${target.h.toFixed(1)} m) · 等级 ${level} / 需 ${target.need} · ${outcome}`,
    };
  });
}

/** Header for the per-target 3D coverage CSV download (WU-257). */
export const VOXEL_TARGET_CSV_HEADER = ['index', 'x', 'y', 'h', 'state', 'stateLabel', 'field', 'level', 'need', 'required', 'met'] as const;

const csvCell = (value: string | number | boolean): string => {
  const text = String(value);
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
};

/** RFC 4180 CSV of overlay targets in overlay order (CRLF, trailing CRLF, header always present; WU-257). */
export function serializeVoxelTargetsCsv(overlay: VoxelOverlay): string {
  const rows = overlay.targets.map((target) => [
    target.index,
    target.x,
    target.y,
    target.h,
    target.state,
    VOXEL_TARGET_STATE_LABEL[target.state] ?? target.state,
    target.field,
    Number.isFinite(target.level) ? target.level : '',
    target.need,
    target.required,
    target.met,
  ].map(csvCell).join(','));
  return `${[VOXEL_TARGET_CSV_HEADER.join(','), ...rows].join('\r\n')}\r\n`;
}

/** CSV filename sharing the JSON export's scene/filter suffix rules, with `.csv` extension (WU-257). */
export function voxelTargetsCsvFileName(scene: Scene, overlay: VoxelOverlay): string {
  return voxelExportFileName(scene, overlay).replace(/\.json$/, '.csv');
}
