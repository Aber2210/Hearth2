// Six-dimension comparison, Pareto frontier, recommendation/veto argument and ±20% sensitivity (F16-05).
import { getTech, type Modality } from '@hearth/catalog';
import type { Mount, Plan, Scene } from '@hearth/spec';
import {
  FAMILIES, planSignature, topPlansForFamily,
  type FamilyId, type FamilyPlanEntry,
} from './families.ts';
import { cameraCoverageReport, type CameraCoverageReport } from './camera-model.ts';
import { throughWallReport, type ThroughWallReport } from './through-wall.ts';
import { fusionReport, type FusionReport } from './fusion-model.ts';
import type { PlanOptions } from './index.ts';
import { adversaryReport, type AdversaryReport } from './adversary.ts';
import {
  adversaryFamilyReasoning, adversaryFamilySummaries, adversaryFamilyTopPlans, adversaryTopPlansReasoning,
  type AdversaryFamilySummary, type AdversaryFamilyTopN,
} from './adversaryFamilies.ts';
export type { AdversaryFamilySummary, AdversaryFamilyTopN, AdversaryTopPlan } from './adversaryFamilies.ts';

export type PlanSummary = Omit<Plan, 'coverage' | 'elapsedMs'>;

export interface SixDimScores {
  /** Weighted requirement satisfaction, 0–1, higher is better. */
  satisfaction: number;
  /** Weighted requirement coverage ratio, 0–1, higher is better (blind-spot share = 1 − coverage). */
  coverage: number;
  /** Total cost in CNY, lower is better. */
  costCny: number;
  /** 1 − mean intrusion/5, 0–1, higher is better. */
  privacy: number;
  /** Weighted mounting effort, lower is better. */
  installComplexity: number;
  /** Mean catalog self-rated technology confidence, 0–1, higher is better. */
  confidence: number;
}

export const SIX_DIM_DIRECTION: Record<keyof SixDimScores, 'higher-better' | 'lower-better'> = {
  satisfaction: 'higher-better', coverage: 'higher-better', costCny: 'lower-better',
  privacy: 'higher-better', installComplexity: 'lower-better', confidence: 'higher-better',
};

export type ModalReport = CameraCoverageReport | ThroughWallReport | FusionReport;

export interface PlanArgument {
  id: string;
  family: FamilyId;
  rank: number;
  variant: string;
  signature: string;
  plan: PlanSummary;
  sixDim: SixDimScores;
  recommendationScore: number;
  pareto: boolean;
  recommended: boolean;
  reasons: string[];
  vetoes: string[];
  concerns: string[];
}

export interface FamilyComparison {
  family: FamilyId;
  label: string;
  status: 'ok' | 'skipped' | 'empty';
  reason?: string;
  techIds: string[];
  plans: PlanArgument[];
  paretoIds: string[];
  recommendedPlanId?: string;
  modal?: ModalReport;
  /** Hard-constraint rejections while generating Top-N. */
  rejected: number;
}

export interface SensitivityCase {
  parameter: 'budget' | 'range';
  deltaPct: -20 | 20;
  label: string;
  feasible: boolean;
  score: number;
  costCny: number;
  placements: number;
  changed: boolean;
  note: string;
}

export interface SensitivityReport {
  family: FamilyId;
  basePlanId: string;
  baseScore: number;
  baseCostCny: number;
  cases: SensitivityCase[];
  stable: boolean;
  conclusion: string;
}

export interface ArgumentReport {
  sceneId: string;
  families: FamilyComparison[];
  recommendedFamily?: FamilyId;
  recommendedPlanId?: string;
  reasoning: string[];
  sensitivity?: SensitivityReport;
  adversary?: AdversaryReport;
  /** Per-family recommended-plan adversary comparison (WU-120); absent when disabled or no family has a recommended plan. */
  adversaryFamilies?: AdversaryFamilySummary[];
  /** Per-family same-family top-N candidate adversary comparison (WU-128); absent when disabled. */
  adversaryTopPlans?: AdversaryFamilyTopN[];
}

export interface CompareOptions {
  topN?: number;
  planOptions?: PlanOptions;
  /** Grid for modal-specific coverage models (metres). */
  modalCellM?: number;
  includeModal?: boolean;
  includeSensitivity?: boolean;
  /** Attach the recommended plan's adversary exposure report (F3-08 / F14-03); default true. */
  includeAdversary?: boolean;
  /** Also compare every family's recommended plan by adversary exposure (WU-120); default true when includeAdversary. */
  includeAdversaryFamilies?: boolean;
  /** Also compare up to this many same-family candidates (always including the recommended plan) by adversary exposure (WU-128); default 2, 0 disables, clamped to 5. */
  adversaryTopN?: number;
  /** Include the same-family top-N adversary comparison (WU-128); default true when includeAdversary and includeAdversaryFamilies are enabled. */
  includeAdversaryTopPlans?: boolean;
  /** Grid for the adversary path evaluation (metres); defaults to `modalCellM`. */
  adversaryCellM?: number;
}

const MOUNT_EFFORT: Record<Mount, number> = {
  wall: 2, ceiling: 3, floor: 1, table: 0.5, furniture: 0, 'link-tx': 0, 'link-rx': 0.5,
  anchor: 2, wearable: 0, 'whole-house': 0.5, portal: 0.5,
};

const CONFIDENCE_SCORE: Record<string, number> = { high: 0.9, medium: 0.7, low: 0.5 };

const MODALITY_CN: Record<Modality, string> = {
  rf: '射频', optical: '光学', acoustic: '声学', mechanical: '力学', electrical: '电场', structural: '结构',
};

const clamp01 = (v: number): number => Math.min(1, Math.max(0, v));
const round = (v: number, digits = 3): number => Math.round(v * 10 ** digits) / 10 ** digits;

function summarize(plan: Plan): PlanSummary {
  return {
    schemaVersion: plan.schemaVersion,
    sceneId: plan.sceneId,
    seed: plan.seed,
    placements: plan.placements,
    bom: plan.bom,
    totalCostCny: plan.totalCostCny,
    requirements: plan.requirements,
    overallScore: plan.overallScore,
    privacy: plan.privacy,
    modalityDiversity: plan.modalityDiversity,
    warnings: plan.warnings,
  };
}

function coverageRatio(scene: Scene, plan: Pick<Plan, 'requirements'>): number {
  const weights = new Map(scene.requirements.map((req) => [req.id, req.weight] as const));
  let num = 0;
  let den = 0;
  for (const score of plan.requirements) {
    const weight = weights.get(score.requirementId) ?? 1;
    num += weight * score.ratio;
    den += weight;
  }
  return den === 0 ? 0 : num / den;
}

/** Six comparison dimensions of a plan against the home's requirements and constraints. */
export function sixDimOf(scene: Scene, plan: Pick<Plan, 'placements' | 'requirements' | 'overallScore' | 'totalCostCny' | 'privacy'>): SixDimScores {
  let effort = 0;
  let confidenceSum = 0;
  for (const placement of plan.placements) {
    effort += MOUNT_EFFORT[placement.mount];
    const tech = getTech(placement.techId);
    confidenceSum += CONFIDENCE_SCORE[tech?.confidence ?? 'low'] ?? 0.5;
  }
  return {
    satisfaction: round(plan.overallScore),
    coverage: round(coverageRatio(scene, plan)),
    costCny: plan.totalCostCny,
    privacy: round(Math.max(0, 1 - plan.privacy.meanIntrusion / 5)),
    installComplexity: round(effort, 2),
    confidence: plan.placements.length === 0 ? 0 : round(confidenceSum / plan.placements.length),
  };
}

function recommendationScore(scene: Scene, dims: SixDimScores): number {
  const budget = scene.constraints.budgetCny;
  const costScore = budget !== undefined && budget > 0
    ? clamp01(1 - dims.costCny / budget)
    : 1 / (1 + dims.costCny / 5000);
  const simple = 1 / (1 + dims.installComplexity / 5);
  return round(
    0.35 * dims.satisfaction + 0.15 * dims.coverage + 0.15 * dims.privacy + 0.10 * dims.confidence
    + 0.15 * costScore + 0.10 * simple,
  );
}

/** True when `a` is no worse than `b` on every dimension and strictly better on at least one. */
export function dominates(a: SixDimScores, b: SixDimScores): boolean {
  const eps = 1e-9;
  const noWorse = a.satisfaction >= b.satisfaction - eps && a.coverage >= b.coverage - eps
    && a.privacy >= b.privacy - eps && a.confidence >= b.confidence - eps
    && a.costCny <= b.costCny + eps && a.installComplexity <= b.installComplexity + eps;
  const strictly = a.satisfaction > b.satisfaction + eps || a.coverage > b.coverage + eps
    || a.privacy > b.privacy + eps || a.confidence > b.confidence + eps
    || a.costCny < b.costCny - eps || a.installComplexity < b.installComplexity - eps;
  return noWorse && strictly;
}

function coupleVetoes(scene: Scene, plan: PlanSummary): string[] {
  const vetoes: string[] = [];
  if (plan.placements.length === 0) vetoes.push('没有可部署设备');
  if (plan.privacy.violations.length > 0) vetoes.push(`仍有 ${plan.privacy.violations.length} 处隐私区越界`);
  const budget = scene.constraints.budgetCny;
  if (budget !== undefined && plan.totalCostCny > budget + 1e-6) vetoes.push(`总价 ¥${plan.totalCostCny} 超出预算 ¥${budget}`);
  return vetoes;
}

function concernsAndReasons(scene: Scene, family: FamilyId, plan: PlanSummary, dims: SixDimScores): { reasons: string[]; concerns: string[] } {
  const reasons: string[] = [];
  const concerns: string[] = [];
  const budget = scene.constraints.budgetCny;
  reasons.push(`需求满足度 ${dims.satisfaction.toFixed(2)}，覆盖 ${(dims.coverage * 100).toFixed(0)}%`);
  reasons.push(budget === undefined
    ? `总价 ¥${dims.costCny}（未设预算上限）`
    : `总价 ¥${dims.costCny}（预算 ¥${budget} 内）`);
  reasons.push(`平均侵入 ${plan.privacy.meanIntrusion.toFixed(1)}/5，隐私区越界 ${plan.privacy.violations.length} 处`);
  reasons.push(`${plan.modalityDiversity} 种物理模态，安装复杂度 ${dims.installComplexity}，技术置信度估算 ${dims.confidence.toFixed(2)}`);
  if (dims.coverage < 0.6) concerns.push(`覆盖不足：仅 ${(dims.coverage * 100).toFixed(0)}% 的需求达标`);
  if (plan.modalityDiversity <= 1) {
    const risky = scene.requirements.some((req) => req.capability === 'fall' || req.capability === 'intrusion');
    if (risky) concerns.push('单一物理模态覆盖跌倒/入侵需求，存在波束盲区风险');
  }
  if (dims.confidence < 0.7) concerns.push('技术置信度偏低；参数为规划估算，需现场标定');
  if (family === 'through-wall') concerns.push('穿墙方案仅提供语义粒度（存在/运动/区域轨迹/生命体征趋势），不承诺成像');
  if (family === 'camera') concerns.push('摄像头方案依赖住户同意与隐私区零覆盖；原始影像默认不出户');
  return { reasons, concerns };
}

/** Compare all solution families, attach modal-specific reports, Pareto frontiers and a justified recommendation. */
export function compareFamilies(scene: Scene, options: CompareOptions = {}): ArgumentReport {
  const topN = options.topN ?? 3;
  const planOptions = options.planOptions ?? {};
  const modalCellM = options.modalCellM ?? 0.5;
  const includeModal = options.includeModal ?? true;
  const includeAdversary = options.includeAdversary ?? true;

  const families: FamilyComparison[] = [];
  for (const spec of FAMILIES) {
    const top = topPlansForFamily(scene, spec.id, { topN, planOptions });
    const result = top.result;
    const plans: PlanArgument[] = result.plans.map((entry: FamilyPlanEntry) => {
      const summary = summarize(entry.plan);
      const dims = sixDimOf(scene, summary);
      const { reasons, concerns } = concernsAndReasons(scene, spec.id, summary, dims);
      return {
        id: entry.id, family: entry.family, rank: entry.rank, variant: entry.variant, signature: entry.signature,
        plan: summary, sixDim: dims, recommendationScore: recommendationScore(scene, dims),
        pareto: false, recommended: false, reasons, vetoes: coupleVetoes(scene, summary), concerns,
      };
    });
    for (const plan of plans) {
      plan.pareto = !plans.some((other) => other.id !== plan.id && dominates(other.sixDim, plan.sixDim));
    }
    const paretoIds = plans.filter((plan) => plan.pareto).map((plan) => plan.id);
    const recommended = plans.find((plan) => plan.vetoes.length === 0);
    if (recommended) recommended.recommended = true;

    let modal: ModalReport | undefined;
    const topPlan = plans[0];
    if (includeModal && topPlan) {
      if (spec.id === 'camera') modal = cameraCoverageReport(scene, { placements: topPlan.plan.placements }, { cellM: modalCellM });
      else if (spec.id === 'through-wall') modal = throughWallReport(scene, { placements: topPlan.plan.placements });
      else if (spec.id === 'fusion') modal = fusionReport(scene, { placements: topPlan.plan.placements }, { cellM: modalCellM });
    }
    families.push({
      family: spec.id, label: result.label, status: result.status,
      ...(result.reason === undefined ? {} : { reason: result.reason }),
      techIds: result.techIds, plans, paretoIds,
      ...(recommended ? { recommendedPlanId: recommended.id } : {}),
      ...(modal === undefined ? {} : { modal }),
      rejected: top.rejected,
    });
  }

  const candidates: Array<{ comparison: FamilyComparison; plan: PlanArgument }> = [];
  for (const comparison of families) {
    const plan = comparison.plans.find((item) => item.id === comparison.recommendedPlanId);
    if (plan) candidates.push({ comparison, plan });
  }
  candidates.sort((a, b) => b.plan.recommendationScore - a.plan.recommendationScore
    || a.plan.sixDim.costCny - b.plan.sixDim.costCny || a.plan.id.localeCompare(b.plan.id));
  const winner = candidates[0];

  const reasoning: string[] = [];
  for (const comparison of families) {
    if (comparison.status === 'skipped') {
      reasoning.push(`「${comparison.label}」跳过：${comparison.reason ?? '不可用'}`);
    } else if (comparison.status === 'empty') {
      reasoning.push(`「${comparison.label}」无可行方案：${comparison.reason ?? '无满足硬约束的方案'}`);
    } else {
      const best = comparison.plans.find((plan) => plan.id === comparison.recommendedPlanId);
      if (best) {
        reasoning.push(`「${comparison.label}」首选 ${best.id}（${best.variant}）：满足度 ${best.sixDim.satisfaction.toFixed(2)}，覆盖 ${(best.sixDim.coverage * 100).toFixed(0)}%，成本 ¥${best.sixDim.costCny}，综合 ${best.recommendationScore.toFixed(2)}。`);
      } else {
        const vetoed = comparison.plans.map((plan) => `${plan.id}（${plan.vetoes.join('；')}）`).join('、');
        reasoning.push(`「${comparison.label}」${comparison.plans.length} 个候选均含否决项：${vetoed}。`);
      }
    }
  }
  if (winner) {
    reasoning.push(`综合推荐「${winner.comparison.label}」的 ${winner.plan.id}：六维加权综合分 ${winner.plan.recommendationScore.toFixed(2)}（权重：满足度 0.35、覆盖 0.15、隐私 0.15、成本 0.15、置信度 0.10、安装 0.10）。`);
    if (candidates[1]) {
      const diff = winner.plan.recommendationScore - candidates[1].plan.recommendationScore;
      reasoning.push(`次选为「${candidates[1].comparison.label}」的 ${candidates[1].plan.id}，综合分差 ${diff.toFixed(3)}；成本差 ¥${winner.plan.sixDim.costCny - candidates[1].plan.sixDim.costCny}。`);
    }
  } else {
    reasoning.push('当前约束下所有方案族均无候选方案；可提高预算、放宽隐私上限或减少禁用技术后重试。');
  }

  const report: ArgumentReport = {
    sceneId: scene.id,
    families,
    ...(winner ? { recommendedFamily: winner.comparison.family, recommendedPlanId: winner.plan.id } : {}),
    reasoning,
  };
  if (includeAdversary && winner) {
    const cellM = options.adversaryCellM ?? modalCellM;
    const winnerAdversary = adversaryReport(scene, { placements: winner.plan.plan.placements }, { cellM });
    const adversaryCache = new Map<string, AdversaryReport>([[winner.plan.id, winnerAdversary]]);
    const adversaryOf = (planId: string, positions: Plan['placements']): AdversaryReport => {
      const cached = adversaryCache.get(planId);
      if (cached !== undefined) return cached;
      const computed = adversaryReport(scene, { placements: positions }, { cellM });
      adversaryCache.set(planId, computed);
      return computed;
    };
    if (winnerAdversary.worst !== undefined) {
      report.adversary = winnerAdversary;
      reasoning.push(`对抗评估：「${winner.comparison.label}」${winner.plan.id} 最差规避路径为${winnerAdversary.worst.worstProfileLabel ?? ''}从入口 ${winnerAdversary.worst.entryIndex + 1} 到${winnerAdversary.worst.targetRoomName}，平均暴露 ${winnerAdversary.worst.meanExposure.toFixed(2)}（累计 ${winnerAdversary.worst.exposureScore.toFixed(2)}，最长盲段 ${winnerAdversary.worst.blindRunM.toFixed(1)} m），补点建议 ${winnerAdversary.worst.suggestions.length} 处。`);
      const gained = winnerAdversary.worst.suggestions.find((suggestion) => suggestion.gain !== undefined);
      const gain = gained?.gain;
      if (gained !== undefined && gain !== undefined) {
        reasoning.push(`补点增益：在${gained.roomName} (${gained.pos[0].toFixed(1)}, ${gained.pos[1].toFixed(1)}) 单点补装 ${gain.techName}（${gain.techId}）后，同档案（${winnerAdversary.worst.worstProfileLabel ?? gain.profile}）最小规避代价 ${gain.objectiveCostBefore.toFixed(2)} → ${gain.objectiveCostAfter.toFixed(2)}（+${gain.objectiveCostGain.toFixed(2)}），最长盲段 ${gain.blindRunBeforeM.toFixed(1)} → ${gain.blindRunAfterM.toFixed(1)} m；仅为该单点估算。`);
      }
      const joint = winnerAdversary.joint;
      if (joint !== undefined && joint.steps.length > 0) {
        const points = joint.steps.map((step) => `${step.roomName} (${step.pos[0].toFixed(1)}, ${step.pos[1].toFixed(1)})`).join('、');
        reasoning.push(`多点联合补点：在${points} 依次模拟加装 ${joint.techName}（${joint.techId}）共 ${joint.steps.length} 处后，同档案（${joint.profileLabel}）最小规避代价 ${joint.objectiveCostBefore.toFixed(2)} → ${joint.objectiveCostAfter.toFixed(2)}（+${joint.objectiveCostGain.toFixed(2)}），最长盲段 ${joint.blindRunBeforeM.toFixed(1)} → ${joint.blindRunAfterM.toFixed(1)} m，较单点最高增益多 ${joint.synergyGain.toFixed(2)}；仅为同一最差路径贪心估算。`);
      }
    }
    if (options.includeAdversaryFamilies !== false) {
      for (const candidate of candidates) adversaryOf(candidate.plan.id, candidate.plan.plan.placements);
      const familySummaries = adversaryFamilySummaries(
        scene,
        candidates.map((candidate) => ({
          family: candidate.comparison.family, label: candidate.comparison.label,
          planId: candidate.plan.id, plan: candidate.plan.plan,
        })),
        { cellM },
        adversaryCache,
      );
      if (familySummaries.length > 0) {
        report.adversaryFamilies = familySummaries;
        reasoning.push(adversaryFamilyReasoning(familySummaries, { family: winner.comparison.family, planId: winner.plan.id }));
      }
      const rawTopN = options.adversaryTopN;
      const topLimit = rawTopN === undefined ? 2 : Number.isFinite(rawTopN) ? Math.min(5, Math.max(0, Math.floor(rawTopN))) : 2;
      if (options.includeAdversaryTopPlans !== false && topLimit > 0) {
        const inputs = families
          .filter((comparison) => comparison.plans.length > 0)
          .map((comparison) => ({
            family: comparison.family,
            label: comparison.label,
            ...(comparison.recommendedPlanId === undefined ? {} : { recommendedPlanId: comparison.recommendedPlanId }),
            plans: comparison.plans.map((plan) => ({
              planId: plan.id, variant: plan.variant, rank: plan.rank,
              vetoes: plan.vetoes, recommended: plan.recommended, plan: plan.plan,
            })),
          }));
        const topPlans = adversaryFamilyTopPlans(scene, inputs, { cellM }, topLimit, adversaryCache);
        if (topPlans.length > 0) {
          report.adversaryTopPlans = topPlans;
          reasoning.push(adversaryTopPlansReasoning(topPlans, topLimit));
        }
      }
    }
  }
  if (options.includeSensitivity) report.sensitivity = sensitivityReport(scene, report, { planOptions });
  return report;
}

/** ±20% perturbation on budget and sensing range for the recommended family; stable = feasible & bounded shift. */
export function sensitivityReport(
  scene: Scene,
  report: Pick<ArgumentReport, 'families' | 'recommendedFamily'>,
  options: { planOptions?: PlanOptions; family?: FamilyId } = {},
): SensitivityReport {
  const comparison = report.families.find((item) => item.family === options.family)
    ?? report.families.find((item) => item.family === report.recommendedFamily && item.plans.length > 0)
    ?? report.families.find((item) => item.plans.length > 0);
  const family = comparison?.family ?? options.family ?? 'fusion';
  const basePlan = comparison?.plans.find((plan) => plan.id === comparison.recommendedPlanId) ?? comparison?.plans[0];
  if (!comparison || !basePlan) {
    return { family, basePlanId: '', baseScore: 0, baseCostCny: 0, cases: [], stable: true, conclusion: '没有可用方案，未做敏感性评估。' };
  }
  const baseSignature = planSignature(basePlan.plan);
  const baseScore = basePlan.sixDim.satisfaction;
  const planOptions = options.planOptions ?? {};
  const perturbations: Array<{ parameter: 'budget' | 'range'; deltaPct: -20 | 20 }> = [
    { parameter: 'budget', deltaPct: -20 }, { parameter: 'budget', deltaPct: 20 },
    { parameter: 'range', deltaPct: -20 }, { parameter: 'range', deltaPct: 20 },
  ];

  const cases: SensitivityCase[] = perturbations.map(({ parameter, deltaPct }) => {
    const label = `${parameter === 'budget' ? '预算' : '感知量程'} ${deltaPct > 0 ? '+' : ''}${deltaPct}%`;
    const factor = 1 + deltaPct / 100;
    let variantScene = scene;
    let variantOptions: PlanOptions = planOptions;
    if (parameter === 'budget') {
      const budget = scene.constraints.budgetCny;
      if (budget === undefined) {
        return {
          parameter, deltaPct, label, feasible: true, score: baseScore, costCny: basePlan.sixDim.costCny,
          placements: basePlan.plan.placements.length, changed: false, note: `${label}：场景未设预算上限，按基线计。`,
        };
      }
      variantScene = { ...scene, constraints: { ...scene.constraints, budgetCny: Math.max(1, Math.round(budget * factor)) } };
    } else {
      variantOptions = { ...planOptions, rangeScale: (planOptions.rangeScale ?? 1) * factor };
    }
    const top = topPlansForFamily(variantScene, family, { topN: 1, planOptions: variantOptions });
    const entry = top.result.plans[0];
    if (!entry) {
      return {
        parameter, deltaPct, label, feasible: false, score: 0, costCny: 0, placements: 0, changed: true,
        note: `${label}：无可行方案（${top.result.reason ?? '无满足硬约束的方案'}）。`,
      };
    }
    const score = entry.plan.overallScore;
    const costCny = entry.plan.totalCostCny;
    const changed = planSignature(entry.plan) !== baseSignature;
    const scoreDelta = baseScore === 0 ? 0 : (score - baseScore) / baseScore;
    return {
      parameter, deltaPct, label, feasible: true, score: round(score), costCny,
      placements: entry.plan.placements.length, changed,
      note: `${label}：得分 ${baseScore.toFixed(2)}→${score.toFixed(2)}（${(scoreDelta * 100).toFixed(0)}%），成本 ¥${basePlan.sixDim.costCny}→¥${costCny}，方案${changed ? '发生调整' : '保持不变'}。`,
    };
  });

  const feasibleCases = cases.filter((item) => item.feasible);
  const maxShift = Math.max(0, ...feasibleCases.map((item) => Math.abs(item.score - baseScore) / Math.max(baseScore, 0.05)));
  const stable = feasibleCases.length === cases.length && maxShift <= 0.35;
  const conclusion = stable
    ? `±20% 扰动下结论稳健：最大得分相对变化 ${(maxShift * 100).toFixed(0)}%，「${comparison.label}」方案仍可行且可解释。`
    : `±20% 扰动下结论对参数敏感：最大得分相对变化 ${(maxShift * 100).toFixed(0)}%，建议以现场标定参数复核「${comparison.label}」。`;
  return {
    family, basePlanId: basePlan.id, baseScore: round(baseScore), baseCostCny: basePlan.sixDim.costCny,
    cases, stable, conclusion,
  };
}

/** Names of the physical modalities a plan uses, in deterministic order. */
export function planModalities(plan: Pick<Plan, 'placements'>): Modality[] {
  const set = new Set<Modality>();
  for (const placement of plan.placements) {
    const tech = getTech(placement.techId);
    if (tech) set.add(tech.modality);
  }
  return [...set].sort();
}

export function modalityLabel(modality: Modality): string {
  return MODALITY_CN[modality];
}
