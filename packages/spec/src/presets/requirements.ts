// Ready-made monitoring needs per room kind (F1-08). Zones are room ids; `any` means the whole home.
import { type Capability, type Point, type Requirement, type Room, type Scene } from '../scene.ts';

/** Legacy planning profiles kept for the existing planner UI and tests. */
export type CareProfile = 'elderly' | 'security' | 'both';

/** Generic household profiles from the scene benchmark (six profiles; legacy three remain aliases). */
export type HouseholdProfile = 'resident_single' | 'couple' | 'family_4' | 'elderly_care' | 'security' | 'both';
export type RequirementProfile = CareProfile | HouseholdProfile;

function roomContains(room: Room, p: Point): boolean {
  const xs = room.polygon.map(([x]) => x);
  const ys = room.polygon.map(([, y]) => y);
  const [px, py] = p;
  return (
    px >= Math.min(...xs) - 1e-6 && px <= Math.max(...xs) + 1e-6 &&
    py >= Math.min(...ys) - 1e-6 && py <= Math.max(...ys) + 1e-6
  );
}

interface Flags {
  care: boolean;
  security: boolean;
  /** Extra weight for counting, reflecting more people expected at home. */
  countingWeight: number;
  countingLevel: number;
  /** Add a light entry-security need for single/couple households. */
  entryLite: boolean;
}

const FLAGS: Record<RequirementProfile, Flags> = {
  elderly: { care: true, security: false, countingWeight: 1, countingLevel: 3, entryLite: false },
  elderly_care: { care: true, security: false, countingWeight: 1, countingLevel: 3, entryLite: false },
  security: { care: false, security: true, countingWeight: 1, countingLevel: 3, entryLite: false },
  both: { care: true, security: true, countingWeight: 1, countingLevel: 3, entryLite: false },
  resident_single: { care: true, security: false, countingWeight: 1, countingLevel: 3, entryLite: true },
  couple: { care: true, security: false, countingWeight: 2, countingLevel: 4, entryLite: true },
  family_4: { care: true, security: true, countingWeight: 3, countingLevel: 4, entryLite: false },
};

export function requirementTemplate(scene: Scene, profile: RequirementProfile): Requirement[] {
  const byId = new Map<string, Requirement>();
  const add = (zoneId: string, capability: Capability, minLevel: number, weight: number) => {
    const id = `${zoneId}:${capability}`;
    const prev = byId.get(id);
    byId.set(id, {
      id,
      zoneId,
      capability,
      minLevel: Math.max(minLevel, prev?.minLevel ?? 0),
      weight: Math.max(weight, prev?.weight ?? 0),
    });
  };
  const flags = FLAGS[profile] ?? FLAGS.both;
  const entryRooms = scene.rooms.filter((r) => scene.entries.some((p) => roomContains(r, p)));

  if (flags.care) {
    for (const room of scene.rooms) {
      switch (room.kind) {
        case 'bedroom':
          add(room.id, 'presence', 4, 3);
          add(room.id, 'breathing', 3, 3);
          add(room.id, 'fall', 4, 3);
          add(room.id, 'posture', 3, 2);
          add(room.id, 'localization', 3, 1);
          break;
        case 'living':
        case 'study':
        case 'dining':
          add(room.id, 'presence', 4, 3);
          add(room.id, 'fall', 4, 3);
          add(room.id, 'localization', 3, 1);
          add(room.id, 'posture', 3, 1);
          break;
        case 'bathroom':
          add(room.id, 'presence', 3, 3);
          add(room.id, 'fall', 4, 3);
          break;
        case 'hallway':
        case 'entry':
        case 'kitchen':
          add(room.id, 'presence', 3, 1);
          add(room.id, 'fall', 4, 2);
          break;
        default:
          add(room.id, 'presence', 3, 1);
      }
    }
    add('any', 'counting', 3, 1);
  }

  if (flags.security) {
    // Security is about someone who moves: entry points matter most, then every room, then the home as a whole.
    for (const room of scene.rooms) add(room.id, 'intrusion', 3, 1);
    for (const room of entryRooms) {
      add(room.id, 'intrusion', 4, 3);
      add(room.id, 'identification', 2, 2);
    }
    add('any', 'counting', 3, 1);
    add('any', 'identification', 2, 2);
  }

  if (flags.care) add('any', 'counting', flags.countingLevel, flags.countingWeight);
  if (flags.entryLite) {
    for (const room of entryRooms) {
      add(room.id, 'intrusion', 3, 2);
      add(room.id, 'identification', 2, 1);
    }
  }

  return [...byId.values()].map(({ zoneId, capability, minLevel, weight }) => ({
    id: `${zoneId}:${capability}`,
    zoneId,
    capability,
    minLevel,
    weight,
  }));
}

/** The six benchmark household profiles, in display order. */
export const HOUSEHOLD_PROFILES: readonly HouseholdProfile[] = [
  'resident_single', 'couple', 'family_4', 'elderly_care', 'security', 'both',
];
