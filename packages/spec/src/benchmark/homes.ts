// Fixed benchmark homes H0-H7. H1/H3 are the existing legacy presets; H0/H2/H4-H7 are new.
import { buildScene, zoneOfRoom, type OpeningSpec, type RoomSpec } from '../build.ts';
import type { Furniture, Interference, Resident, Scene } from '../scene.ts';
import { requirementTemplate, type RequirementProfile } from '../presets/requirements.ts';
import { oneBedroomScene } from '../presets/one-bedroom.ts';
import { twoBedroomScene } from '../presets/two-bedroom.ts';

export const BENCHMARK_VERSION = 1;
export type HomeId = 'H0' | 'H1' | 'H2' | 'H3' | 'H4' | 'H5' | 'H6' | 'H7';

export interface HomeSpec {
  id: HomeId;
  name: string;
  areaMinM2: number;
  areaMaxM2: number;
  bedrooms: number;
  rooms: number;
  layout: string;
  material: string;
  residents: number;
  cared: number;
  legacy: boolean;
}

export const HOME_SPECS: readonly HomeSpec[] = [
  { id: 'H0', name: '单间·轻质', areaMinM2: 25, areaMaxM2: 40, bedrooms: 1, rooms: 4, layout: '矩形开间', material: 'M1', residents: 1, cared: 1, legacy: false },
  { id: 'H1', name: '一居·legacy', areaMinM2: 40, areaMaxM2: 60, bedrooms: 1, rooms: 5, layout: '标准矩形', material: 'legacy', residents: 1, cared: 1, legacy: true },
  { id: 'H2', name: '一居·砖混厚重', areaMinM2: 40, areaMaxM2: 60, bedrooms: 1, rooms: 7, layout: '条形长进深', material: 'M2', residents: 1, cared: 1, legacy: false },
  { id: 'H3', name: '两居·legacy', areaMinM2: 60, areaMaxM2: 95, bedrooms: 2, rooms: 8, layout: '现有布局', material: 'legacy', residents: 2, cared: 2, legacy: true },
  { id: 'H4', name: '两居·L形', areaMinM2: 85, areaMaxM2: 95, bedrooms: 2, rooms: 9, layout: 'L形', material: 'M3', residents: 3, cared: 1, legacy: false },
  { id: 'H5', name: '三居·剪力墙', areaMinM2: 110, areaMaxM2: 125, bedrooms: 3, rooms: 10, layout: '动静分区·双卫', material: 'M3', residents: 4, cared: 2, legacy: false },
  { id: 'H6', name: '三居·大平层', areaMinM2: 150, areaMaxM2: 160, bedrooms: 3, rooms: 10, layout: '开放厨房·大横厅', material: 'M5', residents: 4, cared: 2, legacy: false },
  { id: 'H7', name: '三居·中心走廊大进深', areaMinM2: 190, areaMaxM2: 200, bedrooms: 3, rooms: 10, layout: '中心走廊压力', material: 'M4', residents: 4, cared: 2, legacy: false },
];

const clone = (scene: Scene): Scene => JSON.parse(JSON.stringify(scene)) as Scene;
const residentsOf = (items: Array<[string, number, string, string, Resident['baseline'], string[]?]>): Resident[] =>
  items.map(([id, age, name, color, baseline, risks]) => ({ id, age, name, color, baseline, risks: (risks ?? []) as Resident['risks'] }));

function finish(
  base: Scene,
  profile: RequirementProfile,
  residents: Resident[],
  provenanceId: string,
): Scene {
  const withPeople = { ...base, residents };
  return {
    ...withPeople,
    requirements: requirementTemplate(withPeople, profile),
    provenance: { ...base.provenance, 'benchmark.home': { source: 'default', confidence: 1, note: provenanceId } },
  };
}

const RF_SOURCES = (kinds: Array<[Interference['kind'], [number, number], number, number]>): Interference[] =>
  kinds.map(([kind, p, radiusM, strength], i) => ({ id: `it-${kind}-${i}`, kind, pos: p, radiusM, strength }));

function h0(): Scene {
  const rooms: RoomSpec[] = [
    { id: 'studio', name: '卧室兼起居', kind: 'bedroom', rect: [0, 0, 4.6, 4.0] },
    { id: 'kitchen', name: '厨房', kind: 'kitchen', rect: [4.6, 0, 3.2, 2.4] },
    { id: 'bathroom', name: '卫生间', kind: 'bathroom', rect: [4.6, 2.4, 2.2, 1.8], wallMaterial: 'tile-brick' },
    { id: 'other', name: '设备杂物间', kind: 'other', rect: [6.8, 2.4, 1.0, 1.8] },
  ];
  const openings: OpeningSpec[] = [
    { id: 'door-kitchen', kind: 'door', rooms: ['studio', 'kitchen'], at: 1.2, widthM: 0.9 },
    { id: 'door-bathroom', kind: 'door', rooms: ['studio', 'bathroom'], at: 3.2, widthM: 0.7 },
    { id: 'door-other', kind: 'door', rooms: ['kitchen', 'other'], at: 7.3, widthM: 0.6 },
    { id: 'entry', kind: 'door', rooms: ['studio'], side: 's', at: 2.3, widthM: 0.95, leafMaterial: 'metal' },
    { id: 'window', kind: 'window', rooms: ['studio'], side: 'n', at: 2.3, widthM: 1.3 },
  ];
  const furniture: Furniture[] = [
    { id: 'bed', name: '床', kind: 'bed', rect: [0.6, 0.8, 1.8, 2.0], heightM: 0.5, lieOn: true, rfDensity: 'low', color: '#e8dcc8' },
    { id: 'wardrobe', name: '衣柜', kind: 'wardrobe', rect: [3.9, 0.4, 0.55, 1.8], heightM: 2.2, lieOn: false, rfDensity: 'high', color: '#8d6e4b' },
    { id: 'counter', name: '橱柜台面', kind: 'cabinet', rect: [4.8, 1.7, 1.8, 0.4], heightM: 0.9, lieOn: false, rfDensity: 'high', color: '#cfd6da' },
    { id: 'toilet', name: '马桶', kind: 'toilet', rect: [4.8, 3.0, 0.42, 0.62], heightM: 0.75, lieOn: false, rfDensity: 'low', color: '#f4f6f7' },
  ];
  const base = buildScene({
    id: 'bench-h0', name: 'H0 单间·轻质',
    rooms, openings,
    interior: { material: 'drywall', thicknessM: 0.1 },
    exterior: { material: 'concrete', thicknessM: 0.2 },
    furniture,
    powerPoints: [[0.4, 0.4], [4.3, 1.0], [4.9, 3.8]],
    entries: [[2.3, 4.0]],
    interference: RF_SOURCES([
      ['wifi-ap', [3.0, 0.5], 10, 0.6], ['fridge', [7.4, 0.4], 2, 0.3], ['microwave', [7.4, 1.8], 4, 0.9],
    ]),
    privacyZones: [zoneOfRoom(rooms[0]!, '卧室隐私', 3), zoneOfRoom(rooms[2]!, '卫生间隐私', 2)],
    constraints: { budgetCny: 1500, forbiddenTechs: [], includeResearch: false, allowCameras: false, allowDrilling: true, maxSensors: 8 },
  });
  return finish(base, 'resident_single', residentsOf([['r1', 68, '住户甲', '#4fc3f7', { rrBpm: 16, hrBpm: 72 }, ['fall']]]), 'H0');
}

function h2(): Scene {
  const rooms: RoomSpec[] = [
    { id: 'living', name: '客厅', kind: 'living', rect: [0, 0, 3.4, 5.8] },
    { id: 'bedroom', name: '卧室', kind: 'bedroom', rect: [3.4, 0, 3.4, 4.0] },
    { id: 'storage', name: '储物间', kind: 'storage', rect: [3.4, 4.0, 3.0, 1.8] },
    { id: 'hallway', name: '走廊', kind: 'hallway', rect: [0, 5.8, 5.4, 1.2] },
    { id: 'bathroom', name: '卫生间', kind: 'bathroom', rect: [0, 7.0, 2.2, 1.8], wallMaterial: 'tile-brick' },
    { id: 'kitchen', name: '厨房', kind: 'kitchen', rect: [2.2, 7.0, 4.2, 1.8] },
    { id: 'entry', name: '玄关', kind: 'entry', rect: [5.4, 5.8, 1.0, 1.2] },
  ];
  const openings: OpeningSpec[] = [
    { id: 'door-living-bedroom', kind: 'door', rooms: ['living', 'bedroom'], at: 2.0, widthM: 0.85 },
    { id: 'door-living-study', kind: 'door', rooms: ['living', 'storage'], at: 4.9, widthM: 0.8 },
    { id: 'arch-living-hallway', kind: 'archway', rooms: ['living', 'hallway'], at: 1.6, widthM: 1.1 },
    { id: 'door-study-hallway', kind: 'door', rooms: ['storage', 'hallway'], at: 4.8, widthM: 0.9 },
    { id: 'door-bathroom', kind: 'door', rooms: ['hallway', 'bathroom'], at: 1.1, widthM: 0.7 },
    { id: 'arch-kitchen', kind: 'archway', rooms: ['hallway', 'kitchen'], at: 4.2, widthM: 0.9 },
    { id: 'door-entry-hall', kind: 'door', rooms: ['entry', 'hallway'], at: 6.4, widthM: 0.6 },
    { id: 'entry', kind: 'door', rooms: ['entry'], side: 'e', at: 6.4, widthM: 0.95, leafMaterial: 'metal' },
    { id: 'window-living', kind: 'window', rooms: ['living'], side: 'n', at: 1.7, widthM: 1.5 },
    { id: 'window-bedroom', kind: 'window', rooms: ['bedroom'], side: 'n', at: 5.1, widthM: 1.5 },
    { id: 'window-kitchen', kind: 'window', rooms: ['kitchen'], side: 's', at: 4.2, widthM: 1.0 },
    { id: 'window-bathroom', kind: 'window', rooms: ['bathroom'], side: 'w', at: 7.9, widthM: 0.6, sillM: 1.5 },
  ];
  const furniture: Furniture[] = [
    { id: 'bed', name: '床', kind: 'bed', rect: [3.8, 0.6, 1.8, 2.0], heightM: 0.5, lieOn: true, rfDensity: 'low', color: '#e8dcc8' },
    { id: 'wardrobe', name: '衣柜', kind: 'wardrobe', rect: [6.2, 0.3, 0.5, 1.8], heightM: 2.2, lieOn: false, rfDensity: 'high', color: '#8d6e4b' },
    { id: 'sofa', name: '沙发', kind: 'sofa', rect: [0.3, 1.6, 0.95, 2.1], heightM: 0.85, lieOn: true, rfDensity: 'medium', color: '#4e7a8a' },
    { id: 'tv-cabinet', name: '电视柜', kind: 'cabinet', rect: [2.9, 2.4, 0.4, 1.4], heightM: 0.5, lieOn: false, rfDensity: 'medium', color: '#5b4636' },
    { id: 'desk', name: '书桌', kind: 'desk', rect: [3.5, 4.2, 1.2, 0.6], heightM: 0.75, lieOn: false, rfDensity: 'medium', color: '#9c7a52' },
    { id: 'toilet', name: '马桶', kind: 'toilet', rect: [0.3, 7.2, 0.42, 0.62], heightM: 0.75, lieOn: false, rfDensity: 'low', color: '#f4f6f7' },
    { id: 'counter', name: '橱柜台面', kind: 'cabinet', rect: [2.4, 8.2, 2.0, 0.45], heightM: 0.9, lieOn: false, rfDensity: 'high', color: '#cfd6da' },
    { id: 'fridge', name: '冰箱', kind: 'fridge', rect: [5.8, 7.2, 0.5, 0.55], heightM: 1.8, lieOn: false, rfDensity: 'high', color: '#dfe4e8' },
  ];
  const interference = RF_SOURCES([
    ['wifi-ap', [3.2, 3.5], 12, 0.6], ['fridge', [6.0, 7.4], 2, 0.3], ['microwave', [2.8, 8.0], 4, 0.9],
    ['tv', [3.0, 3.0], 3.5, 0.5], ['sunny-window', [1.7, 0.1], 3, 0.7], ['heater', [0.4, 5.2], 2.5, 0.6],
  ]);
  const base = buildScene({
    id: 'bench-h2', name: 'H2 一居·砖混厚重',
    rooms, openings,
    interior: { material: 'brick', thicknessM: 0.12 },
    exterior: { material: 'brick-thick', thicknessM: 0.24 },
    furniture,
    powerPoints: [[0.3, 4.8], [3.8, 2.0], [1.0, 6.4], [2.6, 8.2], [5.2, 6.2]],
    entries: [[6.4, 6.4]],
    interference,
    privacyZones: [zoneOfRoom(rooms[1]!, '卧室隐私', 3), zoneOfRoom(rooms[4]!, '卫生间隐私', 2)],
    constraints: { budgetCny: 1500, forbiddenTechs: [], includeResearch: false, allowCameras: false, allowDrilling: true, maxSensors: 12 },
  });
  return finish(base, 'elderly_care', residentsOf([['r1', 72, '住户甲', '#4fc3f7', { rrBpm: 16, hrBpm: 72 }, ['fall', 'apnea']]]), 'H2');
}

function h4(): Scene {
  const rooms: RoomSpec[] = [
    { id: 'master', name: '主卧', kind: 'bedroom', rect: [0, 0, 4.0, 4.4] },
    { id: 'bedroom2', name: '次卧', kind: 'bedroom', rect: [7.4, 0, 3.6, 4.4] },
    { id: 'living', name: '客厅', kind: 'living', rect: [4.0, 0, 3.4, 4.4] },
    { id: 'hallway', name: '走廊', kind: 'hallway', rect: [0, 4.4, 7.4, 1.2] },
    { id: 'bathroom', name: '卫生间', kind: 'bathroom', rect: [0, 5.6, 1.8, 4.4], wallMaterial: 'tile-brick' },
    { id: 'kitchen', name: '厨房', kind: 'kitchen', rect: [1.8, 5.6, 2.0, 4.4] },
    { id: 'dining', name: '餐厅', kind: 'dining', rect: [3.8, 5.6, 1.6, 4.4] },
    { id: 'study', name: '书房', kind: 'study', rect: [5.4, 5.6, 2.0, 3.2] },
    { id: 'storage', name: '储物间', kind: 'storage', rect: [5.4, 8.8, 2.0, 1.2] },
  ];
  const openings: OpeningSpec[] = [
    { id: 'door-master-living', kind: 'door', rooms: ['master', 'living'], at: 2.0, widthM: 0.85 },
    { id: 'door-master-hall', kind: 'door', rooms: ['master', 'hallway'], at: 2.0, widthM: 0.85 },
    { id: 'arch-living-hall', kind: 'archway', rooms: ['living', 'hallway'], at: 5.7, widthM: 1.1 },
    { id: 'door-living-bedroom2', kind: 'door', rooms: ['living', 'bedroom2'], at: 2.2, widthM: 0.85 },
    { id: 'door-bathroom', kind: 'door', rooms: ['hallway', 'bathroom'], at: 0.9, widthM: 0.7 },
    { id: 'arch-kitchen', kind: 'archway', rooms: ['hallway', 'kitchen'], at: 2.8, widthM: 0.9 },
    { id: 'arch-dining', kind: 'archway', rooms: ['hallway', 'dining'], at: 4.6, widthM: 0.9 },
    { id: 'arch-study', kind: 'archway', rooms: ['hallway', 'study'], at: 6.4, widthM: 0.8 },
    { id: 'entry', kind: 'door', rooms: ['hallway'], side: 'w', at: 5.0, widthM: 0.95, leafMaterial: 'metal' },
    { id: 'window-master', kind: 'window', rooms: ['master'], side: 'n', at: 2.0, widthM: 1.5 },
    { id: 'window-living', kind: 'window', rooms: ['living'], side: 'n', at: 5.7, widthM: 1.6 },
    { id: 'window-bedroom2', kind: 'window', rooms: ['bedroom2'], side: 'n', at: 9.2, widthM: 1.5 },
    { id: 'window-bedroom2-e', kind: 'window', rooms: ['bedroom2'], side: 'e', at: 2.2, widthM: 1.2 },
    { id: 'window-kitchen', kind: 'window', rooms: ['kitchen'], side: 's', at: 2.8, widthM: 1.0 },
    { id: 'window-bathroom', kind: 'window', rooms: ['bathroom'], side: 's', at: 0.9, widthM: 0.6, sillM: 1.5 },
    { id: 'window-dining', kind: 'window', rooms: ['dining'], side: 's', at: 4.6, widthM: 0.9 },
    { id: 'window-storage', kind: 'window', rooms: ['storage'], side: 's', at: 6.4, widthM: 0.8 },
    { id: 'door-study-storage', kind: 'door', rooms: ['study', 'storage'], at: 6.4, widthM: 0.7 },
  ];
  const furniture: Furniture[] = [
    { id: 'bed-master', name: '主卧床', kind: 'bed', rect: [0.5, 0.6, 1.8, 2.0], heightM: 0.5, lieOn: true, rfDensity: 'low', color: '#e8dcc8' },
    { id: 'bed-second', name: '次卧床', kind: 'bed', rect: [8.0, 0.6, 1.8, 2.0], heightM: 0.5, lieOn: true, rfDensity: 'low', color: '#dfe3ea' },
    { id: 'sofa', name: '沙发', kind: 'sofa', rect: [4.3, 1.0, 0.95, 2.1], heightM: 0.85, lieOn: true, rfDensity: 'medium', color: '#4e7a8a' },
    { id: 'dining-table', name: '餐桌', kind: 'table', rect: [3.9, 6.8, 1.3, 0.8], heightM: 0.75, lieOn: false, rfDensity: 'medium', color: '#9c7a52' },
    { id: 'counter', name: '橱柜台面', kind: 'cabinet', rect: [2.0, 8.8, 1.5, 0.4], heightM: 0.9, lieOn: false, rfDensity: 'high', color: '#cfd6da' },
    { id: 'toilet', name: '马桶', kind: 'toilet', rect: [0.3, 6.0, 0.42, 0.62], heightM: 0.75, lieOn: false, rfDensity: 'low', color: '#f4f6f7' },
    { id: 'desk', name: '书桌', kind: 'desk', rect: [5.6, 7.0, 1.2, 0.6], heightM: 0.75, lieOn: false, rfDensity: 'medium', color: '#9c7a52' },
    { id: 'wardrobe', name: '衣柜', kind: 'wardrobe', rect: [3.3, 0.4, 0.55, 1.8], heightM: 2.2, lieOn: false, rfDensity: 'high', color: '#8d6e4b' },
  ];
  const interference = RF_SOURCES([
    ['wifi-ap', [5.5, 2.5], 12, 0.6], ['fridge', [3.2, 9.2], 2, 0.3], ['microwave', [2.8, 8.4], 4, 0.9],
    ['tv', [5.8, 2.2], 3.5, 0.5], ['hvac', [9.6, 0.4], 3, 0.5], ['washing-machine', [2.4, 9.2], 2.5, 0.5],
    ['heater', [0.4, 5.2], 2.5, 0.6], ['sunny-window', [2.0, 0.1], 3, 0.7],
  ]);
  const base = buildScene({
    id: 'bench-h4', name: 'H4 两居·L形',
    rooms, openings,
    interior: { material: 'lightblock', thicknessM: 0.1 },
    exterior: { material: 'shearwall', thicknessM: 0.25 },
    furniture,
    powerPoints: [[0.3, 4.0], [4.2, 2.0], [5.0, 4.0], [8.0, 4.0], [0.6, 5.0], [2.5, 8.0], [4.5, 8.0], [6.4, 8.0]],
    entries: [[0, 5.0]],
    interference,
    privacyZones: [zoneOfRoom(rooms[0]!, '主卧隐私', 3), zoneOfRoom(rooms[1]!, '次卧隐私', 3), zoneOfRoom(rooms[4]!, '卫生间隐私', 2)],
    constraints: { budgetCny: 5000, forbiddenTechs: [], includeResearch: false, allowCameras: false, allowDrilling: true, maxSensors: 16 },
  });
  return finish(base, 'couple', residentsOf([
    ['r1', 72, '住户甲', '#4fc3f7', { rrBpm: 16, hrBpm: 72 }, ['fall']],
    ['r2', 45, '住户乙', '#ffb74d', { rrBpm: 15, hrBpm: 68 }],
    ['r3', 14, '住户丙', '#81c784', { rrBpm: 16, hrBpm: 76 }],
  ]), 'H4');
}

function h5(): Scene {
  const rooms: RoomSpec[] = [
    { id: 'master', name: '主卧', kind: 'bedroom', rect: [0, 0, 4.0, 4.4] },
    { id: 'bath1', name: '主卫', kind: 'bathroom', rect: [4.0, 0, 1.8, 4.4], wallMaterial: 'tile-brick' },
    { id: 'bedroom2', name: '次卧', kind: 'bedroom', rect: [5.8, 0, 3.0, 4.4] },
    { id: 'bedroom3', name: '三卧', kind: 'bedroom', rect: [8.8, 0, 3.2, 4.4] },
    { id: 'corridor', name: '走廊', kind: 'hallway', rect: [0, 4.4, 12.0, 1.2] },
    { id: 'living', name: '客厅', kind: 'living', rect: [0, 5.6, 5.2, 4.4] },
    { id: 'dining', name: '餐厅', kind: 'dining', rect: [5.2, 5.6, 2.4, 4.4] },
    { id: 'kitchen', name: '厨房', kind: 'kitchen', rect: [7.6, 5.6, 2.6, 2.2] },
    { id: 'bath2', name: '客卫', kind: 'bathroom', rect: [10.2, 5.6, 1.8, 2.2], wallMaterial: 'tile-brick' },
    { id: 'balcony', name: '阳台', kind: 'balcony', rect: [7.6, 7.8, 4.4, 2.2] },
  ];
  const openings: OpeningSpec[] = [
    { id: 'door-master', kind: 'door', rooms: ['master', 'corridor'], at: 2.0, widthM: 0.85 },
    { id: 'door-bath1', kind: 'door', rooms: ['bath1', 'corridor'], at: 4.9, widthM: 0.7 },
    { id: 'door-bedroom2', kind: 'door', rooms: ['bedroom2', 'corridor'], at: 7.3, widthM: 0.85 },
    { id: 'door-bedroom3', kind: 'door', rooms: ['bedroom3', 'corridor'], at: 10.4, widthM: 0.85 },
    { id: 'arch-living', kind: 'archway', rooms: ['corridor', 'living'], at: 2.6, widthM: 1.2 },
    { id: 'arch-dining', kind: 'archway', rooms: ['corridor', 'dining'], at: 6.4, widthM: 1.0 },
    { id: 'arch-kitchen', kind: 'archway', rooms: ['corridor', 'kitchen'], at: 8.9, widthM: 0.9 },
    { id: 'door-bath2', kind: 'door', rooms: ['corridor', 'bath2'], at: 11.1, widthM: 0.7 },
    { id: 'arch-kitchen-dining', kind: 'archway', rooms: ['kitchen', 'dining'], at: 6.7, widthM: 0.9 },
    { id: 'arch-dining-balcony', kind: 'archway', rooms: ['dining', 'balcony'], at: 8.9, widthM: 0.9 },
    { id: 'arch-kitchen-balcony', kind: 'archway', rooms: ['kitchen', 'balcony'], at: 8.9, widthM: 0.9 },
    { id: 'entry', kind: 'door', rooms: ['corridor'], side: 'e', at: 5.0, widthM: 0.95, leafMaterial: 'metal' },
    { id: 'window-master', kind: 'window', rooms: ['master'], side: 'n', at: 2.0, widthM: 1.5 },
    { id: 'window-bath1', kind: 'window', rooms: ['bath1'], side: 'n', at: 4.9, widthM: 0.6, sillM: 1.5 },
    { id: 'window-bedroom2', kind: 'window', rooms: ['bedroom2'], side: 'n', at: 7.3, widthM: 1.3 },
    { id: 'window-bedroom3', kind: 'window', rooms: ['bedroom3'], side: 'n', at: 10.4, widthM: 1.4 },
    { id: 'window-living', kind: 'window', rooms: ['living'], side: 's', at: 2.6, widthM: 1.8 },
    { id: 'window-dining', kind: 'window', rooms: ['dining'], side: 's', at: 6.4, widthM: 1.2 },
    { id: 'window-balcony', kind: 'window', rooms: ['balcony'], side: 's', at: 9.8, widthM: 1.8 },
  ];
  // Note: kitchen-bath2 share a wall; kitchen/dining share x=7.6 (at=y 6.7); dining/balcony share y=7.8 (at=x 8.9).
  return buildH5Like('bench-h5', 'H5 三居·剪力墙', rooms, openings, 'shearwall', 'drywall', 0.1, [
    ['wifi-ap', [6.0, 5.0], 16, 0.6], ['microwave', [8.6, 6.2], 4, 0.9], ['fridge', [9.8, 6.2], 2, 0.3],
    ['tv', [2.6, 8.5], 3.5, 0.5], ['hvac', [9.5, 0.3], 3, 0.5], ['heater', [2.0, 9.8], 2.5, 0.6],
    ['washing-machine', [8.0, 6.8], 2.5, 0.5], ['sunny-window', [2.6, 0.05], 3, 0.7],
  ], [
    ['r1', 70, '住户甲', '#4fc3f7', { rrBpm: 16, hrBpm: 72 }, ['fall', 'apnea']],
    ['r2', 68, '住户乙', '#ffb74d', { rrBpm: 17, hrBpm: 70 }, ['fall', 'cardiac']],
    ['r3', 42, '住户丙', '#81c784', { rrBpm: 15, hrBpm: 66 }],
    ['r4', 16, '住户丁', '#ba68c8', { rrBpm: 16, hrBpm: 78 }],
  ], 'family_4', 5000, 20, 12);
}

function h6(): Scene {
  const rooms: RoomSpec[] = [
    { id: 'master', name: '主卧', kind: 'bedroom', rect: [0, 0, 5.2, 4.6] },
    { id: 'bath1', name: '主卫', kind: 'bathroom', rect: [5.2, 0, 2.2, 4.6], wallMaterial: 'tile-brick' },
    { id: 'bedroom2', name: '次卧', kind: 'bedroom', rect: [7.4, 0, 3.8, 4.6] },
    { id: 'bedroom3', name: '三卧', kind: 'bedroom', rect: [11.2, 0, 3.8, 4.6] },
    { id: 'corridor', name: '走廊', kind: 'hallway', rect: [0, 4.6, 15.0, 1.4] },
    { id: 'living', name: '客厅', kind: 'living', rect: [0, 6.0, 7.4, 4.4] },
    { id: 'kitchen', name: '开放厨房', kind: 'kitchen', rect: [7.4, 6.0, 3.2, 2.4], wallMaterial: 'lightblock' },
    { id: 'dining', name: '餐厅', kind: 'dining', rect: [10.6, 6.0, 2.6, 2.4], wallMaterial: 'drywall' },
    { id: 'bath2', name: '客卫', kind: 'bathroom', rect: [13.2, 6.0, 1.8, 2.4], wallMaterial: 'tile-brick' },
    { id: 'balcony', name: '阳台', kind: 'balcony', rect: [7.4, 8.4, 7.6, 2.0] },
  ];
  // Interior defaults to timber; room overrides add all remaining wall materials, so this home uses all 11.
  rooms[0]!.wallMaterial = 'brick-thick';
  rooms[2]!.wallMaterial = 'brick';
  rooms[3]!.wallMaterial = 'concrete';
  const openings: OpeningSpec[] = [
    { id: 'door-master', kind: 'door', rooms: ['master', 'corridor'], at: 2.6, widthM: 0.9 },
    { id: 'door-bath1', kind: 'door', rooms: ['bath1', 'corridor'], at: 6.3, widthM: 0.7 },
    { id: 'door-bedroom2', kind: 'door', rooms: ['bedroom2', 'corridor'], at: 9.3, widthM: 0.85 },
    { id: 'door-bedroom3', kind: 'door', rooms: ['bedroom3', 'corridor'], at: 13.1, widthM: 0.85 },
    { id: 'arch-living', kind: 'archway', rooms: ['corridor', 'living'], at: 3.7, widthM: 1.2 },
    { id: 'arch-kitchen', kind: 'archway', rooms: ['corridor', 'kitchen'], at: 9.0, widthM: 0.9 },
    { id: 'arch-dining', kind: 'archway', rooms: ['corridor', 'dining'], at: 11.9, widthM: 0.9 },
    { id: 'door-bath2', kind: 'door', rooms: ['corridor', 'bath2'], at: 14.1, widthM: 0.7 },
    { id: 'arch-kitchen-balcony', kind: 'archway', rooms: ['kitchen', 'balcony'], at: 9.0, widthM: 1.0 },
    { id: 'arch-dining-balcony', kind: 'archway', rooms: ['dining', 'balcony'], at: 11.9, widthM: 1.0 },
    { id: 'entry', kind: 'door', rooms: ['corridor'], side: 'w', at: 5.3, widthM: 1.0, leafMaterial: 'metal' },
    { id: 'window-master', kind: 'window', rooms: ['master'], side: 'n', at: 2.6, widthM: 1.8 },
    { id: 'window-bath1', kind: 'window', rooms: ['bath1'], side: 'n', at: 6.3, widthM: 0.6, sillM: 1.5 },
    { id: 'window-bedroom2', kind: 'window', rooms: ['bedroom2'], side: 'n', at: 9.3, widthM: 1.5 },
    { id: 'window-bedroom3', kind: 'window', rooms: ['bedroom3'], side: 'n', at: 13.1, widthM: 1.5 },
    { id: 'window-living', kind: 'window', rooms: ['living'], side: 's', at: 3.7, widthM: 2.0 },
    { id: 'window-balcony', kind: 'window', rooms: ['balcony'], side: 's', at: 11.3, widthM: 2.0 },
  ];
  const furniture: Furniture[] = [
    { id: 'bed-master', name: '主卧床', kind: 'bed', rect: [0.8, 0.7, 1.8, 2.0], heightM: 0.5, lieOn: true, rfDensity: 'low', color: '#e8dcc8' },
    { id: 'bed-second', name: '次卧床', kind: 'bed', rect: [8.0, 0.7, 1.8, 2.0], heightM: 0.5, lieOn: true, rfDensity: 'low', color: '#dfe3ea' },
    { id: 'bed-third', name: '三卧床', kind: 'bed', rect: [12.0, 0.7, 1.8, 2.0], heightM: 0.5, lieOn: true, rfDensity: 'low', color: '#dfe3ea' },
    { id: 'sofa', name: '沙发', kind: 'sofa', rect: [0.2, 6.6, 0.95, 2.2], heightM: 0.85, lieOn: true, rfDensity: 'medium', color: '#4e7a8a' },
    { id: 'dining-table', name: '餐桌', kind: 'table', rect: [11.0, 6.4, 1.6, 0.9], heightM: 0.75, lieOn: false, rfDensity: 'medium', color: '#9c7a52' },
    { id: 'counter', name: '橱柜台面', kind: 'cabinet', rect: [7.6, 7.6, 2.0, 0.4], heightM: 0.9, lieOn: false, rfDensity: 'high', color: '#cfd6da' },
    { id: 'toilet-bath1', name: '主卫马桶', kind: 'toilet', rect: [5.5, 3.5, 0.42, 0.62], heightM: 0.75, lieOn: false, rfDensity: 'low', color: '#f4f6f7' },
    { id: 'toilet-bath2', name: '客卫马桶', kind: 'toilet', rect: [13.5, 7.2, 0.42, 0.62], heightM: 0.75, lieOn: false, rfDensity: 'low', color: '#f4f6f7' },
    { id: 'wardrobe', name: '衣柜', kind: 'wardrobe', rect: [11.3, 0.5, 0.5, 1.8], heightM: 2.2, lieOn: false, rfDensity: 'high', color: '#8d6e4b' },
  ];
  const interference = RF_SOURCES([
    ['wifi-ap', [8.0, 5.0], 16, 0.6], ['tv', [3.5, 7.0], 3.5, 0.5], ['speaker', [5.8, 7.2], 4, 0.6],
    ['fan', [4.5, 8.0], 3, 0.5], ['hvac', [10.0, 0.4], 3, 0.5], ['fridge', [10.2, 8.0], 2, 0.3],
    ['microwave', [8.2, 6.8], 4, 0.9], ['appliance', [9.5, 8.0], 3, 0.4], ['curtain', [12.5, 10.2], 1.5, 0.3],
    ['sunny-window', [2.6, 0.1], 3, 0.7],
  ]);
  const base = buildScene({
    id: 'bench-h6', name: 'H6 三居·大平层',
    rooms, openings,
    interior: { material: 'timber', thicknessM: 0.04 },
    exterior: { material: 'shearwall', thicknessM: 0.25 },
    furniture,
    powerPoints: [[0.4, 4.2], [5.0, 2.0], [8.4, 4.2], [12.0, 4.2], [1.0, 5.6], [2.0, 9.6], [6.2, 9.6], [8.0, 7.2], [12.0, 7.2], [12.0, 9.4], [13.8, 7.8]],
    entries: [[0, 5.3]],
    interference,
    privacyZones: [zoneOfRoom(rooms[0]!, '主卧隐私', 3), zoneOfRoom(rooms[2]!, '次卧隐私', 3), zoneOfRoom(rooms[3]!, '三卧隐私', 3), zoneOfRoom(rooms[1]!, '主卫隐私', 2), zoneOfRoom(rooms[8]!, '客卫隐私', 2)],
    constraints: { budgetCny: 8000, forbiddenTechs: [], includeResearch: false, allowCameras: false, allowDrilling: true, maxSensors: 24 },
  });
  return finish(base, 'both', residentsOf([
    ['r1', 70, '住户甲', '#4fc3f7', { rrBpm: 16, hrBpm: 72 }, ['fall', 'apnea']],
    ['r2', 68, '住户乙', '#ffb74d', { rrBpm: 17, hrBpm: 70 }, ['fall']],
    ['r3', 42, '住户丙', '#81c784', { rrBpm: 15, hrBpm: 66 }],
    ['r4', 16, '住户丁', '#ba68c8', { rrBpm: 16, hrBpm: 78 }],
  ]), 'H6');
}

function h7(): Scene {
  const rooms: RoomSpec[] = [
    { id: 'master', name: '主卧', kind: 'bedroom', rect: [0, 0, 5.2, 5.0] },
    { id: 'bath1', name: '主卫', kind: 'bathroom', rect: [5.2, 0, 2.2, 5.0], wallMaterial: 'tile-brick' },
    { id: 'bedroom2', name: '次卧', kind: 'bedroom', rect: [7.4, 0, 3.8, 5.0] },
    { id: 'bedroom3', name: '三卧', kind: 'bedroom', rect: [11.2, 0, 3.8, 5.0] },
    { id: 'corridor', name: '走廊', kind: 'hallway', rect: [0, 5.0, 15.0, 1.8] },
    { id: 'living', name: '客厅', kind: 'living', rect: [0, 6.8, 7.4, 6.2] },
    { id: 'kitchen', name: '厨房', kind: 'kitchen', rect: [7.4, 6.8, 3.2, 3.0] },
    { id: 'dining', name: '餐厅', kind: 'dining', rect: [10.6, 6.8, 2.6, 3.0] },
    { id: 'bath2', name: '客卫', kind: 'bathroom', rect: [13.2, 6.8, 1.8, 3.0], wallMaterial: 'tile-brick' },
    { id: 'balcony', name: '阳台', kind: 'balcony', rect: [7.4, 9.8, 7.6, 3.2] },
  ];
  const openings: OpeningSpec[] = [
    { id: 'door-master', kind: 'door', rooms: ['master', 'corridor'], at: 2.6, widthM: 0.9 },
    { id: 'door-bath1', kind: 'door', rooms: ['bath1', 'corridor'], at: 6.3, widthM: 0.7 },
    { id: 'door-bedroom2', kind: 'door', rooms: ['bedroom2', 'corridor'], at: 9.3, widthM: 0.85 },
    { id: 'door-bedroom3', kind: 'door', rooms: ['bedroom3', 'corridor'], at: 13.1, widthM: 0.85 },
    { id: 'arch-living', kind: 'archway', rooms: ['corridor', 'living'], at: 3.7, widthM: 1.2 },
    { id: 'arch-kitchen', kind: 'archway', rooms: ['corridor', 'kitchen'], at: 9.0, widthM: 0.9 },
    { id: 'arch-dining', kind: 'archway', rooms: ['corridor', 'dining'], at: 11.9, widthM: 0.9 },
    { id: 'door-bath2', kind: 'door', rooms: ['corridor', 'bath2'], at: 14.1, widthM: 0.7 },
    { id: 'arch-kitchen-balcony', kind: 'archway', rooms: ['kitchen', 'balcony'], at: 9.0, widthM: 1.0 },
    { id: 'arch-dining-balcony', kind: 'archway', rooms: ['dining', 'balcony'], at: 11.9, widthM: 1.0 },
    { id: 'entry', kind: 'door', rooms: ['corridor'], side: 'w', at: 5.9, widthM: 1.0, leafMaterial: 'metal' },
    { id: 'window-master', kind: 'window', rooms: ['master'], side: 'n', at: 2.6, widthM: 1.8 },
    { id: 'window-bath1', kind: 'window', rooms: ['bath1'], side: 'n', at: 6.3, widthM: 0.6, sillM: 1.5 },
    { id: 'window-bedroom2', kind: 'window', rooms: ['bedroom2'], side: 'n', at: 9.3, widthM: 1.5 },
    { id: 'window-bedroom3', kind: 'window', rooms: ['bedroom3'], side: 'n', at: 13.1, widthM: 1.5 },
    { id: 'window-living', kind: 'window', rooms: ['living'], side: 's', at: 3.7, widthM: 2.2 },
    { id: 'window-balcony', kind: 'window', rooms: ['balcony'], side: 's', at: 11.3, widthM: 2.0 },
  ];
  const furniture: Furniture[] = [
    { id: 'bed-master', name: '主卧床', kind: 'bed', rect: [0.8, 0.8, 1.8, 2.0], heightM: 0.5, lieOn: true, rfDensity: 'low', color: '#e8dcc8' },
    { id: 'bed-second', name: '次卧床', kind: 'bed', rect: [8.0, 0.8, 1.8, 2.0], heightM: 0.5, lieOn: true, rfDensity: 'low', color: '#dfe3ea' },
    { id: 'bed-third', name: '三卧床', kind: 'bed', rect: [12.0, 0.8, 1.8, 2.0], heightM: 0.5, lieOn: true, rfDensity: 'low', color: '#dfe3ea' },
    { id: 'sofa', name: '沙发', kind: 'sofa', rect: [0.3, 8.0, 0.95, 2.2], heightM: 0.85, lieOn: true, rfDensity: 'medium', color: '#4e7a8a' },
    { id: 'dining-table', name: '餐桌', kind: 'table', rect: [11.0, 7.4, 1.6, 0.9], heightM: 0.75, lieOn: false, rfDensity: 'medium', color: '#9c7a52' },
    { id: 'counter', name: '橱柜台面', kind: 'cabinet', rect: [7.6, 9.0, 2.0, 0.4], heightM: 0.9, lieOn: false, rfDensity: 'high', color: '#cfd6da' },
    { id: 'toilet-bath1', name: '主卫马桶', kind: 'toilet', rect: [5.5, 3.8, 0.42, 0.62], heightM: 0.75, lieOn: false, rfDensity: 'low', color: '#f4f6f7' },
    { id: 'toilet-bath2', name: '客卫马桶', kind: 'toilet', rect: [13.5, 8.2, 0.42, 0.62], heightM: 0.75, lieOn: false, rfDensity: 'low', color: '#f4f6f7' },
    { id: 'wardrobe', name: '衣柜', kind: 'wardrobe', rect: [3.4, 0.5, 0.55, 1.8], heightM: 2.2, lieOn: false, rfDensity: 'high', color: '#8d6e4b' },
  ];
  const interference = RF_SOURCES([
    ['wifi-ap', [8.0, 6.2], 18, 0.6], ['tv', [3.5, 8.2], 3.5, 0.5], ['fridge', [10.2, 9.2], 2, 0.3],
    ['microwave', [8.2, 7.4], 4, 0.9], ['hvac', [10.0, 0.4], 3, 0.5], ['heater', [2.0, 12.0], 2.5, 0.6],
    ['washing-machine', [8.0, 7.6], 2.5, 0.5], ['shower-steam', [6.2, 4.2], 1.6, 0.6],
  ]);
  const base = buildScene({
    id: 'bench-h7', name: 'H7 三居·中心走廊大进深',
    rooms, openings,
    interior: { material: 'timber', thicknessM: 0.04 },
    exterior: { material: 'brick', thicknessM: 0.12 },
    furniture,
    powerPoints: [[0.4, 4.6], [5.0, 2.0], [8.4, 4.6], [12.0, 4.6], [1.0, 6.2], [2.0, 11.5], [6.2, 11.5], [8.0, 7.8], [12.0, 7.8], [12.0, 11.0], [14.0, 8.8]],
    entries: [[0, 5.9]],
    interference,
    privacyZones: [zoneOfRoom(rooms[0]!, '主卧隐私', 3), zoneOfRoom(rooms[2]!, '次卧隐私', 3), zoneOfRoom(rooms[3]!, '三卧隐私', 3), zoneOfRoom(rooms[1]!, '主卫隐私', 2), zoneOfRoom(rooms[8]!, '客卫隐私', 2)],
    constraints: { budgetCny: 12000, forbiddenTechs: [], includeResearch: false, allowCameras: false, allowDrilling: true, maxSensors: 32 },
  });
  return finish(base, 'both', residentsOf([
    ['r1', 70, '住户甲', '#4fc3f7', { rrBpm: 16, hrBpm: 72 }, ['fall', 'apnea']],
    ['r2', 68, '住户乙', '#ffb74d', { rrBpm: 17, hrBpm: 70 }, ['fall']],
    ['r3', 42, '住户丙', '#81c784', { rrBpm: 15, hrBpm: 66 }],
    ['r4', 16, '住户丁', '#ba68c8', { rrBpm: 16, hrBpm: 78 }],
  ]), 'H7');
}

/** Shared builder for H5 (keeps the function under the file-size limit). */
function buildH5Like(
  id: string, name: string, rooms: RoomSpec[], openings: OpeningSpec[],
  exteriorMaterial: 'shearwall' | 'brick', interiorMaterial: 'drywall' | 'timber', interiorThickness: number,
  interferenceKinds: Array<[Interference['kind'], [number, number], number, number]>,
  residents: Array<[string, number, string, string, Resident['baseline'], string[]?]>,
  profile: RequirementProfile, budgetCny: number, maxSensors: number, width: number,
): Scene {
  const furniture: Furniture[] = [
    { id: 'bed-master', name: '主卧床', kind: 'bed', rect: [0.6, 0.6, 1.8, 2.0], heightM: 0.5, lieOn: true, rfDensity: 'low', color: '#e8dcc8' },
    { id: 'bed-second', name: '次卧床', kind: 'bed', rect: [6.0, 0.6, 1.8, 2.0], heightM: 0.5, lieOn: true, rfDensity: 'low', color: '#dfe3ea' },
    { id: 'bed-third', name: '三卧床', kind: 'bed', rect: [9.1, 0.6, 1.8, 2.0], heightM: 0.5, lieOn: true, rfDensity: 'low', color: '#dfe3ea' },
    { id: 'sofa', name: '沙发', kind: 'sofa', rect: [0.3, 6.3, 0.95, 2.1], heightM: 0.85, lieOn: true, rfDensity: 'medium', color: '#4e7a8a' },
    { id: 'dining-table', name: '餐桌', kind: 'table', rect: [5.5, 6.3, 1.6, 0.9], heightM: 0.75, lieOn: false, rfDensity: 'medium', color: '#9c7a52' },
    { id: 'counter', name: '橱柜台面', kind: 'cabinet', rect: [7.8, 7.0, 1.8, 0.4], heightM: 0.9, lieOn: false, rfDensity: 'high', color: '#cfd6da' },
    { id: 'toilet-bath1', name: '主卫马桶', kind: 'toilet', rect: [4.4, 3.2, 0.42, 0.62], heightM: 0.75, lieOn: false, rfDensity: 'low', color: '#f4f6f7' },
    { id: 'toilet-bath2', name: '客卫马桶', kind: 'toilet', rect: [10.4, 6.2, 0.42, 0.62], heightM: 0.75, lieOn: false, rfDensity: 'low', color: '#f4f6f7' },
    { id: 'wardrobe', name: '衣柜', kind: 'wardrobe', rect: [3.3, 0.4, 0.55, 1.8], heightM: 2.2, lieOn: false, rfDensity: 'high', color: '#8d6e4b' },
  ];
  const base = buildScene({
    id, name, rooms, openings,
    interior: { material: interiorMaterial, thicknessM: interiorThickness },
    exterior: { material: exteriorMaterial, thicknessM: 0.25 },
    furniture,
    powerPoints: [[0.3, 4.2], [4.3, 2.0], [6.0, 4.2], [9.0, 4.2], [1.0, 5.0], [2.0, 9.0], [6.5, 9.0], [8.0, 7.0], [11.0, 7.0], [8.0, 8.5]],
    entries: [[width, 5.0]],
    interference: RF_SOURCES(interferenceKinds),
    privacyZones: [zoneOfRoom(rooms[0]!, '主卧隐私', 3), zoneOfRoom(rooms[2]!, '次卧隐私', 3), zoneOfRoom(rooms[3]!, '三卧隐私', 3), zoneOfRoom(rooms[1]!, '主卫隐私', 2), zoneOfRoom(rooms[8]!, '客卫隐私', 2)],
    constraints: { budgetCny, forbiddenTechs: [], includeResearch: false, allowCameras: false, allowDrilling: true, maxSensors },
  });
  return finish(base, profile, residentsOf(residents), id === 'bench-h5' ? 'H5' : id);
}

const CACHE = new Map<HomeId, Scene>();

/** Return a fresh copy of a fixed benchmark home; H1/H3 clone the legacy presets unchanged. */
export function benchmarkHome(id: HomeId): Scene {
  const cached = CACHE.get(id);
  if (cached) return clone(cached);
  let scene: Scene;
  switch (id) {
    case 'H0': scene = h0(); break;
    case 'H1': scene = oneBedroomScene(); break;
    case 'H2': scene = h2(); break;
    case 'H3': scene = twoBedroomScene(); break;
    case 'H4': scene = h4(); break;
    case 'H5': scene = h5(); break;
    case 'H6': scene = h6(); break;
    case 'H7': scene = h7(); break;
  }
  CACHE.set(id, scene);
  return clone(scene);
}

export const HOME_IDS: readonly HomeId[] = ['H0', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'H7'];
export const LEGACY_HOME_IDS: readonly HomeId[] = ['H1', 'H3'];

export function benchmarkHomes(): Scene[] {
  return HOME_IDS.map((id) => benchmarkHome(id));
}
