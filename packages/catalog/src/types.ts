// Shape of one entry in the sensing-technology catalog. Types are inferred from the schema so data is checked at load.
import { z } from 'zod';
import { CAPABILITIES, MOUNTS } from '@hearth/spec';

const level = z.number().int().min(1).max(5);
const unit = z.number().min(0).max(1);
const positive = z.number().positive();
const nonNegative = z.number().nonnegative();
const range = { nominalRangeM: positive, maxRangeM: positive };

export const MODALITIES = ['rf', 'optical', 'acoustic', 'mechanical', 'electrical', 'structural'] as const;
export type Modality = (typeof MODALITIES)[number];

/** What kind of physical quantity the sensor reads; decides which materials and which noise stop it. */
export const WAVES = ['radio', 'light', 'heat', 'sound', 'contact', 'field', 'none'] as const;
export const Wave = z.enum(WAVES);
export type Wave = z.infer<typeof Wave>;

/** How a sensor's reach is modelled — one formula per shape lives in @hearth/physics. */
export const CoverageModel = z.discriminatedUnion('type', [
  z.object({ type: z.literal('cone'), fovDeg: positive.max(360), vfovDeg: positive.max(180), ...range, lossBudgetDb: nonNegative }),
  z.object({ type: z.literal('ceiling'), fovDeg: positive.max(360), ...range, lossBudgetDb: nonNegative }),
  z.object({ type: z.literal('link'), sensingWidthM: positive, maxLinkM: positive, lossBudgetDb: nonNegative }),
  z.object({ type: z.literal('radial'), ...range, lossBudgetDb: nonNegative }),
  z.object({ type: z.literal('zone') }),
  z.object({ type: z.literal('structural'), ...range }),
  z.object({ type: z.literal('anchor'), ...range, lossBudgetDb: nonNegative }),
  z.object({ type: z.literal('personal') }),
  z.object({ type: z.literal('house') }),
  z.object({ type: z.literal('portal') }),
]);

/** Parameters that field observations may calibrate (F2-07). */
export const CALIBRATION_PARAMETERS = ['range', 'linkRange', 'sigmaM', 'rrBpm', 'hrBpm'] as const;
export type CalibrationParameter = (typeof CALIBRATION_PARAMETERS)[number];

const CalibratedParameter = z.object({
  scale: positive,
  samples: z.number().int().positive(),
  confidence: unit,
  /** Calibration record version at which this scale was fitted. */
  version: z.number().int().positive(),
});

/** Provenance for parameters updated from measured data; uncalibrated entries omit it. */
export const TechCalibration = z.object({
  source: z.literal('calibration'),
  version: z.number().int().positive(),
  parentVersion: z.number().int().positive().optional(),
  at: z.string().optional(),
  parameters: z.partialRecord(z.enum(CALIBRATION_PARAMETERS), CalibratedParameter),
});
export type TechCalibration = z.infer<typeof TechCalibration>;

export const Tech = z.object({
  id: z.string().regex(/^[a-z0-9-]+$/),
  name: z.string(),
  nameEn: z.string(),
  summary: z.string(),
  modality: z.enum(MODALITIES),
  /** cots = mass-produced and purchasable; diy = buildable from dev boards; emerging / research need an explicit opt-in. */
  availability: z.enum(['cots', 'diy', 'research', 'emerging']),
  /** How much to trust the numbers in this entry (they are planning estimates, see SRS F2-07). */
  confidence: z.enum(['high', 'medium', 'low']),
  /** Radio centre frequency in GHz; selects the wall-attenuation column. */
  freqGHz: positive.optional(),
  wave: Wave,
  coverage: CoverageModel,
  /** Intrinsic capability level (1–5) under ideal conditions; omitted = 0. */
  caps: z.partialRecord(z.enum(CAPABILITIES), level),
  /** Best-case 1σ localisation error in metres. */
  sigmaM: positive.optional(),
  vitalsErr: z.object({ rrBpm: positive, hrBpm: positive.optional() }).optional(),
  /** Relative quality for a target that is walking / still / lying down. */
  detects: z.object({ moving: unit, still: unit, lying: unit }),
  /** Only senses people carrying this sensor's tag or device. */
  tagged: z.boolean(),
  /** Share of time the tag or device is actually worn (0–1); the weak point of everything that must be worn. */
  adherence: unit.default(1),
  rateHz: positive,
  latencyMs: nonNegative,
  mounts: z.array(z.enum(MOUNTS)).min(1),
  cost: z.object({
    unitCny: z.tuple([nonNegative, nonNegative]),
    installCny: nonNegative,
    /** Unit cost is quoted per square metre of covered region. */
    perM2: z.boolean(),
  }),
  power: z.object({ kind: z.enum(['battery', 'wired', 'passive']), watts: nonNegative }),
  privacy: z.object({ intrusion: level, covertness: level, identifiable: z.boolean(), raw: z.string() }),
  /** Radar dimensions inherited from the v8 workbench (1–5). */
  attributes: z.object({ throughWall: level, resolution: level }),
  /** Present once measured observations have been regressed into this entry (F2-07). */
  calibration: TechCalibration.optional(),
  notes: z.string().optional(),
});

export type CoverageModel = z.infer<typeof CoverageModel>;
export type Tech = z.infer<typeof Tech>;
/** What a catalog entry must supply; fields with schema defaults may be omitted. */
export type TechInput = z.input<typeof Tech>;
