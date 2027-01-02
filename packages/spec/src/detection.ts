// One observation from one sensor at one instant — the common shape of every fusion input.
import { z } from 'zod';
import { Point } from './scene.ts';

export const POSTURES = ['standing', 'sitting', 'lying', 'fallen'] as const;
export const Posture = z.enum(POSTURES);
export type Posture = z.infer<typeof Posture>;

export const IDENTITIES = ['resident', 'stranger', 'unknown'] as const;
export const Identity = z.enum(IDENTITIES);
export type Identity = z.infer<typeof Identity>;

const unit = z.number().min(0).max(1);

export const VitalReading = z.object({
  rrBpm: z.number().min(0).optional(),
  hrBpm: z.number().min(0).optional(),
  quality: unit,
});
export type VitalReading = z.infer<typeof VitalReading>;

export const DETECTION_KINDS = ['point', 'blob', 'zone', 'event'] as const;

export const Detection = z.object({
  /** Seconds since the scenario started. */
  t: z.number(),
  sensorId: z.string(),
  techId: z.string(),
  kind: z.enum(DETECTION_KINDS),
  pos: Point,
  /** Height of the observed body point above the floor. */
  heightM: z.number().min(0).default(1),
  vel: Point.optional(),
  posture: Posture.default('standing'),
  identity: Identity.default('unknown'),
  residentId: z.string().optional(),
  confidence: unit,
  vital: VitalReading.optional(),
});
export type Detection = z.infer<typeof Detection>;
