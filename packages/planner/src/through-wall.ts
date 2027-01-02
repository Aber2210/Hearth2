// Through-wall semantic reconstruction model (F16-06): attenuation by band and wall material, plus the
// semantic reconstruction granularity. Through-wall radar never promises imaging or photo-level reconstruction.
import { getTech, MATERIALS, RF_BANDS, wallAttenuationDb, type TechType } from '@hearth/catalog';
import { WALL_MATERIALS, type Plan, type Scene, type WallMaterial } from '@hearth/spec';
import { isThroughWallTech } from './taxonomy.ts';

export type ReconstructionGranularity =
  | 'none' | 'presence-only' | 'presence-and-motion' | 'regional-tracking' | 'vitals-trend';

export type ThroughWallVerdict = 'good' | 'marginal' | 'weak';

export interface AttenuationCell {
  material: WallMaterial;
  materialName: string;
  bandGHz: number;
  /** Decibels lost through one wall at the catalog's nominal thickness (planning estimate). */
  dbPerNominalWall: number;
  /** Whether the scene actually contains this wall material. */
  presentInScene: boolean;
}

export interface ThroughWallDevice {
  placementId: string;
  techId: string;
  techName: string;
  freqGHz: number;
  granularity: ReconstructionGranularity;
  /** True: output is semantic only, never an image. */
  semanticOnly: true;
  verdicts: Array<{ material: WallMaterial; materialName: string; thicknessM: number; db: number; verdict: ThroughWallVerdict }>;
  note: string;
}

export interface ThroughWallReport {
  wallsInScene: number;
  materialsPresent: WallMaterial[];
  matrix: AttenuationCell[];
  devices: ThroughWallDevice[];
  /** Always false: no imaging output is produced. */
  imaging: false;
  note: string;
}

const GRANULARITY_ORDER: ReconstructionGranularity[] = [
  'none', 'presence-only', 'presence-and-motion', 'regional-tracking', 'vitals-trend',
];

const round = (v: number): number => Math.round(v * 100) / 100;

function baseGranularity(tech: TechType): ReconstructionGranularity {
  if ((tech.caps.heartRate ?? 0) > 0 || (tech.caps.breathing ?? 0) > 0) return 'vitals-trend';
  if ((tech.caps.tracking ?? 0) > 0 && (tech.caps.localization ?? 0) > 0) return 'regional-tracking';
  if ((tech.caps.tracking ?? 0) > 0) return 'presence-and-motion';
  if ((tech.caps.presence ?? 0) > 0) return 'presence-only';
  return 'none';
}

function degrade(granularity: ReconstructionGranularity, steps: number): ReconstructionGranularity {
  const index = GRANULARITY_ORDER.indexOf(granularity);
  return GRANULARITY_ORDER[Math.max(0, index - steps)] ?? 'none';
}

function lossBudget(tech: TechType): number {
  const coverage = tech.coverage;
  return 'lossBudgetDb' in coverage ? coverage.lossBudgetDb : 25;
}

function verdictOf(db: number, budget: number): ThroughWallVerdict {
  if (db <= budget * 0.4) return 'good';
  if (db <= budget) return 'marginal';
  return 'weak';
}

/** Attenuation matrix by RF band × wall material and semantic granularity for each through-wall device in a plan. */
export function throughWallReport(scene: Scene, plan: Pick<Plan, 'placements'>): ThroughWallReport {
  const present = new Set<WallMaterial>(scene.walls.map((wall) => wall.material));
  const materialsPresent = WALL_MATERIALS.filter((material) => present.has(material));
  const matrix: AttenuationCell[] = [];
  for (const material of WALL_MATERIALS) {
    for (const band of RF_BANDS) {
      matrix.push({
        material,
        materialName: MATERIALS[material].name,
        bandGHz: band,
        dbPerNominalWall: round(wallAttenuationDb(material, band)),
        presentInScene: present.has(material),
      });
    }
  }

  const devices: ThroughWallDevice[] = [];
  for (const placement of plan.placements) {
    const tech = getTech(placement.techId);
    if (!tech || !isThroughWallTech(tech)) continue;
    const freqGHz = tech.freqGHz ?? 2.4;
    const budget = lossBudget(tech);
    const verdicts = scene.walls
      .filter((wall) => present.has(wall.material))
      .map((wall) => {
        const db = round(wallAttenuationDb(wall.material, freqGHz, wall.thicknessM));
        return { material: wall.material, materialName: MATERIALS[wall.material].name, thicknessM: wall.thicknessM, db, verdict: verdictOf(db, budget) };
      });
    const worst = verdicts.some((v) => v.verdict === 'weak')
      ? 'weak'
      : verdicts.some((v) => v.verdict === 'marginal') ? 'marginal' : 'good';
    const granularity = degrade(baseGranularity(tech), worst === 'weak' ? 1 : 0);
    devices.push({
      placementId: placement.id,
      techId: tech.id,
      techName: tech.name,
      freqGHz,
      granularity,
      semanticOnly: true,
      verdicts,
      note: `语义重建粒度：${granularity}；不输出图像或照片级重建（${tech.name} @ ${freqGHz} GHz）`,
    });
  }

  return {
    wallsInScene: scene.walls.length,
    materialsPresent,
    matrix,
    devices,
    imaging: false,
    note: '穿墙只给出存在/运动/区域轨迹/生命体征趋势等语义粒度，不承诺成像；衰减值来自技术库规划估算，未经实测标定（F2-07）。',
  };
}
