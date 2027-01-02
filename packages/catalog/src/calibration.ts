// Parameter calibration (F2-07/F16-08): regress measured observations into versioned technology parameters.
// Pure and deterministic: no wall clock, no filesystem; the catalog `TECHS` is never mutated.
import { z } from 'zod';
import {
  CALIBRATION_PARAMETERS, Tech,
  type CalibrationParameter, type CoverageModel, type Tech as TechType, type TechCalibration,
} from './types.ts';
import { getTech } from './registry.ts';

export const CALIBRATION_REJECTION_REASONS = [
  'unknown-tech', 'unsupported-parameter', 'invalid-value', 'invalid-weight', 'parameter-unavailable',
] as const;
export type CalibrationRejectionReason = (typeof CALIBRATION_REJECTION_REASONS)[number];

export interface CalibrationObservation {
  techId: string;
  /** One of `CALIBRATION_PARAMETERS`; kept as a string so bad rows are rejected, not thrown. */
  parameter: string;
  /** Model prediction before this regression (positive, in the parameter's unit). */
  predicted: number;
  /** Measured value from the field (positive, same unit). */
  measured: number;
  /** Optional relative weight (positive, default 1). */
  weight?: number;
}

export const CalibratedParameterSchema = z.object({
  techId: z.string(),
  parameter: z.enum(CALIBRATION_PARAMETERS),
  scale: z.number().positive(),
  samples: z.number().int().positive(),
  /** Parametric confidence grows with sample count (0.55 for 1 sample, capped at 0.95). */
  confidence: z.number().min(0).max(1),
  /** Record version at which this scale was fitted; inherited entries keep the older version. */
  version: z.number().int().positive(),
});
export type CalibratedParameter = z.infer<typeof CalibratedParameterSchema>;

export const CalibrationFitSchema = z.object({
  techId: z.string(),
  parameter: z.enum(CALIBRATION_PARAMETERS),
  samples: z.number().int().positive(),
  scale: z.number().positive(),
  rmseBefore: z.number().nonnegative(),
  rmseAfter: z.number().nonnegative(),
  medianAbsErrorBefore: z.number().nonnegative(),
  medianAbsErrorAfter: z.number().nonnegative(),
});
export type CalibrationFit = z.infer<typeof CalibrationFitSchema>;

export const CalibrationRejectionSchema = z.object({
  index: z.number().int().nonnegative(),
  techId: z.string().optional(),
  parameter: z.string().optional(),
  reason: z.enum(CALIBRATION_REJECTION_REASONS),
});
export type CalibrationRejection = z.infer<typeof CalibrationRejectionSchema>;

export const CalibrationRecordSchema = z.object({
  source: z.literal('calibration'),
  version: z.number().int().positive(),
  parentVersion: z.number().int().positive().optional(),
  at: z.string().optional(),
  observations: z.number().int().nonnegative(),
  rejected: z.array(CalibrationRejectionSchema),
  entries: z.array(CalibratedParameterSchema),
  fits: z.array(CalibrationFitSchema),
});
export type CalibrationRecord = z.infer<typeof CalibrationRecordSchema>;

export interface CalibrateOptions {
  /** Earlier record whose entries are inherited and whose version this one follows. */
  previous?: CalibrationRecord;
  /** Optional caller-supplied timestamp; never read from the clock. */
  at?: string;
}

const ObservationInput = z.object({
  techId: z.string(),
  parameter: z.string(),
  predicted: z.number(),
  measured: z.number(),
  weight: z.number().optional(),
});

interface FitRow {
  predicted: number;
  measured: number;
  weight: number;
}

const round = (value: number, digits: number): number => {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
};

const parameterRank = (parameter: CalibrationParameter): number => CALIBRATION_PARAMETERS.indexOf(parameter);

function compareEntries(a: { techId: string; parameter: CalibrationParameter }, b: { techId: string; parameter: CalibrationParameter }): number {
  if (a.techId !== b.techId) return a.techId < b.techId ? -1 : 1;
  return parameterRank(a.parameter) - parameterRank(b.parameter);
}

function median(values: readonly number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const high = sorted[mid] ?? 0;
  if (sorted.length % 2 === 1) return high;
  return ((sorted[mid - 1] ?? high) + high) / 2;
}

/** Whether a catalog entry actually carries the parameter (so an observation for it is meaningful). */
export function supportsCalibrationParameter(tech: TechType, parameter: CalibrationParameter): boolean {
  switch (parameter) {
    case 'range':
      return tech.coverage.type === 'cone' || tech.coverage.type === 'ceiling' || tech.coverage.type === 'radial'
        || tech.coverage.type === 'anchor' || tech.coverage.type === 'structural';
    case 'linkRange':
      return tech.coverage.type === 'link';
    case 'sigmaM':
      return tech.sigmaM !== undefined;
    case 'rrBpm':
      return tech.vitalsErr !== undefined;
    case 'hrBpm':
      return tech.vitalsErr?.hrBpm !== undefined;
  }
}

const confidenceFor = (samples: number): number => round(Math.min(0.95, 0.5 + 0.05 * Math.min(samples, 9)), 4);

const CONFIDENCE_RANK: Record<TechType['confidence'], number> = { low: 0, medium: 1, high: 2 };

/**
 * Fit a multiplicative scale per (tech, parameter) with weighted least squares through the origin:
 * `scale = Σ w·predicted·measured / Σ w·predicted²`. Individual bad observations are recorded in
 * `rejected`; at least one valid observation is required or the call throws.
 */
export function calibrate(observations: readonly CalibrationObservation[], options: CalibrateOptions = {}): CalibrationRecord {
  const rows = z.array(ObservationInput).parse(observations);
  const previous = options.previous === undefined ? undefined : CalibrationRecordSchema.parse(options.previous);
  if (previous !== undefined && previous.entries.some((entry) => entry.version > previous.version)) {
    throw new Error('上一版标定记录存在 version 大于记录版本的条目');
  }
  const rejected: CalibrationRejection[] = [];
  const groups = new Map<string, { techId: string; parameter: CalibrationParameter; rows: FitRow[] }>();
  let valid = 0;
  rows.forEach((obs, index) => {
    const reject = (reason: CalibrationRejectionReason) => {
      rejected.push({
        index, techId: obs.techId, parameter: obs.parameter, reason,
      });
    };
    const tech = getTech(obs.techId);
    if (!tech) return reject('unknown-tech');
    if (!(CALIBRATION_PARAMETERS as readonly string[]).includes(obs.parameter)) return reject('unsupported-parameter');
    const parameter = obs.parameter as CalibrationParameter;
    if (!Number.isFinite(obs.predicted) || !Number.isFinite(obs.measured) || obs.predicted <= 0 || obs.measured <= 0) {
      return reject('invalid-value');
    }
    const weight = obs.weight ?? 1;
    if (!Number.isFinite(weight) || weight <= 0) return reject('invalid-weight');
    if (!supportsCalibrationParameter(tech, parameter)) return reject('parameter-unavailable');
    const key = `${obs.techId}\u0000${parameter}`;
    const group = groups.get(key) ?? { techId: obs.techId, parameter, rows: [] };
    group.rows.push({ predicted: obs.predicted, measured: obs.measured, weight });
    groups.set(key, group);
    valid += 1;
  });
  if (valid === 0) throw new Error('标定至少需要一条有效观测');

  const version = (previous?.version ?? 0) + 1;
  const fits: CalibrationFit[] = [];
  const entries = new Map<string, CalibratedParameter>();
  for (const old of previous?.entries ?? []) entries.set(`${old.techId}\u0000${old.parameter}`, old);

  for (const [key, group] of groups) {
    const sumW = group.rows.reduce((sum, row) => sum + row.weight, 0);
    const sxx = group.rows.reduce((sum, row) => sum + row.weight * row.predicted * row.predicted, 0);
    const sxy = group.rows.reduce((sum, row) => sum + row.weight * row.predicted * row.measured, 0);
    const scale = sxy / sxx;
    const rmse = (factor: number) => Math.sqrt(
      group.rows.reduce((sum, row) => sum + row.weight * (factor * row.predicted - row.measured) ** 2, 0) / sumW,
    );
    const medianAbs = (factor: number) => median(group.rows.map((row) => Math.abs(factor * row.predicted - row.measured)));
    fits.push({
      techId: group.techId, parameter: group.parameter, samples: group.rows.length, scale: round(scale, 9),
      rmseBefore: round(rmse(1), 6), rmseAfter: round(rmse(scale), 6),
      medianAbsErrorBefore: round(medianAbs(1), 6), medianAbsErrorAfter: round(medianAbs(scale), 6),
    });
    entries.set(key, {
      techId: group.techId, parameter: group.parameter, scale: round(scale, 9), samples: group.rows.length,
      confidence: confidenceFor(group.rows.length), version,
    });
  }

  return CalibrationRecordSchema.parse({
    source: 'calibration',
    version,
    ...(previous === undefined ? {} : { parentVersion: previous.version }),
    ...(options.at === undefined ? {} : { at: options.at }),
    observations: valid,
    rejected,
    entries: [...entries.values()].sort(compareEntries),
    fits: [...fits].sort(compareEntries),
  });
}

/**
 * Return catalog entries with the record's scales applied. Entries without a record entry are returned
 * unchanged; `TECHS` and all inputs stay immutable. Throws if the record itself is malformed.
 */
export function applyCalibration(techs: readonly TechType[], record: CalibrationRecord): TechType[] {
  const parsed = CalibrationRecordSchema.parse(record);
  const byTech = new Map<string, CalibratedParameter[]>();
  for (const entry of parsed.entries) {
    const list = byTech.get(entry.techId) ?? [];
    list.push(entry);
    byTech.set(entry.techId, list);
  }
  return techs.map((tech) => {
    const applied = (byTech.get(tech.id) ?? []).filter((entry) => supportsCalibrationParameter(tech, entry.parameter));
    if (applied.length === 0) return tech;
    const scaleOf = (parameter: CalibrationParameter): number | undefined => applied.find((entry) => entry.parameter === parameter)?.scale;

    let coverage: CoverageModel = tech.coverage;
    const rangeScale = scaleOf('range');
    const linkScale = scaleOf('linkRange');
    switch (coverage.type) {
      case 'cone':
      case 'ceiling':
      case 'radial':
      case 'anchor':
      case 'structural':
        if (rangeScale !== undefined) {
          coverage = { ...coverage, nominalRangeM: coverage.nominalRangeM * rangeScale, maxRangeM: coverage.maxRangeM * rangeScale };
        }
        break;
      case 'link':
        if (linkScale !== undefined) coverage = { ...coverage, maxLinkM: coverage.maxLinkM * linkScale };
        break;
      default:
        break;
    }

    const sigmaScale = scaleOf('sigmaM');
    const sigmaM = sigmaScale === undefined || tech.sigmaM === undefined ? tech.sigmaM : tech.sigmaM * sigmaScale;
    const rrScale = scaleOf('rrBpm');
    const hrScale = scaleOf('hrBpm');
    let vitalsErr = tech.vitalsErr;
    if (vitalsErr !== undefined && (rrScale !== undefined || hrScale !== undefined)) {
      const rrBpm = vitalsErr.rrBpm * (rrScale ?? 1);
      const hrBpm = vitalsErr.hrBpm === undefined ? undefined : vitalsErr.hrBpm * (hrScale ?? 1);
      vitalsErr = { rrBpm, ...(hrBpm === undefined ? {} : { hrBpm }) };
    }

    const parameters: TechCalibration['parameters'] = {};
    for (const entry of applied) {
      parameters[entry.parameter] = {
        scale: entry.scale, samples: entry.samples, confidence: entry.confidence, version: entry.version,
      };
    }
    const maxSamples = Math.max(...applied.map((entry) => entry.samples));
    const evidence: TechType['confidence'] = maxSamples >= 5 ? 'high' : maxSamples >= 2 ? 'medium' : 'low';
    const confidence = CONFIDENCE_RANK[evidence] > CONFIDENCE_RANK[tech.confidence] ? evidence : tech.confidence;
    return Tech.parse({
      ...tech,
      confidence,
      coverage,
      ...(sigmaM === undefined ? {} : { sigmaM }),
      ...(vitalsErr === undefined ? {} : { vitalsErr }),
      calibration: {
        source: 'calibration',
        version: parsed.version,
        ...(parsed.parentVersion === undefined ? {} : { parentVersion: parsed.parentVersion }),
        ...(parsed.at === undefined ? {} : { at: parsed.at }),
        parameters,
      },
    });
  });
}
