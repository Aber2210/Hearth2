// Benchmark overlays: material constructions (M1-M5) and environment profiles (E1-E8).
import { Scene, WALL_MATERIALS, type Interference, type InterferenceKind, type WallMaterial } from '../scene.ts';

export type MaterialOverlayId = 'M1' | 'M2' | 'M3' | 'M4' | 'M5';
export type EnvironmentId = 'E1' | 'E2' | 'E3' | 'E4' | 'E5' | 'E6' | 'E7' | 'E8';

export const MATERIAL_OVERLAYS: Record<MaterialOverlayId, { name: string; description: string }> = {
  M1: { name: '轻质隔墙', description: '混凝土外墙 + 石膏板/轻质砌块内隔墙 + 瓷砖湿区' },
  M2: { name: '砖混', description: '砖/承重砖外墙 + 砖/轻质砌块内隔墙' },
  M3: { name: '剪力墙', description: '剪力墙/混凝土外墙 + 轻质砌块/石膏板内隔墙' },
  M4: { name: '老旧薄墙', description: '砖外墙 + 木隔墙/石膏板内隔墙' },
  M5: { name: '复合全材质', description: '一户内轮换出现全部 11 种墙体材料' },
};

/** Material overlay must-test homes (spec §4.2). */
export const MATERIAL_MATRIX: Record<MaterialOverlayId, readonly string[]> = {
  M1: ['H0', 'H2'],
  M2: ['H2', 'H4'],
  M3: ['H5', 'H6'],
  M4: ['H4', 'H6'],
  M5: ['H6', 'H7'],
};

const HEAVY = new Set<WallMaterial>(['concrete', 'shearwall', 'brick', 'brick-thick']);

function overlayMaterial(base: WallMaterial, index: number, id: MaterialOverlayId): WallMaterial {
  if (id === 'M5') return WALL_MATERIALS[index % WALL_MATERIALS.length]!;
  if (base === 'tile-brick') return 'tile-brick';
  if (id === 'M4') return HEAVY.has(base) ? 'brick' : index % 2 === 0 ? 'timber' : 'drywall';
  if (!HEAVY.has(base)) {
    if (id === 'M1') return index % 2 === 0 ? 'drywall' : 'lightblock';
    if (id === 'M2') return index % 2 === 0 ? 'brick' : 'lightblock';
    return index % 2 === 0 ? 'lightblock' : 'drywall';
  }
  if (id === 'M1') return 'concrete';
  if (id === 'M2') return index % 2 === 0 ? 'brick' : 'brick-thick';
  return index % 2 === 0 ? 'shearwall' : 'concrete';
}

/** Clone a home and replace wall/door/window materials according to a construction overlay. */
export function applyMaterialOverlay(scene: Scene, id: MaterialOverlayId): Scene {
  const out = Scene.parse(JSON.parse(JSON.stringify(scene)) as unknown);
  let doorNumber = 0;
  out.walls.forEach((wall, i) => {
    wall.material = overlayMaterial(wall.material, i, id);
    const opening = wall.opening;
    if (!opening) return;
    if (opening.kind === 'window') {
      opening.leafMaterial = 'glass';
    } else if (id === 'M5') {
      opening.leafMaterial = WALL_MATERIALS[(i + 3) % WALL_MATERIALS.length]!;
    } else {
      // First door is the entry (metal); the rest are interior wood doors.
      opening.leafMaterial = doorNumber++ === 0 ? 'metal' : 'wood';
    }
  });
  out.provenance['overlay.material'] = { source: 'default', confidence: 1, note: `material overlay ${id}` };
  return out;
}

interface SourceSpec {
  fx: number;
  fy: number;
  radiusM: number;
  strength: number;
}

/** Fractional position in the home bounding box, radius and strength for each interference kind. */
export const ENVIRONMENT_SOURCES: Record<InterferenceKind, SourceSpec> = {
  microwave: { fx: 0.82, fy: 0.22, radiusM: 4, strength: 0.9 },
  'wifi-ap': { fx: 0.5, fy: 0.5, radiusM: 12, strength: 0.6 },
  'bt-device': { fx: 0.68, fy: 0.42, radiusM: 3, strength: 0.4 },
  'wireless-camera': { fx: 0.22, fy: 0.3, radiusM: 4, strength: 0.5 },
  fan: { fx: 0.42, fy: 0.6, radiusM: 3, strength: 0.5 },
  hvac: { fx: 0.22, fy: 0.16, radiusM: 3, strength: 0.5 },
  'washing-machine': { fx: 0.76, fy: 0.76, radiusM: 2.5, strength: 0.5 },
  fridge: { fx: 0.8, fy: 0.72, radiusM: 2, strength: 0.3 },
  heater: { fx: 0.12, fy: 0.84, radiusM: 2.5, strength: 0.6 },
  'sunny-window': { fx: 0.5, fy: 0.06, radiusM: 3, strength: 0.7 },
  tv: { fx: 0.4, fy: 0.4, radiusM: 3.5, strength: 0.5 },
  speaker: { fx: 0.6, fy: 0.52, radiusM: 4, strength: 0.6 },
  'shower-steam': { fx: 0.2, fy: 0.8, radiusM: 1.6, strength: 0.6 },
  pet: { fx: 0.5, fy: 0.62, radiusM: 3, strength: 0.5 },
  construction: { fx: 0.5, fy: 0.5, radiusM: 8, strength: 0.4 },
  appliance: { fx: 0.7, fy: 0.24, radiusM: 3, strength: 0.4 },
  curtain: { fx: 0.5, fy: 0.12, radiusM: 1.5, strength: 0.3 },
};

export const ENVIRONMENT_PROFILES: Record<EnvironmentId, { name: string; kinds: readonly InterferenceKind[] }> = {
  E1: { name: '安静空置', kinds: ['wifi-ap', 'fridge'] },
  E2: { name: '夜间睡眠', kinds: ['wifi-ap', 'fridge'] },
  E3: { name: '居家活动', kinds: ['wifi-ap', 'tv', 'speaker', 'fan', 'hvac', 'bt-device', 'wireless-camera', 'fridge'] },
  E4: { name: '厨房峰值', kinds: ['wifi-ap', 'microwave', 'fridge', 'appliance', 'fan', 'tv'] },
  E5: { name: '卫浴', kinds: ['wifi-ap', 'shower-steam', 'fan', 'heater'] },
  E6: { name: '夏季高温强日照', kinds: ['wifi-ap', 'sunny-window', 'hvac', 'fan', 'construction'] },
  E7: { name: '冬季采暖+洗衣', kinds: ['wifi-ap', 'heater', 'washing-machine', 'hvac', 'fridge', 'appliance'] },
  E8: { name: '养宠/多人聚会', kinds: ['wifi-ap', 'pet', 'curtain', 'tv', 'speaker', 'fan', 'appliance', 'bt-device', 'wireless-camera'] },
};

/** Environment overlay must-test homes (spec §4.3; 23 cases). */
export const ENVIRONMENT_MATRIX: Record<EnvironmentId, readonly string[]> = {
  E1: ['H1', 'H3'],
  E2: ['H0', 'H2', 'H3', 'H5'],
  E3: ['H1', 'H4', 'H5', 'H6'],
  E4: ['H1', 'H2', 'H4'],
  E5: ['H0', 'H3', 'H5'],
  E6: ['H4', 'H6'],
  E7: ['H2', 'H3'],
  E8: ['H4', 'H6', 'H7'],
};

/** Clone a home and install the interference set of one environment profile. */
export function applyEnvironmentProfile(scene: Scene, id: EnvironmentId): Scene {
  const out = Scene.parse(JSON.parse(JSON.stringify(scene)) as unknown);
  const [w, h] = out.size;
  out.interference = ENVIRONMENT_PROFILES[id].kinds.map((kind): Interference => {
    const src = ENVIRONMENT_SOURCES[kind];
    return {
      id: `env-${kind}`,
      kind,
      pos: [Math.round(w * src.fx * 100) / 100, Math.round(h * src.fy * 100) / 100],
      radiusM: src.radiusM,
      strength: src.strength,
    };
  });
  out.provenance['overlay.environment'] = { source: 'default', confidence: 1, note: `environment ${id}` };
  return out;
}

/** Interference kinds used across all environment profiles (must equal the 17 catalog kinds). */
export const ENVIRONMENT_COVERED_KINDS: readonly InterferenceKind[] = [...new Set(
  Object.values(ENVIRONMENT_PROFILES).flatMap((p) => p.kinds),
)];
