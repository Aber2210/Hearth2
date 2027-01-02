// Radio-frequency compliance metadata (F12-10): intentional radio transmitters in the catalog must be
// certified finished modules, never DIY boards or research prototypes.
import type { Tech as TechType } from './types.ts';

/** Policy text shown in compliance documentation; the software does not certify modules itself. */
export const RF_MODULE_POLICY = '发射类射频器件只采用已取得型号核准的成品模块；采购与部署前核对型号核准证与设备核准代码（CMIIT ID），不得使用自组发射电路或研发板。';

/** Every catalog technology that intentionally radiates radio waves to sense. Keep in sync with docs/compliance/rf-compliance.md. */
export const RADIO_TRANSMITTER_IDS = [
  'mmwave-fmcw', 'wifi-csi', 'microwave-doppler', 'ble-aoa', 'rssi',
  'rfid-backscatter', 'uwb-radar', 'isac-5g6g', 'gpr',
] as const;
export type RadioTransmitterId = (typeof RADIO_TRANSMITTER_IDS)[number];

const RADIO_TRANSMITTERS: ReadonlySet<string> = new Set(RADIO_TRANSMITTER_IDS);

/** True when the technology senses by intentionally radiating radio waves. */
export function isRadioTransmitter(tech: Pick<TechType, 'wave'>): boolean {
  return tech.wave === 'radio';
}

/**
 * True when deployment requires a model-approved finished radio module. Throws for a radio technology
 * that has not been registered in the list above, so new emitters cannot silently bypass F12-10 review.
 */
export function needsCertifiedRadioModule(tech: Pick<TechType, 'id' | 'wave'>): boolean {
  if (!isRadioTransmitter(tech)) return false;
  if (!RADIO_TRANSMITTERS.has(tech.id)) throw new Error(`射频发射类技术未登记型号核准要求：${tech.id}`);
  return true;
}

/** Radio-transmitting technology ids present in the given catalog entries, sorted. */
export function radioTransmitters(techs: readonly Pick<TechType, 'id' | 'wave'>[]): string[] {
  return techs.filter((tech) => isRadioTransmitter(tech)).map((tech) => tech.id).sort();
}
