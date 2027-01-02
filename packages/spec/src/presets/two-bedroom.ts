// Sample home: a 70.7 m² two-bedroom apartment for a couple (the "whole-home" budget tier).
import { buildScene, zoneOfRoom, type OpeningSpec, type RoomSpec } from '../build.ts';
import { type Furniture, type Interference, type Point, type PrivacyZone, type Scene } from '../scene.ts';
import { requirementTemplate } from './requirements.ts';

export const TWO_BEDROOM = 'two-bedroom';

const rooms: RoomSpec[] = [
  { id: 'master', name: '主卧', kind: 'bedroom', rect: [0, 0, 3.3, 4.5] },
  { id: 'living', name: '客厅', kind: 'living', rect: [3.3, 0, 3.3, 4.5] },
  { id: 'second', name: '次卧', kind: 'bedroom', rect: [6.6, 0, 2.7, 4.5] },
  { id: 'hallway', name: '走廊', kind: 'hallway', rect: [0, 4.5, 9.3, 1.2] },
  { id: 'bathroom', name: '卫生间', kind: 'bathroom', rect: [0, 5.7, 1.8, 1.9], wallMaterial: 'tile-brick' },
  { id: 'kitchen', name: '厨房', kind: 'kitchen', rect: [1.8, 5.7, 2.0, 1.9] },
  { id: 'dining', name: '餐厅', kind: 'dining', rect: [3.8, 5.7, 2.8, 1.9] },
  { id: 'balcony', name: '阳台', kind: 'balcony', rect: [6.6, 5.7, 2.7, 1.9] },
];

const openings: OpeningSpec[] = [
  { id: 'entry', kind: 'door', rooms: ['hallway'], side: 'e', at: 5.1, widthM: 0.95, leafMaterial: 'metal' },
  { id: 'door-master', kind: 'door', rooms: ['master', 'hallway'], at: 2.3, widthM: 0.85 },
  { id: 'door-second', kind: 'door', rooms: ['second', 'hallway'], at: 7.5, widthM: 0.85 },
  { id: 'arch-living', kind: 'archway', rooms: ['living', 'hallway'], at: 4.95, widthM: 3.3 },
  { id: 'door-bathroom', kind: 'door', rooms: ['bathroom', 'hallway'], at: 0.9, widthM: 0.7 },
  { id: 'arch-kitchen', kind: 'archway', rooms: ['kitchen', 'hallway'], at: 2.8, widthM: 0.9 },
  { id: 'arch-dining', kind: 'archway', rooms: ['dining', 'hallway'], at: 5.2, widthM: 1.6 },
  { id: 'arch-balcony', kind: 'archway', rooms: ['balcony', 'hallway'], at: 7.95, widthM: 1.6 },
  { id: 'window-master', kind: 'window', rooms: ['master'], side: 'n', at: 1.6, widthM: 1.6 },
  { id: 'window-living', kind: 'window', rooms: ['living'], side: 'n', at: 4.95, widthM: 2.0 },
  { id: 'window-second', kind: 'window', rooms: ['second'], side: 'n', at: 7.95, widthM: 1.6 },
  { id: 'window-kitchen', kind: 'window', rooms: ['kitchen'], side: 's', at: 2.8, widthM: 0.9 },
  { id: 'window-balcony', kind: 'window', rooms: ['balcony'], side: 's', at: 7.95, widthM: 1.8 },
  { id: 'window-bathroom', kind: 'window', rooms: ['bathroom'], side: 'w', at: 6.6, widthM: 0.6, sillM: 1.5 },
];

const furniture: Furniture[] = [
  { id: 'bed-master', name: '主卧床', kind: 'bed', rect: [0.5, 0.6, 1.8, 2.0], heightM: 0.5, lieOn: true, rfDensity: 'low', color: '#e8dcc8' },
  { id: 'wardrobe-master', name: '衣柜', kind: 'wardrobe', rect: [2.7, 0.4, 0.5, 1.8], heightM: 2.2, lieOn: false, rfDensity: 'high', color: '#8d6e4b' },
  { id: 'sofa', name: '沙发', kind: 'sofa', rect: [3.5, 1.2, 0.95, 2.2], heightM: 0.85, lieOn: true, rfDensity: 'medium', color: '#4e7a8a' },
  { id: 'tv-cabinet', name: '电视柜', kind: 'cabinet', rect: [6.1, 1.6, 0.45, 1.5], heightM: 0.5, lieOn: false, rfDensity: 'medium', color: '#5b4636' },
  { id: 'bed-second', name: '次卧床', kind: 'bed', rect: [7.0, 0.6, 1.8, 2.0], heightM: 0.5, lieOn: true, rfDensity: 'low', color: '#dfe3ea' },
  { id: 'desk', name: '书桌', kind: 'desk', rect: [8.6, 3.0, 0.6, 1.3], heightM: 0.75, lieOn: false, rfDensity: 'medium', color: '#9c7a52' },
  { id: 'dining-table', name: '餐桌', kind: 'table', rect: [4.4, 6.2, 1.6, 0.9], heightM: 0.75, lieOn: false, rfDensity: 'medium', color: '#9c7a52' },
  { id: 'counter', name: '橱柜台面', kind: 'cabinet', rect: [1.9, 7.1, 1.8, 0.4], heightM: 0.9, lieOn: false, rfDensity: 'high', color: '#cfd6da' },
  { id: 'washer', name: '洗衣机', kind: 'cabinet', rect: [1.3, 7.05, 0.45, 0.5], heightM: 0.85, lieOn: false, rfDensity: 'high', color: '#dfe4e8' },
  { id: 'toilet', name: '马桶', kind: 'toilet', rect: [0.15, 5.85, 0.42, 0.62], heightM: 0.75, lieOn: false, rfDensity: 'low', color: '#f4f6f7' },
];

const interference: Interference[] = [
  { id: 'it-microwave', kind: 'microwave', pos: [2.75, 7.25], radiusM: 4, strength: 0.9 },
  { id: 'it-router', kind: 'wifi-ap', pos: [6.3, 0.5], radiusM: 16, strength: 0.6 },
  { id: 'it-fan', kind: 'fan', pos: [5.0, 2.6], radiusM: 3, strength: 0.5 },
  { id: 'it-ac', kind: 'hvac', pos: [1.5, 0.3], radiusM: 3, strength: 0.5 },
  { id: 'it-sun', kind: 'sunny-window', pos: [4.95, 0.1], radiusM: 3, strength: 0.7 },
  { id: 'it-heater', kind: 'heater', pos: [9.1, 5.4], radiusM: 2.5, strength: 0.6 },
  { id: 'it-tv', kind: 'tv', pos: [6.5, 2.35], radiusM: 3.5, strength: 0.5 },
  { id: 'it-steam', kind: 'shower-steam', pos: [0.9, 7.1], radiusM: 1.6, strength: 0.6 },
  { id: 'it-washer', kind: 'washing-machine', pos: [1.5, 7.3], radiusM: 2.5, strength: 0.5 },
  { id: 'it-pet', kind: 'pet', pos: [5.0, 4.0], radiusM: 3, strength: 0.5 },
];

const privacyZones: PrivacyZone[] = [
  zoneOfRoom(rooms[0]!, '主卧隐私', 3),
  zoneOfRoom(rooms[2]!, '次卧隐私', 3),
  zoneOfRoom(rooms[4]!, '卫生间隐私', 2),
];

const powerPoints: Point[] = [
  [0.15, 4.35], [3.15, 4.35], [3.45, 0.15], [6.45, 0.15], [6.75, 4.35], [9.15, 4.35], [1.95, 7.45], [3.65, 7.45],
];

/** Door first, then windows. */
export const TWO_BEDROOM_ENTRIES: Point[] = [[9.3, 5.1], [1.6, 0], [4.95, 0], [7.95, 0], [2.8, 7.6]];

let cached: Scene | undefined;

export function twoBedroomScene(): Scene {
  if (cached) return cached;
  const base = buildScene({
    id: TWO_BEDROOM,
    name: '两居室·砖混',
    rooms,
    openings,
    interior: { material: 'lightblock', thicknessM: 0.1 },
    exterior: { material: 'shearwall', thicknessM: 0.25 },
    furniture,
    powerPoints,
    entries: TWO_BEDROOM_ENTRIES,
    interference,
    privacyZones,
    constraints: { budgetCny: 5000, forbiddenTechs: [], includeResearch: false, allowCameras: false, allowDrilling: true, maxSensors: 20 },
  });
  cached = {
    ...base,
    residents: [
      { id: 'r1', name: '王爷爷', color: '#ffb74d', age: 80, baseline: { rrBpm: 17, hrBpm: 70 }, risks: ['fall', 'cardiac'] },
      { id: 'r2', name: '王奶奶', color: '#4fc3f7', age: 76, baseline: { rrBpm: 16, hrBpm: 74 }, risks: ['fall'] },
    ],
    requirements: requirementTemplate(base, 'both'),
  };
  return cached;
}
