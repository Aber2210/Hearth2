// Sample home: a 45.5 m² one-bedroom apartment with drywall partitions (the layout used by the legacy v8 workbench).
import { buildScene, rectCenter, zoneOfRoom, type OpeningSpec, type RoomSpec } from '../build.ts';
import { type Furniture, type Interference, type Point, type PrivacyZone, type Scene } from '../scene.ts';
import { requirementTemplate } from './requirements.ts';

export const ONE_BEDROOM = 'one-bedroom';

const rooms: RoomSpec[] = [
  { id: 'living', name: '客厅', kind: 'living', rect: [0, 0, 3.6, 6.6] },
  { id: 'bedroom', name: '卧室', kind: 'bedroom', rect: [3.6, 0, 3.3, 3.6] },
  { id: 'hallway', name: '走廊', kind: 'hallway', rect: [3.6, 3.6, 3.3, 1.2] },
  { id: 'bathroom', name: '卫生间', kind: 'bathroom', rect: [3.6, 4.8, 1.5, 1.8], wallMaterial: 'tile-brick' },
  { id: 'kitchen', name: '厨房', kind: 'kitchen', rect: [5.1, 4.8, 1.8, 1.8] },
];

const openings: OpeningSpec[] = [
  { id: 'entry', kind: 'door', rooms: ['living'], side: 's', at: 1.2, widthM: 0.95, leafMaterial: 'metal' },
  { id: 'door-bedroom', kind: 'door', rooms: ['bedroom', 'hallway'], at: 5.2, widthM: 0.85, state: 'open' },
  { id: 'door-bathroom', kind: 'door', rooms: ['bathroom', 'hallway'], at: 4.35, widthM: 0.7 },
  { id: 'arch-kitchen', kind: 'archway', rooms: ['kitchen', 'hallway'], at: 6.0, widthM: 1.1 },
  { id: 'arch-hallway', kind: 'archway', rooms: ['living', 'hallway'], at: 4.2, widthM: 1.2 },
  { id: 'window-living', kind: 'window', rooms: ['living'], side: 'n', at: 1.8, widthM: 1.6 },
  { id: 'window-bedroom', kind: 'window', rooms: ['bedroom'], side: 'n', at: 5.2, widthM: 1.5 },
  { id: 'window-kitchen', kind: 'window', rooms: ['kitchen'], side: 'e', at: 5.7, widthM: 0.9 },
];

const furniture: Furniture[] = [
  { id: 'bed', name: '床', kind: 'bed', rect: [4.3, 0.5, 1.8, 2.0], heightM: 0.5, lieOn: true, rfDensity: 'low', color: '#e8dcc8' },
  { id: 'wardrobe', name: '衣柜', kind: 'wardrobe', rect: [6.3, 1.5, 0.55, 1.9], heightM: 2.2, lieOn: false, rfDensity: 'high', color: '#8d6e4b' },
  { id: 'nightstand', name: '床头柜', kind: 'cabinet', rect: [4.3, 2.6, 0.5, 0.45], heightM: 0.55, lieOn: false, rfDensity: 'medium', color: '#a2815a' },
  { id: 'sofa', name: '沙发', kind: 'sofa', rect: [0.25, 2.0, 0.95, 2.1], heightM: 0.85, lieOn: true, rfDensity: 'medium', color: '#4e7a8a' },
  { id: 'tv-cabinet', name: '电视柜', kind: 'cabinet', rect: [3.05, 2.3, 0.45, 1.6], heightM: 0.5, lieOn: false, rfDensity: 'medium', color: '#5b4636' },
  { id: 'dining-table', name: '餐桌', kind: 'table', rect: [1.5, 4.9, 1.2, 0.8], heightM: 0.75, lieOn: false, rfDensity: 'medium', color: '#9c7a52' },
  { id: 'counter', name: '橱柜台面', kind: 'cabinet', rect: [5.2, 6.2, 1.65, 0.35], heightM: 0.9, lieOn: false, rfDensity: 'high', color: '#cfd6da' },
  { id: 'fridge', name: '冰箱', kind: 'fridge', rect: [6.35, 4.9, 0.5, 0.55], heightM: 1.8, lieOn: false, rfDensity: 'high', color: '#dfe4e8' },
  { id: 'toilet', name: '马桶', kind: 'toilet', rect: [3.7, 5.0, 0.42, 0.62], heightM: 0.75, lieOn: false, rfDensity: 'low', color: '#f4f6f7' },
  { id: 'shower', name: '淋浴区', kind: 'bathtub', rect: [3.7, 5.85, 1.25, 0.65], heightM: 0.35, lieOn: false, rfDensity: 'low', color: '#dbe9ec' },
];

const interference: Interference[] = [
  { id: 'it-microwave', kind: 'microwave', pos: [5.9, 6.35], radiusM: 4, strength: 0.9 },
  { id: 'it-fridge', kind: 'fridge', pos: [6.6, 5.2], radiusM: 2, strength: 0.3 },
  { id: 'it-router', kind: 'wifi-ap', pos: [3.2, 0.9], radiusM: 14, strength: 0.6 },
  { id: 'it-fan', kind: 'fan', pos: [2.6, 3.7], radiusM: 3, strength: 0.5 },
  { id: 'it-ac', kind: 'hvac', pos: [6.4, 0.35], radiusM: 3, strength: 0.5 },
  { id: 'it-sun', kind: 'sunny-window', pos: [1.8, 0.1], radiusM: 3, strength: 0.7 },
  { id: 'it-heater', kind: 'heater', pos: [0.45, 6.2], radiusM: 2.5, strength: 0.6 },
  { id: 'it-tv', kind: 'tv', pos: [3.4, 3.1], radiusM: 3.5, strength: 0.5 },
  { id: 'it-steam', kind: 'shower-steam', pos: [4.3, 6.2], radiusM: 1.6, strength: 0.6 },
];

// Bathrooms stay at 2 (no sensor that forms any body picture). Bedrooms allow 3 so a fall radar may work at night.
const privacyZones: PrivacyZone[] = [
  zoneOfRoom(rooms[1]!, '卧室隐私', 3),
  zoneOfRoom(rooms[3]!, '卫生间隐私', 2),
];

const powerPoints: Point[] = [
  [0.15, 6.45], [3.45, 6.45], [3.45, 0.15], [0.15, 0.15], [6.75, 4.95], [3.75, 6.45], [6.75, 6.45],
];

/** Door first, then windows. */
export const ONE_BEDROOM_ENTRIES: Point[] = [[1.2, 6.6], [1.8, 0], [5.2, 0], [6.9, 5.7]];

/** Useful anchors for rehearsal scripts. */
export const ONE_BEDROOM_SPOTS = {
  sofa: rectCenter(furniture[3]!.rect),
  bed: rectCenter(furniture[0]!.rect),
  toilet: rectCenter(furniture[8]!.rect),
  door: [1.2, 6.3] as Point,
  hallway: [5.2, 4.2] as Point,
  kitchen: [5.9, 5.6] as Point,
  livingCenter: [2.3, 4.6] as Point,
} satisfies Record<string, Point>;

let cached: Scene | undefined;

export function oneBedroomScene(): Scene {
  if (cached) return cached;
  const base = buildScene({
    id: ONE_BEDROOM,
    name: '一居室·石膏板',
    rooms,
    openings,
    interior: { material: 'drywall', thicknessM: 0.1 },
    exterior: { material: 'concrete', thicknessM: 0.2 },
    furniture,
    powerPoints,
    entries: ONE_BEDROOM_ENTRIES,
    interference,
    privacyZones,
    constraints: { budgetCny: 1500, forbiddenTechs: [], includeResearch: false, allowCameras: false, allowDrilling: true, maxSensors: 12 },
  });
  cached = {
    ...base,
    residents: [
      { id: 'r1', name: '李奶奶', color: '#4fc3f7', age: 78, baseline: { rrBpm: 16, hrBpm: 72 }, risks: ['fall', 'apnea'] },
    ],
    requirements: requirementTemplate(base, 'both'),
  };
  return cached;
}
