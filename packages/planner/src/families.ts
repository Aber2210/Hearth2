// Solution families (F16-05): camera (only with consent), through-wall, fusion and no-imaging baseline.
// Each family yields deterministic Top-N plans that all satisfy the original hard constraints and privacy rules.
import { availableTechs, getTech, type TechType } from '@hearth/catalog';
import { buildContext } from '@hearth/physics';
import { Plan, type BomLine, type Placement, type Scene } from '@hearth/spec';
import { plan, settle, type PlanOptions } from './index.ts';
import type { Prepared } from './search.ts';
import { isCameraTech, isImagingTech, isThroughWallTech } from './taxonomy.ts';

export type FamilyId = 'camera' | 'through-wall' | 'fusion' | 'no-imaging';

export interface FamilySpec {
  id: FamilyId;
  label: string;
  description: string;
}

export const FAMILIES: readonly FamilySpec[] = [
  { id: 'camera', label: '摄像头（经同意）', description: '仅使用成像摄像头；须获得住户同意，未同意时不生成候选。' },
  { id: 'through-wall', label: '穿墙', description: '仅使用穿墙评分 ≥ 4 的射频技术，输出语义重建粒度而非图像。' },
  { id: 'fusion', label: '融合', description: '在允许的约束内组合多模态技术（摄像头仅在同意后参与）。' },
  { id: 'no-imaging', label: '无影像基础', description: '不使用任何影像类技术（摄像头、热红外、LiDAR）的基线方案。' },
];

const specOf = (family: FamilyId): FamilySpec => FAMILIES.find((item) => item.id === family) ?? FAMILIES[0]!;

export interface FamilyEligibility {
  eligible: boolean;
  reason?: string;
  /** Catalog technologies this family may draw on, after the scene's own constraints. */
  techs: TechType[];
}

/** Which technologies a family may use in this home; cameras stay unavailable without explicit consent. */
export function familyEligibility(scene: Scene, family: FamilyId): FamilyEligibility {
  if (specOf(family).id !== family) return { eligible: false, reason: `未知方案族：${String(family)}`, techs: [] };
  const c = scene.constraints;
  const allowed = availableTechs({ includeResearch: c.includeResearch }).filter(
    (t) => !c.forbiddenTechs.includes(t.id) && (c.allowedTechs === undefined || c.allowedTechs.includes(t.id)),
  );
  if (family === 'camera') {
    if (!c.allowCameras) return { eligible: false, reason: '未同意启用摄像头（F16-09），摄像头族不生成候选', techs: [] };
    const techs = allowed.filter(isCameraTech);
    return techs.length === 0
      ? { eligible: false, reason: '当前约束或技术库中没有可用摄像头', techs: [] }
      : { eligible: true, techs };
  }
  let techs: TechType[];
  if (family === 'through-wall') techs = allowed.filter(isThroughWallTech);
  else if (family === 'no-imaging') techs = allowed.filter((t) => !isImagingTech(t));
  else {
    techs = allowed.filter((t) => c.allowCameras || (!isCameraTech(t) && t.privacy.intrusion < 4));
  }
  return techs.length === 0
    ? { eligible: false, reason: '当前约束下该方案族没有可用技术', techs: [] }
    : { eligible: true, techs };
}

/** Narrow a scene's allowedTechs to a subset while preserving every other constraint. */
export function restrictSceneToTechs(scene: Scene, techIds: readonly string[]): Scene {
  const allowed = new Set(techIds);
  const original = scene.constraints.allowedTechs;
  const narrowed = original === undefined ? [...techIds] : original.filter((id) => allowed.has(id));
  return { ...scene, constraints: { ...scene.constraints, allowedTechs: narrowed } };
}

export interface FamilyTopOptions {
  topN?: number;
  planOptions?: PlanOptions;
}

export interface FamilyPlanEntry {
  id: string;
  family: FamilyId;
  rank: number;
  variant: string;
  plan: Plan;
  signature: string;
}

export interface FamilyResult {
  family: FamilyId;
  label: string;
  status: 'ok' | 'skipped' | 'empty';
  reason?: string;
  techIds: string[];
  plans: FamilyPlanEntry[];
}

export interface TopPlansResult {
  result: FamilyResult;
  /** Plans rejected for violating hard constraints (privacy leak, budget or device family escape). */
  rejected: number;
}

export function planSignature(planResult: Pick<Plan, 'placements'>): string {
  const parts = planResult.placements
    .map((p) => `${p.techId}@${p.pos[0].toFixed(2)},${p.pos[1].toFixed(2)},${p.heightM.toFixed(2)},${p.mount},${Math.round(p.yawDeg)},${Math.round(p.tiltDeg)},${p.region ? p.region.map((v) => v.toFixed(2)).join('/') : ''}`)
    .sort();
  return `${parts.join('|')}#${planResult.placements.length}`;
}

/** Hard-constraint check against the original scene, independent of the planner's own warnings. */
function satisfiesHardConstraints(original: Scene, planResult: Plan, techIds: readonly string[]): boolean {
  const allowed = new Set(techIds);
  if (planResult.placements.length === 0) return false;
  if (planResult.privacy.violations.length > 0) return false;
  const budget = original.constraints.budgetCny;
  if (budget !== undefined && planResult.totalCostCny > budget + 1e-6) return false;
  if (planResult.placements.length > original.constraints.maxSensors) return false;
  for (const placement of planResult.placements) {
    if (!allowed.has(placement.techId)) return false;
    if (!original.constraints.allowCameras) {
      const tech = availableTechs({ includeResearch: true }).find((t) => t.id === placement.techId);
      if (!tech) return false;
      if (isCameraTech(tech) || tech.privacy.intrusion >= 4) return false;
    }
  }
  return true;
}

interface Attempt {
  label: string;
  prepare: (scene: Scene, baseIds: string[], anchor: Plan | null) => { scene: Scene; planOptions?: PlanOptions } | null;
}

function attemptsFor(scene: Scene): Attempt[] {
  const budget = scene.constraints.budgetCny;
  const maxSensors = scene.constraints.maxSensors;
  const basedOnBudget = (factor: number): Attempt => ({
    label: `budget-${Math.round(factor * 100)}%`,
    prepare: (current, ids, anchor) => {
      const baseAmount = current.constraints.budgetCny ?? (anchor ? anchor.totalCostCny : undefined);
      if (baseAmount === undefined) return null;
      const next = Math.max(1, Math.round(baseAmount * factor));
      if (budget !== undefined && next === budget) return null;
      return { scene: { ...restrictSceneToTechs(current, ids), constraints: { ...current.constraints, budgetCny: next } } };
    },
  });
  const cappedSensors = (capOf: (anchor: Plan | null) => number, label: string): Attempt => ({
    label,
    prepare: (current, ids, anchor) => {
      const cap = Math.min(maxSensors, Math.max(1, capOf(anchor)));
      if (cap >= current.constraints.maxSensors) return null;
      return { scene: { ...restrictSceneToTechs(current, ids), constraints: { ...current.constraints, maxSensors: cap } } };
    },
  });
  const forbidBusiest = (which: 'first' | 'second'): Attempt => ({
    label: `forbid-${which}`,
    prepare: (current, ids, anchor) => {
      if (!anchor) return null;
      const counts = new Map<string, number>();
      for (const p of anchor.placements) counts.set(p.techId, (counts.get(p.techId) ?? 0) + 1);
      const ranked = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
      const pick = which === 'first' ? ranked[0] : ranked[1];
      if (!pick) return null;
      const nextIds = ids.filter((id) => id !== pick[0]);
      if (nextIds.length === 0 || nextIds.length === ids.length) return null;
      return { scene: restrictSceneToTechs(current, nextIds) };
    },
  });
  return [
    basedOnBudget(0.75),
    cappedSensors((anchor) => (anchor ? anchor.placements.length - 1 : maxSensors - 1), 'sensors-minus-one'),
    basedOnBudget(0.5),
    forbidBusiest('first'),
    { label: 'sensors-one', prepare: (current, ids) => (maxSensors > 1 ? { scene: { ...restrictSceneToTechs(current, ids), constraints: { ...current.constraints, maxSensors: 1 } } } : null) },
    basedOnBudget(0.35),
    forbidBusiest('second'),
    basedOnBudget(0.25),
  ];
}

/** Re-evaluate a placement subset of an already valid plan (used to derive pruned alternative plans). */
function evaluateSubset(scene: Scene, base: Plan, placements: readonly Placement[], fineCellM: number): Plan | null {
  if (placements.length === 0) return null;
  const prepared: Prepared[] = [];
  for (const placement of placements) {
    const tech = getTech(placement.techId);
    if (!tech) return null;
    prepared.push({ id: placement.id, tech, placement, costCny: placement.costCny, levels: new Map() });
  }
  const fine = buildContext(scene, fineCellM);
  const settled = settle(fine, scene, prepared);
  if (settled.exposure.length > 0) return null;

  const bom = new Map<string, BomLine>();
  const hardware = new Map<string, number>();
  for (const entry of prepared) {
    const line = bom.get(entry.tech.id) ?? { techId: entry.tech.id, qty: 0, unitCostCny: 0, installCny: 0 };
    const region = entry.placement.region;
    line.qty += 1;
    line.installCny += entry.tech.cost.installCny;
    hardware.set(entry.tech.id, (hardware.get(entry.tech.id) ?? 0) + entry.costCny - entry.tech.cost.installCny);
    if (entry.tech.cost.perM2 && region) line.areaM2 = (line.areaM2 ?? 0) + region[2] * region[3];
    bom.set(entry.tech.id, line);
  }
  for (const [id, line] of bom) line.unitCostCny = (hardware.get(id) ?? 0) / (line.areaM2 ?? line.qty);
  const totalCostCny = prepared.reduce((sum, entry) => sum + entry.costCny, 0);
  const totalWeight = scene.requirements.reduce((sum, req) => sum + req.weight, 0);
  const overallScore = totalWeight === 0
    ? 0
    : settled.scores.reduce((sum, item, index) => sum + (scene.requirements[index]?.weight ?? 0) * item.satisfaction, 0) / totalWeight;

  return Plan.parse({
    schemaVersion: 1,
    sceneId: scene.id,
    seed: base.seed,
    placements: placements.map((placement) => ({ ...placement })),
    bom: [...bom.values()],
    totalCostCny,
    requirements: settled.scores.map((item) => item.score),
    overallScore,
    privacy: {
      meanIntrusion: prepared.reduce((sum, entry) => sum + entry.tech.privacy.intrusion, 0) / prepared.length,
      violations: [],
    },
    modalityDiversity: new Set(prepared.map((entry) => entry.tech.modality)).size,
    warnings: [],
    coverage: [...settled.coverage].map(([capability, values]) => ({
      capability, cellM: fine.grid.cellM, cols: fine.grid.cols, rows: fine.grid.rows, values: Array.from(values),
    })),
    elapsedMs: 0,
  });
}

/** Top-N plans of one family, sorted by satisfaction then cost; all satisfy the original hard constraints. */
export function topPlansForFamily(scene: Scene, family: FamilyId, options: FamilyTopOptions = {}): TopPlansResult {
  const topN = Math.max(1, Math.floor(options.topN ?? 3));
  const planOptions = options.planOptions ?? {};
  const spec = specOf(family);
  const eligibility = familyEligibility(scene, family);
  if (!eligibility.eligible) {
    return {
      rejected: 0,
      result: { family, label: spec.label, status: 'skipped', reason: eligibility.reason, techIds: [], plans: [] },
    };
  }
  const baseIds = eligibility.techs.map((t) => t.id);
  const collected: Array<{ variant: string; plan: Plan; signature: string }> = [];
  const seen = new Set<string>();
  let rejected = 0;
  let anchor: Plan | null = null;

  const run = (label: string, candidateScene: Scene): void => {
    const output = plan(candidateScene, planOptions);
    if (!satisfiesHardConstraints(scene, output.plan, baseIds)) {
      rejected++;
      return;
    }
    if (!anchor) anchor = output.plan;
    const signature = planSignature(output.plan);
    if (seen.has(signature)) return;
    seen.add(signature);
    collected.push({ variant: label, plan: output.plan, signature });
  };

  const baseScene = restrictSceneToTechs(scene, baseIds);
  run('base', baseScene);
  if (collected.length > 0 && collected.length < topN) {
    for (const attempt of attemptsFor(scene)) {
      if (collected.length >= topN) break;
      const prepared = attempt.prepare(baseScene, baseIds, anchor);
      if (!prepared) continue;
      run(attempt.label, prepared.scene);
    }
  }
  // Last resort for small homes: derive alternative plans by pruning one sensor from the best valid plan.
  if (collected.length > 0 && collected.length < topN) {
    const seedPlan = collected[0]?.plan;
    if (seedPlan) {
      for (let index = 0; index < seedPlan.placements.length && collected.length < topN; index++) {
        const subset = seedPlan.placements.filter((_, i) => i !== index);
        const derived = evaluateSubset(scene, seedPlan, subset, planOptions.fineCellM ?? 0.25);
        if (!derived || !satisfiesHardConstraints(scene, derived, baseIds)) continue;
        const signature = planSignature(derived);
        if (seen.has(signature)) continue;
        seen.add(signature);
        collected.push({ variant: `prune-${index + 1}`, plan: derived, signature });
      }
    }
  }

  if (collected.length === 0) {
    return {
      rejected,
      result: {
        family, label: spec.label, status: 'empty',
        reason: '当前约束、预算与隐私规则下，该方案族没有满足硬约束的可部署方案', techIds: baseIds, plans: [],
      },
    };
  }

  collected.sort((a, b) => b.plan.overallScore - a.plan.overallScore || a.plan.totalCostCny - b.plan.totalCostCny || a.signature.localeCompare(b.signature));
  const plans: FamilyPlanEntry[] = collected.slice(0, topN).map((entry, index) => ({
    id: `${family}-top${index + 1}`,
    family,
    rank: index + 1,
    variant: entry.variant,
    plan: entry.plan,
    signature: entry.signature,
  }));
  return {
    rejected,
    result: { family, label: spec.label, status: 'ok', techIds: baseIds, plans },
  };
}
