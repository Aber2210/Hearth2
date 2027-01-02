// Scene = the digital twin of one home: geometry, materials, furniture, interference, constraints, people, needs.
// Units: meters and seconds. Frame: floor-plan coordinates, x right, y down, origin top-left; height is up.
import { z } from 'zod';
import { withDefault } from './helpers.ts';

export const Point = z.tuple([z.number(), z.number()]);
export type Point = z.infer<typeof Point>;

/** [x, y, width, height] */
export const Rect = z.tuple([z.number(), z.number(), z.number(), z.number()]);
export type Rect = z.infer<typeof Rect>;

const positive = z.number().positive();
const nonNegative = z.number().nonnegative();
const unit = z.number().min(0).max(1);
const level = z.number().int().min(1).max(5);

export const WALL_MATERIALS = [
  'drywall', 'timber', 'lightblock', 'brick', 'brick-thick', 'tile-brick',
  'concrete', 'shearwall', 'metal', 'wood', 'glass',
] as const;
export const WallMaterial = z.enum(WALL_MATERIALS);
export type WallMaterial = z.infer<typeof WallMaterial>;

/** A doorway / window / archway cut into a wall piece; `from`/`to` are fractions along the piece. */
export const Opening = z.object({
  id: z.string(),
  kind: z.enum(['door', 'window', 'archway']),
  from: unit.default(0),
  to: unit.default(1),
  sillM: nonNegative.default(0),
  headM: positive.default(2.1),
  state: z.enum(['open', 'closed']).default('closed'),
  leafMaterial: WallMaterial.default('wood'),
});
export type Opening = z.infer<typeof Opening>;

export const Wall = z.object({
  id: z.string(),
  a: Point,
  b: Point,
  thicknessM: positive.default(0.1),
  material: WallMaterial,
  heightM: positive.default(2.7),
  opening: Opening.nullable().default(null),
});
export type Wall = z.infer<typeof Wall>;

export const ROOM_KINDS = [
  'living', 'bedroom', 'kitchen', 'bathroom', 'hallway', 'balcony', 'study', 'dining', 'entry', 'storage', 'other',
] as const;
export const RoomKind = z.enum(ROOM_KINDS);
export type RoomKind = z.infer<typeof RoomKind>;

export const Room = z.object({
  id: z.string(),
  name: z.string(),
  kind: RoomKind,
  polygon: z.array(Point).min(3),
  floorColor: z.string().default('#c9b7a0'),
  ceilingM: positive.default(2.7),
});
export type Room = z.infer<typeof Room>;

export const FURNITURE_KINDS = [
  'bed', 'sofa', 'table', 'desk', 'wardrobe', 'chair', 'cabinet',
  'bathtub', 'toilet', 'sink', 'stove', 'fridge', 'shelf', 'tv', 'other',
] as const;
export const FurnitureKind = z.enum(FURNITURE_KINDS);
export type FurnitureKind = z.infer<typeof FurnitureKind>;
/** How strongly a piece of furniture attenuates radio (a full wardrobe blocks far more than a bed). */
export const RF_DENSITIES = ['low', 'medium', 'high'] as const;
export const RfDensity = z.enum(RF_DENSITIES);
export type RfDensity = z.infer<typeof RfDensity>;
export const Furniture = z.object({
  id: z.string(),
  name: z.string(),
  kind: FurnitureKind,
  rect: Rect,
  heightM: positive,
  lieOn: z.boolean().default(false),
  rfDensity: RfDensity.default('medium'),
  color: z.string().default('#b0a090'),
});
export type Furniture = z.infer<typeof Furniture>;

export const INTERFERENCE_KINDS = [
  'microwave', 'wifi-ap', 'bt-device', 'wireless-camera', 'fan', 'hvac', 'washing-machine', 'fridge',
  'heater', 'sunny-window', 'tv', 'speaker', 'shower-steam', 'pet', 'construction', 'appliance', 'curtain',
] as const;
export const InterferenceKind = z.enum(INTERFERENCE_KINDS);
export type InterferenceKind = z.infer<typeof InterferenceKind>;
export const Interference = z.object({
  id: z.string(),
  kind: InterferenceKind,
  pos: Point,
  radiusM: positive,
  strength: unit.default(0.5),
});
export type Interference = z.infer<typeof Interference>;

export const PrivacyZone = z.object({
  id: z.string(),
  name: z.string(),
  polygon: z.array(Point).min(3),
  /** Highest sensor intrusion level (1–5) allowed to observe this zone. */
  maxIntrusion: level,
});
export type PrivacyZone = z.infer<typeof PrivacyZone>;

/** Polygon footprint in floor-plan metres where no fixed sensor may be mounted (F1-05 / F3-01). */
export const NoInstallZone = z.object({
  id: z.string().min(1),
  name: z.string().optional(),
  polygon: z.array(Point).min(3),
});
export type NoInstallZone = z.infer<typeof NoInstallZone>;

/** Planning constraints. Unknown keys are rejected rather than dropped, so a mistyped or newer key is never
 * silently ignored (WU-276). */
export const Constraints = z.object({
  budgetCny: positive.optional(),
  allowedTechs: z.array(z.string()).optional(),
  forbiddenTechs: z.array(z.string()).default([]),
  includeResearch: z.boolean().default(false),
  /** Cameras and other sensors of intrusion level 4–5 stay out of plans until the household opts in. */
  allowCameras: z.boolean().default(false),
  allowDrilling: z.boolean().default(true),
  maxSensors: z.number().int().positive().default(16),
  /** Keep-out footprints for sensor mounting. Optional so existing literals and serialized scenes stay unchanged. */
  noInstallZones: z.array(NoInstallZone).optional(),
}).strict();
export type Constraints = z.infer<typeof Constraints>;

export const RISKS = ['fall', 'apnea', 'copd', 'dementia', 'cardiac', 'post-surgery'] as const;
export const Resident = z.object({
  id: z.string(),
  name: z.string(),
  color: z.string(),
  age: z.number().int().nonnegative().optional(),
  baseline: z.object({ rrBpm: positive, hrBpm: positive }),
  risks: z.array(z.enum(RISKS)).default([]),
});
export type Resident = z.infer<typeof Resident>;

/** What a sensor can tell about a person. 1–5, defined in SRS-NFR §7.2.
 *  `presence` is about a person who may be perfectly still (care); `intrusion` is about someone moving (security). */
export const CAPABILITIES = [
  'presence', 'intrusion', 'localization', 'tracking', 'counting', 'identification', 'posture',
  'breathing', 'heartRate', 'fall', 'gait',
] as const;
export const Capability = z.enum(CAPABILITIES);
export type Capability = z.infer<typeof Capability>;

export const Requirement = z.object({
  id: z.string(),
  /** Room id, privacy-zone id, or `any` for the whole home. */
  zoneId: z.string(),
  capability: Capability,
  minLevel: level,
  weight: positive.default(1),
});
export type Requirement = z.infer<typeof Requirement>;

/** Where a scene field came from; image inference is never treated as a measurement (F16-04). */
export const FIELD_SOURCES = ['drawing', 'image-inference', 'ar-measure', 'user', 'default', 'calibration'] as const;
export type FieldSource = (typeof FIELD_SOURCES)[number];

export const Provenance = z.object({
  source: z.enum(FIELD_SOURCES),
  confidence: unit,
  note: z.string().optional(),
});
export type Provenance = z.infer<typeof Provenance>;

/** Field path (e.g. `room.living.polygon`, `wall.material`, `interference.it-fan`) to its source. */
export const ProvenanceMap = z.record(z.string(), Provenance);

export const Scene = z.object({
  schemaVersion: z.literal(1),
  id: z.string(),
  name: z.string(),
  /** [width, height] of the bounding box. */
  size: Point,
  floor: z.number().int(),
  rooms: z.array(Room).min(1),
  walls: z.array(Wall).min(1),
  furniture: z.array(Furniture).default([]),
  powerPoints: z.array(Point).default([]),
  entries: z.array(Point).default([]),
  interference: z.array(Interference).default([]),
  privacyZones: z.array(PrivacyZone).default([]),
  residents: z.array(Resident).default([]),
  requirements: z.array(Requirement).default([]),
  constraints: withDefault(Constraints, {}),
  provenance: ProvenanceMap.default({}),
});
export type Scene = z.infer<typeof Scene>;

export function roomById(scene: Scene, id: string): Room | undefined {
  return scene.rooms.find((r) => r.id === id);
}

/** Shoelace area in square metres for a simple polygon. */
export function polygonAreaM2(polygon: readonly Point[]): number {
  let twice = 0;
  for (let i = 0; i < polygon.length; i++) {
    const a = polygon[i]!;
    const b = polygon[(i + 1) % polygon.length]!;
    twice += a[0] * b[1] - b[0] * a[1];
  }
  return Math.abs(twice) / 2;
}

/** Interior modelled area (rooms union, walkways and balconies included, no shared common area). */
export function interiorAreaM2(scene: Pick<Scene, 'rooms'>): number {
  return scene.rooms.reduce((sum, room) => sum + polygonAreaM2(room.polygon), 0);
}
