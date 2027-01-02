// Adaptive 3D deployment: pick sensors greedily over the 3D voxel model, respecting budget, count and privacy.
import { availableTechs, unitCostMid, type TechType } from '@hearth/catalog';
import {
  FUSION_BONUS, buildContext, buildVolumeModel, buildVolumeTargets, privacyExposure,
  targetIndicesForRequirement, volumeLevelMap, volumeLinkQualities,
  type PhysicsContext, type VolumeModel, type VolumeTarget,
} from '@hearth/physics';
import type { Capability, Placement, Point, Requirement, Scene } from '@hearth/spec';
import { generateCandidates, type Candidate } from './candidates.ts';
import { credit } from './search.ts';

export const ADAPTIVE_MIN_GAIN = 0.004;

export interface Adaptive3DOptions {
  /** Voxel and evaluation grid size in metres (default 0.25). */
  cellM?: number;
  /** Budget ceiling in CNY; defaults to scene.constraints.budgetCny. */
  budgetCny?: number;
  /** Sensor ceiling; defaults to scene.constraints.maxSensors. */
  maxSensors?: number;
  /** Stop adding sensors when the weighted objective gain falls below this (default 0.004). */
  minGain?: number;
}

export interface Adaptive3DStep {
  placementId: string;
  techId: string;
  mount: string;
  pos: Point;
  costCny: number;
  /** Weighted objective increase from adding this sensor. */
  gain: number;
  objectiveAfter: number;
  totalCostCny: number;
}

export interface Adaptive3DRequirementResult {
  requirementId: string;
  capability: Capability;
  zoneId: string;
  weight: number;
  targetCount: number;
  /** Share of targets whose fused level reaches minLevel. */
  ratio: number;
  /** Mean credit toward minLevel in [0, 1]. */
  satisfaction: number;
}

export interface Adaptive3DVolume {
  cellM: number;
  cols: number;
  rows: number;
  layers: number;
  heightM: number;
  totalVoxels: number;
  wallVoxels: number;
  furnitureVoxels: number;
  airVoxels: number;
}

export interface Adaptive3DResult {
  placements: Placement[];
  steps: Adaptive3DStep[];
  totalCostCny: number;
  /** Final weighted objective in [0, 1]. */
  objective: number;
  requirements: Adaptive3DRequirementResult[];
  targetCount: number;
  generated: number;
  /** Candidates that served at least one requirement and passed the privacy check. */
  considered: number;
  /** Candidates dropped because they could observe a privacy zone beyond its ceiling. */
  excludedExposure: number;
  warnings: string[];
  volume: Adaptive3DVolume;
  elapsedMs: number;
}

interface Work3D {
  req: Requirement;
  /** Target indices this requirement is judged on. */
  targets: number[];
  top: Float32Array;
  second: Float32Array;
}

interface AdaptiveCandidate extends Candidate {
  /** Work index → this sensor's level per target for that requirement's capability. */
  levels: Map<number, Float32Array>;
}

const fused = (a: number, b: number) => Math.min(5, a + FUSION_BONUS * b);

function workSatisfaction(w: Work3D): number {
  const need = w.req.minLevel;
  let sum = 0;
  for (const i of w.targets) sum += credit(fused(w.top[i] ?? 0, w.second[i] ?? 0), need);
  return w.targets.length === 0 ? 0 : sum / w.targets.length;
}

function objectiveOf(works: Work3D[], totalWeight: number): number {
  if (totalWeight <= 0) return 0;
  let num = 0;
  for (const w of works) num += w.req.weight * workSatisfaction(w);
  return num / totalWeight;
}

function gainOf(c: AdaptiveCandidate, works: Work3D[], totalWeight: number): number {
  if (totalWeight <= 0) return 0;
  let total = 0;
  for (const [wi, level] of c.levels) {
    const w = works[wi];
    if (!w) continue;
    const need = w.req.minLevel;
    let g = 0;
    for (const i of w.targets) {
      const l = level[i] ?? 0;
      if (l <= 0) continue;
      const a = w.top[i] ?? 0;
      const b = w.second[i] ?? 0;
      const before = credit(fused(a, b), need);
      const after = l >= a ? credit(fused(l, a), need) : credit(fused(a, Math.max(b, l)), need);
      g += after - before;
    }
    total += w.req.weight * (w.targets.length === 0 ? 0 : g / w.targets.length);
  }
  return total / totalWeight;
}

function applyLevels(c: AdaptiveCandidate, works: Work3D[]): void {
  for (const [wi, level] of c.levels) {
    const w = works[wi];
    if (!w) continue;
    for (const i of w.targets) {
      const l = level[i] ?? 0;
      const a = w.top[i] ?? 0;
      if (l >= a) {
        w.top[i] = l;
        w.second[i] = a;
      } else if (l > (w.second[i] ?? 0)) {
        w.second[i] = l;
      }
    }
  }
}

/** Two devices that read the same physical quantity at the same spot are one device, not two. */
const sameDevice = (a: Candidate, b: Candidate): boolean =>
  a.tech.wave === b.tech.wave && a.placement.mount === b.placement.mount &&
  a.placement.pos[0] === b.placement.pos[0] && a.placement.pos[1] === b.placement.pos[1];

function prepare3D(
  ctx: PhysicsContext, model: VolumeModel, candidates: Candidate[], works: Work3D[], targets: readonly VolumeTarget[],
): { prepared: AdaptiveCandidate[]; exposed: number } {
  const prepared: AdaptiveCandidate[] = [];
  let exposed = 0;
  for (const c of candidates) {
    let quality: Float32Array | undefined;
    const byCap = new Map<Capability, Float32Array>();
    const levels = new Map<number, Float32Array>();
    let useful = false;
    for (let wi = 0; wi < works.length; wi++) {
      const w = works[wi];
      if (!w || (c.tech.caps[w.req.capability] ?? 0) === 0) continue;
      let map = byCap.get(w.req.capability);
      if (!map) {
        quality ??= volumeLinkQualities(ctx, model, c.placement, c.tech, targets, c.partner);
        map = volumeLevelMap(quality, c.tech, w.req.capability, targets);
        byCap.set(w.req.capability, map);
      }
      let best = 0;
      for (const i of w.targets) best = Math.max(best, map[i] ?? 0);
      if (best >= w.req.minLevel * 0.5) {
        levels.set(wi, map);
        useful = true;
      }
    }
    if (!useful) continue;
    if (privacyExposure(ctx, c.placement, c.tech, c.partner).length > 0) {
      exposed++;
      continue;
    }
    prepared.push({ ...c, levels });
  }
  return { prepared, exposed };
}

/**
 * Build the 3D occupancy model of `scene`, score every candidate sensor against body targets in free air and
 * greedily add the sensor with the best weighted gain per unit of cost until budget, count or gain runs out.
 */
export function planAdaptive3D(scene: Scene, options: Adaptive3DOptions = {}): Adaptive3DResult {
  const started = performance.now();
  const cellM = options.cellM ?? 0.25;
  if (!Number.isFinite(cellM) || cellM <= 0) throw new Error('cellM 必须是大于 0 的有限数');
  const budget = options.budgetCny ?? scene.constraints.budgetCny;
  if (budget !== undefined && (!Number.isFinite(budget) || budget <= 0)) throw new Error('budgetCny 必须是大于 0 的有限数');
  const maxSensors = options.maxSensors ?? scene.constraints.maxSensors;
  if (!Number.isInteger(maxSensors) || maxSensors <= 0) throw new Error('maxSensors 必须是正整数');
  const minGain = options.minGain ?? ADAPTIVE_MIN_GAIN;
  if (!Number.isFinite(minGain) || minGain < 0) throw new Error('minGain 必须是非负有限数');

  const warnings: string[] = [];
  const constraints = scene.constraints;
  let techs: TechType[] = availableTechs({ includeResearch: constraints.includeResearch }).filter(
    (t) => !constraints.forbiddenTechs.includes(t.id) &&
      (constraints.allowedTechs === undefined || constraints.allowedTechs.includes(t.id)),
  );
  const needsConsent = (t: TechType) => t.privacy.intrusion >= 4;
  if (!constraints.allowCameras && techs.some(needsConsent)) {
    techs = techs.filter((t) => !needsConsent(t));
    warnings.push('已排除摄像头等高侵入技术（侵入等级 ≥ 4）；如在公共区域启用，请在约束中打开「允许摄像头」。');
  }
  techs = techs.filter((t) => budget === undefined || unitCostMid(t) + t.cost.installCny <= budget);

  const ctx = buildContext(scene, cellM);
  const model = buildVolumeModel(scene, cellM);
  const targets = buildVolumeTargets(ctx, model);
  const { candidates, warnings: generatedWarnings } = generateCandidates(scene, ctx, techs);
  warnings.push(...new Set(generatedWarnings));

  const n = targets.length;
  const works: Work3D[] = [];
  for (const req of scene.requirements) {
    const targetIdx = targetIndicesForRequirement(ctx, req, targets);
    if (targetIdx.length === 0) continue;
    works.push({ req, targets: targetIdx, top: new Float32Array(n), second: new Float32Array(n) });
  }
  if (works.length < scene.requirements.length) {
    warnings.push('部分监护需求指向的区域没有可评估的三维目标，已忽略。');
  }
  const totalWeight = works.reduce((s, w) => s + w.req.weight, 0);
  const { prepared, exposed } = prepare3D(ctx, model, candidates, works, targets);
  if (exposed > 0) {
    warnings.push(`${exposed} 个候选位能探测到隐私区内（超出该区域的侵入上限），已不参与选型；即使安装，系统也会丢弃这些区域的数据。`);
  }

  const chosen: AdaptiveCandidate[] = [];
  const steps: Adaptive3DStep[] = [];
  const taken = new Set<string>();
  let spent = 0;
  while (chosen.length < maxSensors) {
    let best: AdaptiveCandidate | undefined;
    let bestMerit = 0;
    for (const cand of prepared) {
      if (taken.has(cand.id)) continue;
      if (budget !== undefined && spent + cand.costCny > budget) continue;
      if (chosen.some((k) => sameDevice(k, cand))) continue;
      const delta = gainOf(cand, works, totalWeight);
      if (delta <= 0 || delta < minGain) continue;
      const merit = delta / Math.sqrt(Math.max(cand.costCny, 1));
      if (!best || merit > bestMerit + 1e-12) {
        best = cand;
        bestMerit = merit;
      }
    }
    if (!best) break;
    const before = objectiveOf(works, totalWeight);
    taken.add(best.id);
    chosen.push(best);
    spent += best.costCny;
    applyLevels(best, works);
    const after = objectiveOf(works, totalWeight);
    steps.push({
      placementId: best.placement.id,
      techId: best.tech.id,
      mount: best.placement.mount,
      pos: [best.placement.pos[0], best.placement.pos[1]],
      costCny: best.costCny,
      gain: after - before,
      objectiveAfter: after,
      totalCostCny: spent,
    });
  }
  if (chosen.length === 0) {
    warnings.push('在当前预算、隐私与约束下，没有任何传感器组合能改善三维监护需求。可提高预算、放宽隐私上限或减少禁用的技术。');
  }

  const requirements: Adaptive3DRequirementResult[] = works.map((w) => {
    const need = w.req.minLevel;
    let met = 0;
    let sum = 0;
    for (const i of w.targets) {
      const l = fused(w.top[i] ?? 0, w.second[i] ?? 0);
      if (l >= need) met++;
      sum += credit(l, need);
    }
    const count = w.targets.length;
    return {
      requirementId: w.req.id,
      capability: w.req.capability,
      zoneId: w.req.zoneId,
      weight: w.req.weight,
      targetCount: count,
      ratio: count === 0 ? 0 : met / count,
      satisfaction: count === 0 ? 0 : sum / count,
    };
  });
  const volume: Adaptive3DVolume = {
    cellM: model.cellM,
    cols: model.cols,
    rows: model.rows,
    layers: model.layers,
    heightM: model.heightM,
    totalVoxels: model.totalVoxels,
    wallVoxels: model.wallVoxels,
    furnitureVoxels: model.furnitureVoxels,
    airVoxels: model.airVoxels,
  };
  return {
    placements: chosen.map((x) => x.placement),
    steps,
    totalCostCny: spent,
    objective: objectiveOf(works, totalWeight),
    requirements,
    targetCount: targets.length,
    generated: candidates.length,
    considered: prepared.length,
    excludedExposure: exposed,
    warnings,
    volume,
    elapsedMs: Math.round(performance.now() - started),
  };
}
