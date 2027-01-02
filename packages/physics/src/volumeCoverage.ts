// 3D coverage: body targets in free air of the voxel model and per-capability levels from the link physics.
import { CAPABILITIES, type Capability, type Placement, type Point, type Requirement } from '@hearth/spec';
import type { TechType } from '@hearth/catalog';
import {
  CAPABILITY_USES, LYING_ON_FURNITURE_M, QUALITY_FLOOR, SITTING_ON_FURNITURE_M,
} from './coverage.ts';
import type { PhysicsContext } from './context.ts';
import { CELL_REST, CELL_WALK, DOWN_HEIGHT_M, UPRIGHT_HEIGHT_M, zoneCells } from './grid.ts';
import { evaluateLink } from './link.ts';
import { occupancyAt, VOL_EMPTY, type VolumeModel } from './volume.ts';

/** A pose a person can be in, tied to the sensor field (upright / lying) it is judged on. */
export type TargetState = 'standing' | 'sitting' | 'lying-floor' | 'lying-rest';

export interface VolumeTarget {
  /** Position in the target array (also the index into quality and level arrays). */
  index: number;
  x: number;
  y: number;
  /** Body-centre height above the floor, in metres. */
  h: number;
  state: TargetState;
  field: 'upright' | 'down';
  /** Grid column this target belongs to. */
  column: number;
  roomIndex: number;
  /** Height of the surface the person is on (0 for the floor, furniture top otherwise). */
  surfaceM: number;
}

/**
 * Body targets in free air: standing and lying on the floor for walkable columns, sitting and lying on
 * furniture tops for rest columns. Targets swallowed by a wall or furniture voxel are skipped.
 */
export function buildVolumeTargets(ctx: PhysicsContext, model: VolumeModel): VolumeTarget[] {
  const g = ctx.grid;
  if (g.cols !== model.cols || g.rows !== model.rows || Math.abs(g.cellM - model.cellM) > 1e-9) {
    throw new Error('体素模型与网格尺寸不一致');
  }
  const out: VolumeTarget[] = [];
  const add = (
    column: number, x: number, y: number, h: number,
    state: TargetState, field: 'upright' | 'down', surfaceM: number, roomIndex: number,
  ) => {
    if (occupancyAt(model, x, y, h) !== VOL_EMPTY) return;
    out.push({ index: out.length, x, y, h, state, field, column, roomIndex, surfaceM });
  };
  for (const i of g.habitable) {
    const x = g.centerX(i);
    const y = g.centerY(i);
    const roomIndex = g.room[i] ?? -1;
    if (g.kind[i] === CELL_REST) {
      const top = g.restHeight[i] ?? 0;
      add(i, x, y, top + SITTING_ON_FURNITURE_M, 'sitting', 'upright', top, roomIndex);
      add(i, x, y, top + LYING_ON_FURNITURE_M, 'lying-rest', 'down', top, roomIndex);
    } else if (g.kind[i] === CELL_WALK) {
      add(i, x, y, UPRIGHT_HEIGHT_M, 'standing', 'upright', 0, roomIndex);
      add(i, x, y, DOWN_HEIGHT_M, 'lying-floor', 'down', 0, roomIndex);
    }
  }
  return out;
}

/** Link quality from one sensor to every target; 1 for worn / whole-home devices, like sensorField does. */
export function volumeLinkQualities(
  ctx: PhysicsContext, model: VolumeModel, p: Placement, tech: TechType, targets: readonly VolumeTarget[], partner?: Point,
): Float32Array {
  const out = new Float32Array(targets.length);
  const shape = tech.coverage.type;
  for (let i = 0; i < targets.length; i++) {
    const t = targets[i];
    if (!t || occupancyAt(model, t.x, t.y, t.h) !== VOL_EMPTY) continue;
    out[i] = shape === 'personal' || shape === 'house'
      ? 1
      : evaluateLink(ctx, p, tech, { x: t.x, y: t.y, h: t.h }, partner).q;
  }
  return out;
}

/** Capability level (0–5) per target from precomputed link qualities; same formula as levelMap(). */
export function volumeLevelMap(
  qualities: Float32Array, tech: TechType, cap: Capability, targets: readonly VolumeTarget[],
): Float32Array {
  const out = new Float32Array(targets.length);
  const intrinsic = tech.caps[cap] ?? 0;
  if (intrinsic === 0 || (cap === 'intrusion' && tech.tagged)) return out;
  const uses = CAPABILITY_USES[cap];
  for (let i = 0; i < targets.length; i++) {
    const t = targets[i];
    if (!t) continue;
    const q = qualities[i] ?? 0;
    let best = 0;
    for (const use of uses) {
      if (use.field !== t.field) continue;
      best = Math.max(best, q * tech.detects[use.motion]);
    }
    out[i] = best < QUALITY_FLOOR ? 0 : intrinsic * best * tech.adherence;
  }
  return out;
}

export interface VolumeSensorLevels {
  /** Link quality per target, before the quality floor. */
  quality: Float32Array;
  /** Capability level per target, one entry per capability the technology can sense. */
  levels: Map<Capability, Float32Array>;
}

/** Evaluate one sensor over the 3D targets: its quality and its level map for every capability. */
export function volumeSensorLevels(
  ctx: PhysicsContext, model: VolumeModel, p: Placement, tech: TechType, targets: readonly VolumeTarget[], partner?: Point,
): VolumeSensorLevels {
  const quality = volumeLinkQualities(ctx, model, p, tech, targets, partner);
  const levels = new Map<Capability, Float32Array>();
  for (const cap of CAPABILITIES) {
    if ((tech.caps[cap] ?? 0) === 0) continue;
    levels.set(cap, volumeLevelMap(quality, tech, cap, targets));
  }
  return { quality, levels };
}

/**
 * Indices of the targets a requirement is judged on: the capability's own field(s) only (an upright-only
 * need is not judged on lying targets that could never report it), falls on the floor, vitals on rest poses.
 */
export function targetIndicesForRequirement(
  ctx: PhysicsContext, req: Requirement, targets: readonly VolumeTarget[],
): number[] {
  const allowed = new Set<number>();
  for (const i of zoneCells(ctx.grid, ctx.scene, req.zoneId)) allowed.add(i);
  let chosen = targets.filter((t) => allowed.has(t.column));
  if (req.capability === 'fall') {
    chosen = chosen.filter((t) => t.state === 'lying-floor');
  } else if (req.capability === 'breathing' || req.capability === 'heartRate') {
    const rest = chosen.filter((t) => t.state === 'sitting' || t.state === 'lying-rest');
    if (rest.length > 0) chosen = rest;
  }
  const uses = CAPABILITY_USES[req.capability];
  const upright = uses.some((u) => u.field === 'upright');
  const down = uses.some((u) => u.field === 'down');
  if (upright !== down) {
    const wanted = upright ? 'upright' : 'down';
    chosen = chosen.filter((t) => t.field === wanted);
  }
  return chosen.map((t) => t.index);
}
