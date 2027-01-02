// @hearth/catalog — the sensing-technology library plus the material and interference tables it depends on.
// Public entry: other packages import from '@hearth/catalog' only.
import type { Tech as TechType } from './types.ts';
import { Tech } from './types.ts';
import { INTERFERENCE_INFO, interferenceDb, radioBandFactor, sensitivitiesOf } from './interference.ts';
import { MATERIALS, RF_BANDS, furnitureRfDb, obliquityFactor, passesMaterial, wallAttenuationDb } from './materials.ts';
import { TECHS, getTech } from './registry.ts';

export {
  Tech,
  INTERFERENCE_INFO, interferenceDb, radioBandFactor, sensitivitiesOf,
  MATERIALS, RF_BANDS, furnitureRfDb, obliquityFactor, passesMaterial, wallAttenuationDb,
  TECHS, getTech,
};
export type { CalibrationParameter, CoverageModel, Modality, Tech as TechType, Wave } from './types.ts';
export type { InterferenceInfo } from './interference.ts';
export type { MaterialInfo, RfBand } from './materials.ts';
export { CALIBRATION_PARAMETERS, TechCalibration } from './types.ts';
export * from './rfCompliance.ts';
export * from './calibration.ts';

/** Technologies a plan may use: mass-produced or buildable. Research-grade needs an explicit opt-in (F2-02). */
export function availableTechs(options: { includeResearch?: boolean } = {}): TechType[] {
  if (options.includeResearch) return [...TECHS];
  return TECHS.filter((t) => t.availability === 'cots' || t.availability === 'diy');
}

/** Mid-point of the quoted hardware price range. */
export function unitCostMid(tech: TechType): number {
  return (tech.cost.unitCny[0] + tech.cost.unitCny[1]) / 2;
}

/** "Economy" radar dimension (5 = cheapest), derived from price so it cannot drift from the BOM. */
export function economyOf(tech: TechType): number {
  const cny = unitCostMid(tech);
  if (cny <= 50) return 5;
  if (cny <= 200) return 4;
  if (cny <= 800) return 3;
  if (cny <= 3000) return 2;
  return 1;
}

export interface RadarDimensions {
  throughWall: number;
  resolution: number;
  economy: number;
  privacy: number;
  covertness: number;
}

/** The five radar dimensions inherited from the v8 workbench. */
export function radarOf(tech: TechType): RadarDimensions {
  return {
    throughWall: tech.attributes.throughWall,
    resolution: tech.attributes.resolution,
    economy: economyOf(tech),
    privacy: 6 - tech.privacy.intrusion,
    covertness: tech.privacy.covertness,
  };
}
