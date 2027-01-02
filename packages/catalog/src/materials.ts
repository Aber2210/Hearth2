// Wall materials: radio attenuation by band at nominal thickness, and whether light / heat / sound pass.
// Every number is a PLANNING ESTIMATE (confidence: medium) for the SRS cost/coverage trade-off, not a measurement.
// Calibrate against real walls (F2-07) before trusting a deployment.
import type { RfDensity, WallMaterial } from '@hearth/spec';

export const RF_BANDS = [0.9, 2.4, 5, 6, 24, 60] as const;
export type RfBand = (typeof RF_BANDS)[number];

export interface MaterialInfo {
  name: string;
  /** Thickness the attenuation column is quoted at. */
  thicknessM: number;
  /** Decibels lost through one wall of nominal thickness, per radio band (GHz). */
  rfDb: Record<RfBand, number>;
  /** Visible and near-infrared light (cameras, LiDAR, ToF). */
  light: 'clear' | 'opaque';
  /** Long-wave infrared (thermal cameras). Glass is opaque to it. */
  heat: 'clear' | 'opaque';
  /** Decibels lost by airborne sound (sonar, ultrasound). */
  soundDb: number;
}

const m = (
  name: string,
  thicknessM: number,
  b09: number,
  b24: number,
  b5: number,
  b6: number,
  b24g: number,
  b60: number,
  light: 'clear' | 'opaque',
  heat: 'clear' | 'opaque',
  soundDb: number,
): MaterialInfo => ({ name, thicknessM, rfDb: { 0.9: b09, 2.4: b24, 5: b5, 6: b6, 24: b24g, 60: b60 }, light, heat, soundDb });

export const MATERIALS: Record<WallMaterial, MaterialInfo> = {
  drywall: m('石膏板隔墙', 0.1, 1.5, 2.5, 3.5, 4, 7, 11, 'opaque', 'opaque', 28),
  timber: m('轻质木板隔墙', 0.04, 1, 1.5, 2, 2.5, 4, 8, 'opaque', 'opaque', 22),
  lightblock: m('轻质砌块墙', 0.1, 2, 3, 4.5, 5, 9, 16, 'opaque', 'opaque', 36),
  brick: m('砖墙', 0.12, 4, 6, 9, 10, 22, 40, 'opaque', 'opaque', 42),
  'brick-thick': m('承重砖墙', 0.24, 8, 12, 18, 20, 40, 60, 'opaque', 'opaque', 48),
  'tile-brick': m('瓷砖饰面砖墙', 0.12, 5.5, 8, 12, 13, 28, 50, 'opaque', 'opaque', 44),
  concrete: m('钢筋混凝土墙', 0.2, 12, 16, 24, 26, 45, 70, 'opaque', 'opaque', 50),
  shearwall: m('剪力墙（密筋）', 0.25, 25, 32, 42, 45, 65, 90, 'opaque', 'opaque', 52),
  metal: m('金属门 / 金属隔断', 0.05, 40, 40, 45, 45, 60, 90, 'opaque', 'opaque', 35),
  wood: m('木门', 0.04, 1, 1.5, 2, 2.5, 5, 10, 'opaque', 'opaque', 20),
  glass: m('窗玻璃', 0.008, 0.5, 0.8, 1.2, 1.5, 3, 6, 'clear', 'opaque', 26),
};

const lowest: RfBand = 0.9;
const highest: RfBand = 60;

/** Decibels lost by radio of `freqGHz` through one wall of `material` (scaled from nominal thickness). */
export function wallAttenuationDb(material: WallMaterial, freqGHz: number, thicknessM?: number): number {
  const info = MATERIALS[material];
  const at = (band: RfBand): number => info.rfDb[band] ?? 0;
  let perWall: number;
  if (freqGHz <= lowest) {
    perWall = at(lowest) * Math.max(0.5, Math.sqrt(freqGHz / lowest));
  } else if (freqGHz >= highest) {
    perWall = at(highest);
  } else {
    let i = 0;
    while (i + 2 < RF_BANDS.length && freqGHz >= (RF_BANDS[i + 1] ?? highest)) i++;
    const b0 = RF_BANDS[i] ?? lowest;
    const b1 = RF_BANDS[i + 1] ?? highest;
    const t = Math.log(freqGHz / b0) / Math.log(b1 / b0);
    perWall = at(b0) + (at(b1) - at(b0)) * t;
  }
  const scale = thicknessM === undefined ? 1 : Math.min(4, Math.max(0.25, thicknessM / info.thicknessM));
  return perWall * scale;
}

/** Whether a wave passes an unbroken sheet of `material`. Radio always gets a finite loss instead. */
export function passesMaterial(wave: 'light' | 'heat' | 'sound', material: WallMaterial): boolean {
  const info = MATERIALS[material];
  if (wave === 'sound') return false;
  return info[wave] === 'clear';
}

/** Extra decibels a radio path loses when it crosses a wall obliquely (the path inside the wall is longer). */
export function obliquityFactor(cosIncidence: number): number {
  return Math.min(2, 1 / Math.max(0.5, cosIncidence));
}

const FURNITURE_RF_DB: Record<RfDensity, number> = { low: 1.5, medium: 5, high: 14 };

/** Decibels a piece of furniture costs a radio path through it: a bed barely matters, a full wardrobe matters a lot. */
export function furnitureRfDb(density: RfDensity, freqGHz: number): number {
  return FURNITURE_RF_DB[density] * Math.min(2, Math.max(0.6, Math.sqrt(freqGHz / 5)));
}
