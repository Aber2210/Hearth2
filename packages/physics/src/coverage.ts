// From single links to maps: one sensor's quality over every cell, then per-capability level maps.
import type { TechType } from '@hearth/catalog';
import type { Capability, Point, Placement } from '@hearth/spec';
import type { PhysicsContext } from './context.ts';
import { CELL_REST, DOWN_HEIGHT_M, UPRIGHT_HEIGHT_M } from './grid.ts';
import { evaluateLink } from './link.ts';
import { pointInPolygon } from './geom.ts';

/** Links weaker than this are treated as absent: too unreliable to count. */
export const QUALITY_FLOOR = 0.15;
/** How much a second, independent sensor adds on top of the better one. */
export const FUSION_BONUS = 0.25;

/** Body-centre height of someone sitting on a bed or sofa, above the furniture top. */
export const SITTING_ON_FURNITURE_M = 0.45;
/** Body-centre height of someone lying on a bed or sofa, above the furniture top. */
export const LYING_ON_FURNITURE_M = 0.15;

export interface SensorField {
  /** Quality per cell for an upright person (walkable cells; sitting height on rest cells). */
  upright: Float32Array;
  /** Quality per cell for a person lying down (on the floor, or on the furniture they rest on). */
  down: Float32Array;
}

/** Evaluate one sensor over the whole grid. Uniform shapes are filled without tracing. */
export function sensorField(ctx: PhysicsContext, p: Placement, tech: TechType, partner?: Point): SensorField {
  const g = ctx.grid;
  const n = g.cols * g.rows;
  const upright = new Float32Array(n);
  const down = new Float32Array(n);
  const shape = tech.coverage.type;
  if (shape === 'personal' || shape === 'house') {
    // These go wherever life happens; how often a worn device is actually worn is applied in levelMap().
    for (const i of g.habitable) {
      upright[i] = 1;
      down[i] = 1;
    }
    return { upright, down };
  }
  for (const i of g.habitable) {
    const x = g.centerX(i);
    const y = g.centerY(i);
    if (g.kind[i] === CELL_REST) {
      const top = g.restHeight[i] ?? 0;
      upright[i] = evaluateLink(ctx, p, tech, { x, y, h: top + SITTING_ON_FURNITURE_M }, partner).q;
      down[i] = evaluateLink(ctx, p, tech, { x, y, h: top + LYING_ON_FURNITURE_M }, partner).q;
    } else {
      upright[i] = evaluateLink(ctx, p, tech, { x, y, h: UPRIGHT_HEIGHT_M }, partner).q;
      down[i] = evaluateLink(ctx, p, tech, { x, y, h: DOWN_HEIGHT_M }, partner).q;
    }
  }
  return { upright, down };
}

export interface CapabilityUse {
  field: 'upright' | 'down';
  motion: 'still' | 'moving' | 'lying';
}

/** Which body state each capability is judged on. Care is about a person who may be still; security about one who moves. */
export const CAPABILITY_USES: Record<Capability, readonly CapabilityUse[]> = {
  presence: [{ field: 'upright', motion: 'still' }],
  intrusion: [{ field: 'upright', motion: 'moving' }],
  localization: [{ field: 'upright', motion: 'still' }, { field: 'upright', motion: 'moving' }],
  tracking: [{ field: 'upright', motion: 'still' }, { field: 'upright', motion: 'moving' }],
  counting: [{ field: 'upright', motion: 'still' }, { field: 'upright', motion: 'moving' }],
  identification: [{ field: 'upright', motion: 'still' }, { field: 'upright', motion: 'moving' }],
  posture: [{ field: 'upright', motion: 'still' }, { field: 'upright', motion: 'moving' }],
  gait: [{ field: 'upright', motion: 'moving' }],
  fall: [{ field: 'down', motion: 'lying' }],
  breathing: [{ field: 'upright', motion: 'still' }, { field: 'down', motion: 'lying' }],
  heartRate: [{ field: 'upright', motion: 'still' }, { field: 'down', motion: 'lying' }],
};

/** Capability level (0–5) per cell for one sensor: intrinsic level × link quality × how well it sees that body state × adherence. */
export function levelMap(field: SensorField, tech: TechType, cap: Capability): Float32Array {
  const n = field.upright.length;
  const out = new Float32Array(n);
  const intrinsic = tech.caps[cap] ?? 0;
  // Someone who carries no tag is invisible to a tag-based system, so it can never report an intruder.
  if (intrinsic === 0 || (cap === 'intrusion' && tech.tagged)) return out;
  const uses = CAPABILITY_USES[cap];
  for (let i = 0; i < n; i++) {
    let best = 0;
    for (const use of uses) {
      const q = (use.field === 'upright' ? field.upright[i] : field.down[i]) ?? 0;
      best = Math.max(best, q * tech.detects[use.motion]);
    }
    // Adherence discounts everything that only works while it is worn.
    out[i] = best < QUALITY_FLOOR ? 0 : intrinsic * best * tech.adherence;
  }
  return out;
}

/** Fold another sensor's levels into `out`: the better sensor counts in full, the second adds a bonus. */
export function fuseLevels(out: Float32Array, incoming: Float32Array): void {
  for (let i = 0; i < out.length; i++) {
    const a = out[i] ?? 0;
    const b = incoming[i] ?? 0;
    out[i] = Math.min(5, Math.max(a, b) + FUSION_BONUS * Math.min(a, b));
  }
}

/**
 * Privacy zones this sensor could observe despite their ceiling. Link quality masks those cells — the system
 * drops the data — but a placement that can see into a zone at all is worth avoiding, and reporting when it is
 * chosen anyway. Returns the ids of the zones reached, in scene order.
 */
export function privacyExposure(ctx: PhysicsContext, p: Placement, tech: TechType, partner?: Point): string[] {
  // A worn device goes wherever its wearer goes, by their consent; a whole-home meter reads the wiring, not people.
  const shape = tech.coverage.type;
  if (shape === 'personal' || shape === 'house') return [];
  const g = ctx.grid;
  const open: PhysicsContext = { ...ctx, privacy: [] };
  const out: string[] = [];
  for (const zone of ctx.scene.privacyZones) {
    if (zone.maxIntrusion >= tech.privacy.intrusion) continue;
    let reached = false;
    for (const i of g.habitable) {
      const x = g.centerX(i);
      const y = g.centerY(i);
      if (!pointInPolygon(x, y, zone.polygon)) continue;
      const base = g.kind[i] === CELL_REST ? (g.restHeight[i] ?? 0) : 0;
      for (const h of [base + LYING_ON_FURNITURE_M, base + SITTING_ON_FURNITURE_M, UPRIGHT_HEIGHT_M]) {
        if (evaluateLink(open, p, tech, { x, y, h }, partner).q >= QUALITY_FLOOR) {
          reached = true;
          break;
        }
      }
      if (reached) break;
    }
    if (reached) out.push(zone.id);
  }
  return out;
}
