// Validated catalog registry shared by the public index and the calibration module (avoids an import cycle).
import { Tech } from './types.ts';
import type { Tech as TechType } from './types.ts';
import { ACOUSTIC_TECHS, CONTACT_TECHS } from './techs/contact.ts';
import { OPTICAL_TECHS } from './techs/optical.ts';
import { RF_TECHS } from './techs/rf.ts';

/** All technologies, validated against the schema at load. */
export const TECHS: TechType[] = [...RF_TECHS, ...OPTICAL_TECHS, ...ACOUSTIC_TECHS, ...CONTACT_TECHS].map((t) =>
  Tech.parse(t),
);

const byId = new Map(TECHS.map((t) => [t.id, t] as const));

export function getTech(id: string): TechType | undefined {
  return byId.get(id);
}
