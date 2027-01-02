// 3D voxel and coverage heat overlay for the Web reconstruction view (F3-09 / F10, WU-149): the WU-148 voxel
// model as instanced cells, and each plan's fused 3D target levels per monitored requirement, all pure.
import { getTech, type TechType } from '@hearth/catalog';
import {
  VOL_EMPTY, VOL_FURNITURE, VOL_WALL, buildContext, buildVolumeModel, buildVolumeTargets, fuseLevels,
  targetIndicesForRequirement, volumeLevelMap, volumeLinkQualities,
  type TargetState,
} from '@hearth/physics';
import type { Capability, Placement, Plan, Point, Scene } from '@hearth/spec';
import { CAPABILITY_LABEL } from '../lib/text.ts';

/** Voxel and evaluation grid used by the Web overlay; coarse enough that the main thread stays responsive. */
export const VOXEL_VIEW_CELL_M = 0.5;

/** Heat colours for fused levels 0–5: unmonitored grey, then red-orange to green as coverage grows. */
export const HEAT_COLORS = [0x607d8b, 0xe53935, 0xff7043, 0xffca28, 0x9ccc65, 0x43a047] as const;

/** Colour-vision-safe alternative (WU-164): Okabe-Ito hues avoid pairing red and green alone. */
export type VoxelPalette = 'default' | 'colorblind';

export const VOXEL_PALETTE_LABEL: Record<VoxelPalette, string> = {
  default: '默认色阶',
  colorblind: '色盲友好',
};

/** Grey → vermilion → orange → yellow → sky blue → bluish green (Okabe-Ito). */
export const HEAT_COLORS_COLORBLIND = [0x999999, 0xd55e00, 0xe69f00, 0xf0e442, 0x56b4e9, 0x009e73] as const;

/** The six heat bins for a palette; unknown values fall back to the default palette. */
export function heatPaletteColors(palette: VoxelPalette = 'default'): readonly number[] {
  return palette === 'colorblind' ? HEAT_COLORS_COLORBLIND : HEAT_COLORS;
}

/** Colour for a fused 0–5 level in the chosen palette; invalid levels clamp to bin 0. */
export function heatColor(level: number, palette: VoxelPalette = 'default'): number {
  const colors = heatPaletteColors(palette);
  if (!Number.isFinite(level)) return colors[0] ?? 0;
  const bin = Math.max(0, Math.min(5, Math.round(level)));
  return colors[bin] ?? colors[0] ?? 0;
}

export interface VoxelOverlayCell {
  ix: number;
  iy: number;
  iz: number;
  kind: 'wall' | 'furniture';
}

export interface VoxelOverlayTarget {
  index: number;
  x: number;
  y: number;
  /** Body-centre height above the floor, metres. */
  h: number;
  state: TargetState;
  field: 'upright' | 'down';
  /** Highest fused level among the requirements that judge this target (0–5). */
  level: number;
  /** Highest required level among those requirements. */
  need: number;
  /** True when at least one monitored requirement is judged on this target. */
  required: boolean;
  /** True when every requirement judging this target reaches its own minimum level. */
  met: boolean;
}

export interface VoxelRequirementSummary {
  requirementId: string;
  capability: Capability;
  zoneId: string;
  minLevel: number;
  targetCount: number;
  met: number;
  ratio: number;
  satisfaction: number;
}

export interface VoxelOverlayStats {
  cellM: number;
  cols: number;
  rows: number;
  layers: number;
  heightM: number;
  totalVoxels: number;
  wallVoxels: number;
  furnitureVoxels: number;
  airVoxels: number;
  targetCount: number;
  /** Targets that at least one monitored requirement is judged on. */
  requiredTargets: number;
  /** Required targets where every judging requirement meets its minimum level. */
  metTargets: number;
  /** Requirement id the overlay is filtered to, or null when every requirement is active (WU-158). */
  filterRequirementId: string | null;
  /** Requested requirement filter ids in caller order without duplicates; empty when every requirement is active (WU-201). */
  filterRequirementIds: string[];
  requirements: VoxelRequirementSummary[];
}

export interface VoxelOverlay {
  cells: VoxelOverlayCell[];
  targets: VoxelOverlayTarget[];
  stats: VoxelOverlayStats;
}

/** Label for a requirement option in the 3D overlay filter: room, capability, level and met share. */
export function describeVoxelRequirement(scene: Scene, item: VoxelRequirementSummary): string {
  const room = scene.rooms.find((candidate) => candidate.id === item.zoneId)?.name ?? item.zoneId;
  return `${room} · ${CAPABILITY_LABEL[item.capability]} ≥ ${item.minLevel}（达标 ${Math.round(item.ratio * 100)}%，${item.met}/${item.targetCount}）`;
}

/** Same credit curve as the planner: nothing below half the requirement, full at the requirement. */
const credit = (level: number, need: number): number => Math.min(Math.max((level / need - 0.5) / 0.5, 0), 1);

/** The transmitter end of a link-type placement: its linked placement, else the home's WiFi router. */
function partnerOf(scene: Scene, placement: Placement, tech: TechType, byId: Map<string, Placement>): Point | undefined {
  if (tech.coverage.type !== 'link') return undefined;
  const linked = placement.linkTo === undefined ? undefined : byId.get(placement.linkTo);
  if (linked) return linked.pos;
  return scene.interference.find((source) => source.kind === 'wifi-ap')?.pos;
}

/** Requested requirement filter ids in caller order without duplicates; null/empty selects every requirement (WU-201). */
export function normalizeVoxelRequirementIds(filter: string | readonly string[] | null | undefined): string[] {
  if (filter === null || filter === undefined) return [];
  const ids: string[] = [];
  for (const id of typeof filter === 'string' ? [filter] : filter) {
    if (!ids.includes(id)) ids.push(id);
  }
  return ids;
}

/**
 * Build the Web 3D overlay for a scene and (optional) plan: solid wall/furniture voxels from the WU-148
 * model, plus every 3D body target with the fused level of the requirements that monitor it. With one
 * `requirementId` (WU-158) or a non-empty array of ids (WU-201), only the requested requirements judge
 * targets and contribute required/met counts; a target is required when any requested requirement judges
 * it, its level/need are the maxima over those requirements and it is met when all of them are met.
 */
export function buildVoxelOverlay(
  scene: Scene,
  plan: Plan | null,
  cellM = VOXEL_VIEW_CELL_M,
  requirementId: string | readonly string[] | null = null,
): VoxelOverlay {
  if (!Number.isFinite(cellM) || cellM <= 0) throw new Error('cellM 必须是大于 0 的有限数');
  const filterIds = normalizeVoxelRequirementIds(requirementId);
  const singleFilterId = typeof requirementId === 'string' ? requirementId : null;
  const ctx = buildContext(scene, cellM);
  const model = buildVolumeModel(scene, cellM);
  const targets = buildVolumeTargets(ctx, model);

  const cells: VoxelOverlayCell[] = [];
  for (let iy = 0; iy < model.rows; iy++) {
    for (let ix = 0; ix < model.cols; ix++) {
      const base = (iy * model.cols + ix) * model.layers;
      for (let iz = 0; iz < model.layers; iz++) {
        const kind = model.kind[base + iz] ?? VOL_EMPTY;
        if (kind === VOL_WALL) cells.push({ ix, iy, iz, kind: 'wall' });
        else if (kind === VOL_FURNITURE) cells.push({ ix, iy, iz, kind: 'furniture' });
      }
    }
  }

  const capabilities = Array.from(new Set(scene.requirements.map((req) => req.capability)));
  const fused = new Map<Capability, Float32Array>();
  for (const cap of capabilities) fused.set(cap, new Float32Array(targets.length));

  const placements = plan?.placements ?? [];
  const byId = new Map(placements.map((placement) => [placement.id, placement] as const));
  for (const placement of placements) {
    const tech = getTech(placement.techId);
    if (!tech) continue;
    const wanted = capabilities.filter((cap) => (tech.caps[cap] ?? 0) > 0);
    if (wanted.length === 0) continue;
    const quality = volumeLinkQualities(ctx, model, placement, tech, targets, partnerOf(scene, placement, tech, byId));
    for (const cap of wanted) {
      const out = fused.get(cap);
      if (!out) continue;
      fuseLevels(out, volumeLevelMap(quality, tech, cap, targets));
    }
  }

  const targetReqs: Array<Array<{ cap: Capability; minLevel: number }>> = targets.map(() => []);
  const requirements: VoxelRequirementSummary[] = [];
  for (const req of scene.requirements) {
    const ids = targetIndicesForRequirement(ctx, req, targets);
    const levels = fused.get(req.capability);
    let met = 0;
    let sum = 0;
    const active = filterIds.length === 0 || filterIds.includes(req.id);
    for (const i of ids) {
      const level = levels?.[i] ?? 0;
      if (level >= req.minLevel) met++;
      sum += credit(level, req.minLevel);
      if (active) targetReqs[i]?.push({ cap: req.capability, minLevel: req.minLevel });
    }
    requirements.push({
      requirementId: req.id,
      capability: req.capability,
      zoneId: req.zoneId,
      minLevel: req.minLevel,
      targetCount: ids.length,
      met,
      ratio: ids.length === 0 ? 0 : met / ids.length,
      satisfaction: ids.length === 0 ? 0 : sum / ids.length,
    });
  }

  const overlayTargets: VoxelOverlayTarget[] = targets.map((target) => {
    const entries = targetReqs[target.index] ?? [];
    let level = 0;
    let need = 0;
    let allMet = true;
    for (const entry of entries) {
      const l = fused.get(entry.cap)?.[target.index] ?? 0;
      if (l > level) level = l;
      if (entry.minLevel > need) need = entry.minLevel;
      if (l < entry.minLevel) allMet = false;
    }
    const required = entries.length > 0;
    return {
      index: target.index,
      x: target.x,
      y: target.y,
      h: target.h,
      state: target.state,
      field: target.field,
      level,
      need,
      required,
      met: required && allMet,
    };
  });
  const requiredTargets = overlayTargets.filter((target) => target.required).length;
  const metTargets = overlayTargets.filter((target) => target.met).length;
  return {
    cells,
    targets: overlayTargets,
    stats: {
      cellM: model.cellM,
      cols: model.cols,
      rows: model.rows,
      layers: model.layers,
      heightM: model.heightM,
      totalVoxels: model.totalVoxels,
      wallVoxels: model.wallVoxels,
      furnitureVoxels: model.furnitureVoxels,
      airVoxels: model.airVoxels,
      targetCount: overlayTargets.length,
      requiredTargets,
      metTargets,
      filterRequirementId: singleFilterId,
      filterRequirementIds: filterIds,
      requirements,
    },
  };
}
