// Per-family adversary comparison (F3-08 / F14-03 / F16-05, WU-120): evaluate every family's recommended
// plan (the first candidate without vetoes) under the same adversary profiles and grid, summarize the
// worst evasion path, and rank families by exposure. Higher exposure = the evader must expose more = better defense.

import type { Plan, Scene } from '@hearth/spec';
import { adversaryReport, type AdversaryOptions, type AdversaryProfileId, type AdversaryReport } from './adversary.ts';
import { FAMILIES, type FamilyId } from './families.ts';

const round = (value: number, digits = 3): number => Math.round(value * 10 ** digits) / 10 ** digits;

export interface AdversaryFamilyCandidate {
  family: FamilyId;
  label: string;
  planId: string;
  plan: Pick<Plan, 'placements'>;
}

export interface AdversaryFamilyMetrics {
  reachableRoutes: number;
  routeCount: number;
  worstProfile?: AdversaryProfileId;
  worstProfileLabel?: string;
  entryIndex?: number;
  targetRoomId?: string;
  targetRoomName?: string;
  /** Worst-path exposure integral; higher means the stealthiest path is harder to hide (better protection). */
  exposureScore: number;
  meanExposure: number;
  maxExposure: number;
  blindRunM: number;
  pathLengthM: number;
  suggestionCount: number;
  suggestionsWithGain: number;
  /** Highest single-point objective gain among suggestions that have a gain estimate. */
  bestSuggestionGain: number;
}

export interface AdversaryFamilySummary extends AdversaryFamilyMetrics {
  /** 1 = highest worst-path exposure (best protection). Ties: mean exposure desc, blind run asc, family order. */
  rank: number;
  family: FamilyId;
  label: string;
  planId: string;
}

interface FamilyReportEntry {
  family: FamilyId;
  label: string;
  planId: string;
  report: AdversaryReport;
}

export function summarizeAdversaryReport(report: AdversaryReport): AdversaryFamilyMetrics {
  const reachableRoutes = report.routes.filter((route) => route.reachable).length;
  const worst = report.worst;
  const suggestions = worst?.suggestions ?? [];
  let suggestionsWithGain = 0;
  let bestSuggestionGain = 0;
  for (const suggestion of suggestions) {
    if (suggestion.gain === undefined) continue;
    suggestionsWithGain += 1;
    bestSuggestionGain = Math.max(bestSuggestionGain, suggestion.gain.objectiveCostGain);
  }
  return {
    reachableRoutes,
    routeCount: report.routes.length,
    ...(worst?.worstProfile === undefined ? {} : { worstProfile: worst.worstProfile }),
    ...(worst?.worstProfileLabel === undefined ? {} : { worstProfileLabel: worst.worstProfileLabel }),
    ...(worst === undefined ? {} : {
      entryIndex: worst.entryIndex, targetRoomId: worst.targetRoomId, targetRoomName: worst.targetRoomName,
    }),
    exposureScore: worst?.exposureScore ?? 0,
    meanExposure: worst?.meanExposure ?? 0,
    maxExposure: worst?.maxExposure ?? 0,
    blindRunM: worst?.blindRunM ?? 0,
    pathLengthM: worst?.pathLengthM ?? 0,
    suggestionCount: suggestions.length,
    suggestionsWithGain,
    bestSuggestionGain: round(bestSuggestionGain),
  };
}

export function rankAdversaryFamilies(entries: readonly FamilyReportEntry[]): AdversaryFamilySummary[] {
  const order = new Map(FAMILIES.map((spec, index) => [spec.id, index] as const));
  return entries
    .map((entry) => ({ entry, metrics: summarizeAdversaryReport(entry.report) }))
    .sort((a, b) =>
      b.metrics.exposureScore - a.metrics.exposureScore
      || b.metrics.meanExposure - a.metrics.meanExposure
      || a.metrics.blindRunM - b.metrics.blindRunM
      || (order.get(a.entry.family) ?? 0) - (order.get(b.entry.family) ?? 0))
    .map(({ entry, metrics }, index) => ({
      rank: index + 1, family: entry.family, label: entry.label, planId: entry.planId, ...metrics,
    }));
}

/** Evaluate each candidate family's recommended plan; precomputed reports keyed by planId are reused. */
export function adversaryFamilySummaries(
  scene: Scene,
  candidates: readonly AdversaryFamilyCandidate[],
  options: AdversaryOptions = {},
  precomputed?: ReadonlyMap<string, AdversaryReport>,
): AdversaryFamilySummary[] {
  const entries: FamilyReportEntry[] = candidates.map((candidate) => ({
    family: candidate.family,
    label: candidate.label,
    planId: candidate.planId,
    report: precomputed?.get(candidate.planId)
      ?? adversaryReport(scene, { placements: candidate.plan.placements }, options),
  }));
  return rankAdversaryFamilies(entries);
}

/** One same-family candidate evaluated against the adversary (WU-128). */
export interface AdversaryTopPlan extends AdversaryFamilyMetrics {
  planId: string;
  variant: string;
  /** Candidate rank inside its family (1 = first by the family's own ordering). */
  rank: number;
  /** False when the candidate carries a veto; vetoed plans are still evaluated for information. */
  feasible: boolean;
  /** True for the family's recommended (first feasible) plan. */
  recommended: boolean;
  vetoes: string[];
}

export interface AdversaryFamilyTopN {
  family: FamilyId;
  label: string;
  recommendedPlanId?: string;
  /** Evaluated candidates in family rank order, at most the configured cap. */
  plans: AdversaryTopPlan[];
  bestExposurePlanId: string;
  /** True when the highest-exposure candidate is the family's recommended plan. */
  bestExposureIsRecommended: boolean;
  /** best candidate exposureScore minus the recommended plan's exposureScore (0 when no recommended plan or it is already best). */
  exposureDelta: number;
}

export interface AdversaryTopCandidate {
  planId: string;
  variant: string;
  rank: number;
  vetoes: readonly string[];
  recommended: boolean;
  plan: Pick<Plan, 'placements'>;
}

export interface AdversaryTopFamilyInput {
  family: FamilyId;
  label: string;
  recommendedPlanId?: string;
  plans: readonly AdversaryTopCandidate[];
}

/** Pick up to `limit` candidates: the family's recommended plan first when present, then the family's rank order. */
export function selectAdversaryTopCandidates(plans: readonly AdversaryTopCandidate[], limit: number): AdversaryTopCandidate[] {
  const cap = Number.isFinite(limit) ? Math.max(1, Math.floor(limit)) : 1;
  if (plans.length === 0) return [];
  const ordered = [...plans].sort((a, b) => a.rank - b.rank);
  const picked: AdversaryTopCandidate[] = [];
  const recommended = ordered.find((plan) => plan.recommended);
  if (recommended !== undefined) picked.push(recommended);
  for (const plan of ordered) {
    if (picked.length >= cap) break;
    if (picked.includes(plan)) continue;
    picked.push(plan);
  }
  return picked.slice(0, cap).sort((a, b) => a.rank - b.rank);
}

/** Evaluate up to `limit` same-family candidates per family, including all-vetoed families for information (WU-128). */
export function adversaryFamilyTopPlans(
  scene: Scene,
  families: readonly AdversaryTopFamilyInput[],
  options: AdversaryOptions = {},
  limit = 2,
  precomputed?: ReadonlyMap<string, AdversaryReport>,
): AdversaryFamilyTopN[] {
  const out: AdversaryFamilyTopN[] = [];
  for (const family of families) {
    const selected = selectAdversaryTopCandidates(family.plans, limit);
    if (selected.length === 0) continue;
    const plans: AdversaryTopPlan[] = selected.map((candidate) => {
      const report = precomputed?.get(candidate.planId)
        ?? adversaryReport(scene, { placements: candidate.plan.placements }, options);
      return {
        ...summarizeAdversaryReport(report),
        planId: candidate.planId, variant: candidate.variant, rank: candidate.rank,
        feasible: candidate.vetoes.length === 0, recommended: candidate.recommended, vetoes: [...candidate.vetoes],
      };
    });
    const first = plans[0];
    if (first === undefined) continue;
    let best = first;
    for (const plan of plans) {
      const better = plan.exposureScore > best.exposureScore + 1e-12
        || (Math.abs(plan.exposureScore - best.exposureScore) <= 1e-12
          && (plan.meanExposure > best.meanExposure + 1e-12
            || (Math.abs(plan.meanExposure - best.meanExposure) <= 1e-12
              && (plan.blindRunM < best.blindRunM - 1e-12
                || (Math.abs(plan.blindRunM - best.blindRunM) <= 1e-12
                  && (plan.recommended !== best.recommended ? plan.recommended : plan.rank < best.rank))))));
      if (better) best = plan;
    }
    const recommended = plans.find((plan) => plan.recommended);
    out.push({
      family: family.family, label: family.label,
      ...(family.recommendedPlanId === undefined ? {} : { recommendedPlanId: family.recommendedPlanId }),
      plans,
      bestExposurePlanId: best.planId,
      bestExposureIsRecommended: family.recommendedPlanId !== undefined && best.planId === family.recommendedPlanId,
      exposureDelta: recommended === undefined ? 0 : round(Math.max(0, best.exposureScore - recommended.exposureScore)),
    });
  }
  return out;
}

/** Chinese reasoning line for the same-family top-N adversary comparison. */
export function adversaryTopPlansReasoning(summaries: readonly AdversaryFamilyTopN[], limit: number): string {
  const cap = Number.isFinite(limit) ? Math.max(1, Math.floor(limit)) : 1;
  if (summaries.length === 0) return `对抗暴露同族 Top-${cap} 对比：无可用候选方案。`;
  const parts = summaries.map((item) => {
    const plans = item.plans.map((plan) =>
      `${plan.recommended ? '★' : ''}${plan.planId}${plan.feasible ? '' : `（含否决项：${plan.vetoes.join('；')}）`} 暴露 ${plan.exposureScore.toFixed(2)}`).join('、');
    const head = item.recommendedPlanId === undefined ? '全否决无推荐' : `推荐 ${item.recommendedPlanId}`;
    const tail = item.recommendedPlanId === undefined
      ? `；对抗暴露最高候选 ${item.bestExposurePlanId}`
      : item.bestExposureIsRecommended
        ? '；推荐即对抗最优'
        : `；对抗更优候选 ${item.bestExposurePlanId}（+${item.exposureDelta.toFixed(2)}）`;
    return `「${item.label}」${head}：${plans}${tail}`;
  });
  const better = summaries.filter((item) => item.recommendedPlanId !== undefined && !item.bestExposureIsRecommended).length;
  const allVetoed = summaries.filter((item) => item.recommendedPlanId === undefined).length;
  const note = better > 0 ? `有 ${better} 个族推荐方案并非同族对抗最优` : '各族推荐方案均为同族对抗最优';
  const vetoNote = allVetoed > 0 ? `；含 ${allVetoed} 个全否决族仅作信息参考` : '';
  return `对抗暴露同族 Top-${cap} 对比（暴露越高规避越难，★为族推荐；仅同网格/默认四档案估算）：${parts.join('；')}。${note}${vetoNote}。`;
}

/** Chinese reasoning line for the per-family comparison; optional recommendation shows its rank. */
export function adversaryFamilyReasoning(
  summaries: readonly AdversaryFamilySummary[],
  recommended?: { family: FamilyId; planId: string },
): string {
  const best = summaries[0];
  if (best === undefined) return '对抗暴露逐族对比：无可用方案族。';
  const parts = summaries.map((item) =>
    `#${item.rank}「${item.label}」${item.planId} 最差路径累计暴露 ${item.exposureScore.toFixed(2)}`
    + `（平均 ${item.meanExposure.toFixed(2)}、最长盲段 ${item.blindRunM.toFixed(1)} m、补点 ${item.suggestionCount} 处`
    + `${item.suggestionsWithGain > 0 ? `、单点最高增益 +${item.bestSuggestionGain.toFixed(2)}` : ''}）`);
  const recommendedEntry = recommended === undefined
    ? undefined
    : summaries.find((item) => item.family === recommended.family);
  const recommendedText = recommendedEntry === undefined
    ? ''
    : `；综合推荐「${recommendedEntry.label}」${recommendedEntry.planId} 排第 ${recommendedEntry.rank}`;
  return `对抗暴露逐族对比（各族推荐方案；累计暴露越高，规避者越难隐蔽）：${parts.join('；')}。`
    + `对抗防护最优为「${best.label}」${best.planId}${recommendedText}；仅同网格/默认四档案估算，不替代实测。`;
}
