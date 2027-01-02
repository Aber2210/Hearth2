// Plan = what the planner decided: where each sensor goes, what it costs, and how well needs are met.
import { z } from 'zod';
import { Capability, Point, Rect } from './scene.ts';

export const MOUNTS = [
  'wall', 'ceiling', 'floor', 'table', 'furniture',
  'link-tx', 'link-rx', 'anchor', 'wearable', 'whole-house', 'portal',
] as const;
export const Mount = z.enum(MOUNTS);
export type Mount = z.infer<typeof Mount>;

export const ParamValue = z.union([z.string(), z.number(), z.boolean()]);

export const Placement = z.object({
  id: z.string(),
  techId: z.string(),
  mount: Mount,
  pos: Point,
  heightM: z.number().min(0).default(1),
  /** Facing direction in degrees within the floor plan: 0 = +x, 90 = +y. Direction = (cos, sin). */
  yawDeg: z.number().default(0),
  /** Downward tilt in degrees. */
  tiltDeg: z.number().default(0),
  /** Area covered by zone-type devices (floor mats, bed sensors). */
  region: Rect.optional(),
  furnitureId: z.string().optional(),
  /** Partner placement id for link-type devices. */
  linkTo: z.string().optional(),
  residentId: z.string().optional(),
  params: z.record(z.string(), ParamValue).default({}),
  costCny: z.number().min(0).default(0),
  roomId: z.string().optional(),
});
export type Placement = z.infer<typeof Placement>;

/** Fill in the defaults so tests, planners and simulators can write a placement in one line. */
export function makePlacement(p: Pick<Placement, 'id' | 'techId' | 'mount' | 'pos'> & Partial<Placement>): Placement {
  return {
    heightM: 1,
    yawDeg: 0,
    tiltDeg: 0,
    params: {},
    costCny: 0,
    ...p,
  };
}

export const CoverageMap = z.object({
  capability: Capability,
  cellM: z.number().positive(),
  cols: z.number().int().positive(),
  rows: z.number().int().positive(),
  values: z.array(z.number()),
});
export type CoverageMap = z.infer<typeof CoverageMap>;

export const RequirementScore = z.object({
  requirementId: z.string(),
  /** Fraction of the zone's habitable cells that reach the required level. */
  ratio: z.number().min(0).max(1),
  meanLevel: z.number(),
  sensors: z.array(z.string()),
});
export type RequirementScore = z.infer<typeof RequirementScore>;

export const BomLine = z.object({
  techId: z.string(),
  qty: z.number().int().positive(),
  /** Cost per unit — per square metre of `areaM2` for devices priced by area. */
  unitCostCny: z.number().min(0),
  /** Installation cost of the whole line, summed over its devices; a line total, never a per-unit price. */
  installCny: z.number().min(0),
  /** Total covered area for devices priced per square metre (floor mats). */
  areaM2: z.number().positive().optional(),
});
export type BomLine = z.infer<typeof BomLine>;

export const Plan = z.object({
  schemaVersion: z.literal(1),
  sceneId: z.string(),
  seed: z.number().int(),
  placements: z.array(Placement),
  bom: z.array(BomLine),
  totalCostCny: z.number().min(0),
  requirements: z.array(RequirementScore),
  overallScore: z.number(),
  privacy: z.object({ meanIntrusion: z.number(), violations: z.array(z.string()) }),
  modalityDiversity: z.number().int().min(0),
  warnings: z.array(z.string()).default([]),
  coverage: z.array(CoverageMap).default([]),
  /** Calibration record version whose scales were applied to technology parameters (F2-07). */
  calibrationVersion: z.number().int().positive().optional(),
  elapsedMs: z.number().min(0),
});
export type Plan = z.infer<typeof Plan>;
