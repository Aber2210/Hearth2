// Fusion model (F16-06): complementarity across modalities, degradation when one modality fails, evidence chain.
import { getTech, type Modality, type TechType } from '@hearth/catalog';
import { buildContext, fuseLevels, levelMap, sensorField, type PhysicsContext, type SensorField } from '@hearth/physics';
import type { Capability, Placement, Plan, Requirement, Scene } from '@hearth/spec';
import { cellsFor, credit } from './search.ts';

export interface FusionSource {
  placementId: string;
  techId: string;
  techName: string;
  modality: Modality;
  intrinsicLevel: number;
  /** Best capability level this sensor reaches anywhere in the requirement's cells. */
  bestLevel: number;
}

export interface FusionRequirementEvidence {
  requirementId: string;
  zoneId: string;
  capability: Capability;
  minLevel: number;
  ratio: number;
  satisfaction: number;
  modalities: Modality[];
  sources: FusionSource[];
}

export interface FusionDegradation {
  removedModality: Modality;
  overallWithout: number;
  delta: number;
  requirementsDropped: string[];
  fallback: string;
}

export interface FusionReport {
  cellM: number;
  modalities: Modality[];
  overallScore: number;
  /** Share of requirement cells reached by at least two physical modalities (0–1). */
  complementarity: number;
  singleModality: boolean;
  requirements: FusionRequirementEvidence[];
  degradations: FusionDegradation[];
  note: string;
}

interface SensorEntry {
  placement: Placement;
  tech: TechType;
  field: SensorField;
}

interface Evaluated {
  req: Requirement;
  cells: Int32Array;
  ratio: number;
  satisfaction: number;
  sources: FusionSource[];
  modalities: Modality[];
  multimodalShare: number;
}

const MODALITY_CN: Record<Modality, string> = {
  rf: '射频', optical: '光学', acoustic: '声学', mechanical: '力学', electrical: '电场', structural: '结构',
};

function requireTech(placement: Placement): TechType | undefined {
  return getTech(placement.techId);
}

function evaluate(scene: Scene, ctx: PhysicsContext, entries: SensorEntry[], subset: (entry: SensorEntry) => boolean): Evaluated[] {
  const n = ctx.grid.cols * ctx.grid.rows;
  const active = entries.filter(subset);
  const out: Evaluated[] = [];
  for (const req of scene.requirements) {
    const cells = cellsFor(ctx, scene, req);
    if (cells.length === 0) continue;
    const fused = new Float32Array(n);
    const byModality = new Map<Modality, Float32Array>();
    const sources: FusionSource[] = [];
    for (const entry of active) {
      const intrinsic = entry.tech.caps[req.capability] ?? 0;
      if (intrinsic === 0) continue;
      const map = levelMap(entry.field, entry.tech, req.capability);
      let best = 0;
      for (const i of cells) best = Math.max(best, map[i] ?? 0);
      if (best > 0) {
        fuseLevels(fused, map);
        let mod = byModality.get(entry.tech.modality);
        if (!mod) {
          mod = new Float32Array(n);
          byModality.set(entry.tech.modality, mod);
        }
        fuseLevels(mod, map);
      }
      if (best >= req.minLevel * 0.5) {
        sources.push({
          placementId: entry.placement.id, techId: entry.tech.id, techName: entry.tech.name,
          modality: entry.tech.modality, intrinsicLevel: intrinsic, bestLevel: Math.round(best * 100) / 100,
        });
      }
    }
    let met = 0;
    let satisfaction = 0;
    let multimodal = 0;
    for (const i of cells) {
      const level = fused[i] ?? 0;
      if (level >= req.minLevel) met++;
      satisfaction += credit(level, req.minLevel);
      let reaching = 0;
      for (const mod of byModality.values()) if ((mod[i] ?? 0) >= req.minLevel * 0.5) reaching++;
      if (reaching >= 2) multimodal++;
    }
    sources.sort((a, b) => b.bestLevel - a.bestLevel || a.placementId.localeCompare(b.placementId));
    out.push({
      req,
      cells,
      ratio: met / cells.length,
      satisfaction: satisfaction / cells.length,
      sources,
      modalities: [...byModality.keys()],
      multimodalShare: multimodal / cells.length,
    });
  }
  return out;
}

const weighted = (list: readonly Evaluated[]): number => {
  let num = 0;
  let den = 0;
  for (const item of list) {
    num += item.req.weight * item.satisfaction;
    den += item.req.weight;
  }
  return den === 0 ? 0 : num / den;
};

/** Complementarity, single-modality degradation paths and the requirement→sensor evidence chain of a plan. */
export function fusionReport(scene: Scene, plan: Pick<Plan, 'placements'>, options: { cellM?: number } = {}): FusionReport {
  const cellM = options.cellM ?? 0.5;
  const ctx = buildContext(scene, cellM);
  const entries: SensorEntry[] = [];
  for (const placement of plan.placements) {
    const tech = requireTech(placement);
    if (tech) entries.push({ placement, tech, field: sensorField(ctx, placement, tech) });
  }
  const modalities = [...new Set(entries.map((entry) => entry.tech.modality))].sort();
  const base = evaluate(scene, ctx, entries, () => true);
  const overallScore = weighted(base);
  let weightSum = 0;
  let complementarity = 0;
  for (const item of base) {
    weightSum += item.req.weight;
    complementarity += item.req.weight * item.multimodalShare;
  }
  complementarity = weightSum === 0 ? 0 : complementarity / weightSum;

  const degradations: FusionDegradation[] = modalities.map((removed) => {
    const without = evaluate(scene, ctx, entries, (entry) => entry.tech.modality !== removed);
    const overallWithout = weighted(without);
    const byId = new Map(without.map((item) => [item.req.id, item] as const));
    const requirementsDropped = base
      .filter((item) => item.ratio >= 0.6 && (byId.get(item.req.id)?.ratio ?? 0) < 0.6)
      .map((item) => item.req.id);
    const remaining = modalities.filter((modality) => modality !== removed);
    const fallback = remaining.length === 0
      ? `移除${MODALITY_CN[removed]}模态后没有其他模态，相关需求将直接失效。`
      : `移除${MODALITY_CN[removed]}模态后，由${remaining.map((m) => MODALITY_CN[m]).join('、')}模态继续覆盖；降级后综合满足度 ${overallWithout.toFixed(3)}。`;
    return { removedModality: removed, overallWithout, delta: overallScore - overallWithout, requirementsDropped, fallback };
  });

  return {
    cellM,
    modalities,
    overallScore,
    complementarity: Math.round(complementarity * 1000) / 1000,
    singleModality: modalities.length <= 1,
    requirements: base.map((item) => ({
      requirementId: item.req.id,
      zoneId: item.req.zoneId,
      capability: item.req.capability,
      minLevel: item.req.minLevel,
      ratio: item.ratio,
      satisfaction: item.satisfaction,
      modalities: item.modalities,
      sources: item.sources,
    })),
    degradations,
    note: '融合结论基于规划模型与估算参数；证据链列出每条需求由哪些传感器与物理模态支撑，移除单一模态时给出降级路径。',
  };
}
