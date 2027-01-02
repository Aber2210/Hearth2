// Interference registry (SRS-NFR §7.1): which physical noise bothers which kind of sensor, and how much.
import type { Interference, InterferenceKind } from '@hearth/spec';
import type { Tech, Wave } from './types.ts';

export interface InterferenceInfo {
  name: string;
  /** Waves this source disturbs. */
  waves: Wave[];
  /** Loss it adds at full strength and zero distance, in the sensor's own loss units (dB-equivalent). */
  noiseDb: number;
  /** A typical radius and strength, used when a scene omits them. */
  radiusM: number;
  strength: number;
}

const info = (name: string, waves: Wave[], noiseDb: number, radiusM: number, strength: number): InterferenceInfo => ({
  name, waves, noiseDb, radiusM, strength,
});

export const INTERFERENCE_INFO: Record<InterferenceKind, InterferenceInfo> = {
  microwave: info('微波炉', ['radio'], 14, 4, 0.9),
  'wifi-ap': info('邻居 WiFi / 路由器', ['radio'], 8, 12, 0.5),
  'bt-device': info('蓝牙设备', ['radio'], 5, 4, 0.4),
  'wireless-camera': info('无线摄像头 / 婴儿监视器', ['radio'], 7, 6, 0.5),
  fan: info('风扇', ['radio', 'contact'], 2, 3, 0.4),
  hvac: info('空调', ['radio', 'contact'], 2, 3, 0.4),
  'washing-machine': info('洗衣机', ['contact'], 8, 2.5, 0.5),
  fridge: info('冰箱压缩机', ['radio', 'contact'], 1, 1.5, 0.2),
  heater: info('暖气 / 电暖器', ['heat'], 6, 2.5, 0.5),
  'sunny-window': info('阳光直射', ['light', 'heat'], 6, 3, 0.5),
  tv: info('电视', ['sound'], 8, 3.5, 0.5),
  speaker: info('音响 / 谈话', ['sound'], 10, 4, 0.6),
  'shower-steam': info('淋浴蒸汽', ['heat', 'light', 'sound'], 5, 1.6, 0.5),
  pet: info('宠物', ['heat', 'radio', 'contact', 'light'], 3, 3, 0.4),
  construction: info('施工 / 结构振动', ['contact'], 8, 8, 0.4),
  appliance: info('大功率电器启停', ['none'], 4, 3, 0.4),
  curtain: info('飘动窗帘 / 吊扇', ['heat', 'radio', 'light'], 3, 1.5, 0.3),
};

/** Sources whose vibrations masquerade as micro-motion. */
const VIBRATION = new Set<InterferenceKind>(['fan', 'hvac', 'washing-machine', 'fridge', 'construction']);

const peak = (f: number, center: number, width: number) => Math.exp(-((Math.log10(f / center) / width) ** 2));

/** How strongly a radio source at a given kind troubles a receiver tuned to `freqGHz`. */
export function radioBandFactor(kind: InterferenceKind, freqGHz: number): number {
  switch (kind) {
    case 'microwave':
      return peak(freqGHz, 2.45, 0.08);
    case 'wifi-ap':
    case 'bt-device':
    case 'wireless-camera':
      if (freqGHz >= 2.3 && freqGHz <= 6.2) return 1;
      return freqGHz < 2.3 ? 0.3 : 0.1;
    default:
      return 1;
  }
}

/** Loss one source adds for one sensor at `distanceM`; 0 when the source cannot disturb that sensor. */
export function interferenceDb(source: Interference, tech: Tech, distanceM: number): number {
  const kind = INTERFERENCE_INFO[source.kind];
  if (!kind.waves.includes(tech.wave)) return 0;
  const falloff = Math.max(0, 1 - (distanceM / source.radiusM) ** 2);
  if (falloff <= 0) return 0;
  let factor = 1;
  if (tech.wave === 'radio' && tech.freqGHz !== undefined) factor = radioBandFactor(source.kind, tech.freqGHz);
  if (VIBRATION.has(source.kind)) factor *= tech.caps.breathing !== undefined ? 1 : 0.2;
  return source.strength * kind.noiseDb * factor * falloff;
}

/** Interference kinds that can degrade this sensor — for display and for drills. */
export function sensitivitiesOf(tech: Tech): InterferenceKind[] {
  return (Object.keys(INTERFERENCE_INFO) as InterferenceKind[]).filter((k) =>
    INTERFERENCE_INFO[k]?.waves.includes(tech.wave),
  );
}
