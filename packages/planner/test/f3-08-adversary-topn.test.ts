// F3-08 / F14-03 same-family top-N adversary comparison (WU-128): evaluate up to N candidate plans per
// family (always including the recommended plan) under the same profiles/grid, and report all-vetoed families.
import assert from 'node:assert/strict';
import test from 'node:test';
import { adversaryReport, compareFamilies, plan, type PlanArgument } from '@hearth/planner';
import { benchmarkHome } from '@hearth/spec';
import {
  adversaryFamilyTopPlans, adversaryTopPlansReasoning, selectAdversaryTopCandidates, type AdversaryTopFamilyInput,
} from '../src/adversaryFamilies.ts';

const FAST = { coarseCellM: 1, fineCellM: 0.5 } as const;

test('F3-08 same-family top-N adversary comparison covers non-recommended candidates and can opt out (WU-128)', () => {
  const scene = benchmarkHome('H1');
  const options = { topN: 3, planOptions: FAST, includeModal: false, includeSensitivity: false } as const;
  const report = compareFamilies(scene, options);
  const top = report.adversaryTopPlans;
  assert.ok(top && top.length >= 2);
  const familiesWithPlans = report.families.filter((family) => family.plans.length > 0);
  assert.deepEqual(top.map((item) => item.family), familiesWithPlans.map((family) => family.family));
  assert.ok(top.some((item) => item.plans.length === 2), 'evaluates two same-family candidates when available');
  for (const item of top) {
    const family = report.families.find((candidate) => candidate.family === item.family);
    assert.ok(family);
    assert.equal(item.label, family.label);
    assert.equal(item.recommendedPlanId, family.recommendedPlanId);
    assert.ok(item.plans.length >= 1 && item.plans.length <= 2);
    const recommended = item.plans.find((candidate) => candidate.planId === family.recommendedPlanId);
    if (family.recommendedPlanId !== undefined) {
      assert.ok(recommended && recommended.recommended && recommended.feasible, 'the recommended plan is always evaluated');
      assert.deepEqual(recommended.vetoes, []);
    }
    for (const candidate of item.plans) {
      const entry: PlanArgument | undefined = family.plans.find((planCandidate) => planCandidate.id === candidate.planId);
      assert.ok(entry);
      assert.equal(candidate.variant, entry.variant);
      assert.equal(candidate.rank, entry.rank);
      assert.equal(candidate.recommended, entry.recommended);
      assert.deepEqual(candidate.vetoes, entry.vetoes);
      assert.equal(candidate.feasible, entry.vetoes.length === 0);
      const direct = adversaryReport(scene, { placements: entry.plan.placements }, { cellM: 0.5 });
      assert.equal(candidate.exposureScore, direct.worst?.exposureScore ?? 0);
      assert.equal(candidate.meanExposure, direct.worst?.meanExposure ?? 0);
      assert.equal(candidate.maxExposure, direct.worst?.maxExposure ?? 0);
      assert.equal(candidate.blindRunM, direct.worst?.blindRunM ?? 0);
      assert.equal(candidate.pathLengthM, direct.worst?.pathLengthM ?? 0);
      assert.equal(candidate.suggestionCount, direct.worst?.suggestions.length ?? 0);
      assert.equal(candidate.worstProfile, direct.worst?.worstProfile);
    }
    assert.deepEqual(item.plans.map((candidate) => candidate.rank), item.plans.map((candidate) => candidate.rank).slice().sort((a, b) => a - b));
    const best = item.plans.slice().sort((a, b) =>
      b.exposureScore - a.exposureScore
      || b.meanExposure - a.meanExposure
      || a.blindRunM - b.blindRunM
      || Number(b.recommended) - Number(a.recommended)
      || a.rank - b.rank)[0];
    assert.ok(best);
    assert.equal(item.bestExposurePlanId, best.planId);
    assert.equal(item.bestExposureIsRecommended, family.recommendedPlanId !== undefined && best.planId === family.recommendedPlanId);
    const rec = item.plans.find((candidate) => candidate.recommended);
    const expectedDelta = rec === undefined
      ? 0
      : Math.max(0, Math.round((best.exposureScore - rec.exposureScore) * 1000) / 1000);
    assert.equal(item.exposureDelta, expectedDelta);
    assert.ok(item.exposureDelta >= 0);
  }
  const line = report.reasoning.find((entry) => entry.includes('对抗暴露同族 Top-2 对比'));
  assert.ok(line);
  assert.ok(line.includes('仅同网格/默认四档案估算'));
  assert.ok(line.includes('★'));
  assert.deepEqual(compareFamilies(scene, options), report, 'same-family top-N comparison is deterministic');

  const single = compareFamilies(scene, { ...options, adversaryTopN: 1 });
  assert.ok(single.adversaryTopPlans && single.adversaryTopPlans.length >= 2);
  for (const item of single.adversaryTopPlans) {
    assert.equal(item.plans.length, 1);
    if (item.recommendedPlanId !== undefined) {
      assert.equal(item.plans[0]?.planId, item.recommendedPlanId);
      assert.equal(item.bestExposurePlanId, item.recommendedPlanId);
      assert.equal(item.bestExposureIsRecommended, true);
      assert.equal(item.exposureDelta, 0);
    }
  }
  assert.ok(single.reasoning.some((entry) => entry.includes('对抗暴露同族 Top-1 对比')));

  const baseTop1 = { topN: 1, planOptions: FAST, includeModal: false, includeSensitivity: false } as const;
  const disabledByCount = compareFamilies(scene, { ...baseTop1, adversaryTopN: 0 });
  assert.equal(disabledByCount.adversaryTopPlans, undefined);
  assert.ok(disabledByCount.adversaryFamilies && disabledByCount.adversaryFamilies.length >= 2);
  assert.equal(disabledByCount.reasoning.some((entry) => entry.includes('对抗暴露同族 Top-')), false);
  const disabledByFlag = compareFamilies(scene, { ...baseTop1, includeAdversaryTopPlans: false });
  assert.equal(disabledByFlag.adversaryTopPlans, undefined);
  assert.ok(disabledByFlag.adversaryFamilies);
  assert.equal(disabledByFlag.reasoning.some((entry) => entry.includes('对抗暴露同族 Top-')), false);
  const off = compareFamilies(scene, { ...baseTop1, includeAdversary: false });
  assert.equal(off.adversaryTopPlans, undefined);
  assert.equal(off.adversaryFamilies, undefined);
  const agentOnly = compareFamilies(scene, { ...baseTop1, includeAdversaryFamilies: false });
  assert.equal(agentOnly.adversaryTopPlans, undefined);
  assert.equal(agentOnly.adversaryFamilies, undefined);
  const huge = compareFamilies(scene, { ...baseTop1, adversaryTopN: 99 });
  assert.ok(huge.adversaryTopPlans && huge.adversaryTopPlans.every((item) => item.plans.length <= 1), 'limited by available family candidates');
  assert.ok(huge.reasoning.some((entry) => entry.includes('对抗暴露同族 Top-5 对比')), 'the cap is clamped to 5');
});

test('F3-08 top-N selection always includes the recommended plan and reports all-vetoed families (WU-128)', () => {
  const scene = benchmarkHome('H1');
  const placements = plan(scene, FAST).plan.placements;
  assert.ok(placements.length >= 2);
  const candidates = [
    { planId: 'p1', variant: 'a', rank: 1, vetoes: ['总价超出预算'], recommended: false, plan: { placements: [] } },
    { planId: 'p2', variant: 'b', rank: 2, vetoes: [], recommended: false, plan: { placements: placements.slice(0, 1) } },
    { planId: 'p3', variant: 'c', rank: 3, vetoes: [], recommended: true, plan: { placements } },
  ];
  assert.deepEqual(selectAdversaryTopCandidates(candidates, 2).map((item) => item.planId), ['p1', 'p3']);
  assert.deepEqual(selectAdversaryTopCandidates(candidates, 1).map((item) => item.planId), ['p3']);
  assert.deepEqual(selectAdversaryTopCandidates([], 2), []);
  const allVeto: AdversaryTopFamilyInput = {
    family: 'camera', label: '摄像头',
    plans: [
      { planId: 'cam-1', variant: 'x', rank: 1, vetoes: ['仍有 1 处隐私区越界'], recommended: false, plan: { placements: [] } },
      { planId: 'cam-2', variant: 'y', rank: 2, vetoes: ['仍有 2 处隐私区越界'], recommended: false, plan: { placements } },
    ],
  };
  const withRecommended: AdversaryTopFamilyInput = {
    family: 'fusion', label: '融合', recommendedPlanId: 'p3', plans: candidates,
  };
  const summaries = adversaryFamilyTopPlans(scene, [allVeto, withRecommended], { cellM: 0.5, includeGains: false }, 2);
  assert.equal(summaries.length, 2);
  const camera = summaries[0];
  const fusion = summaries[1];
  assert.ok(camera && fusion);
  assert.equal(camera.recommendedPlanId, undefined);
  assert.equal(camera.bestExposureIsRecommended, false);
  assert.equal(camera.exposureDelta, 0);
  assert.deepEqual(camera.plans.map((item) => [item.planId, item.feasible, item.recommended]), [
    ['cam-1', false, false], ['cam-2', false, false],
  ]);
  assert.ok(camera.plans.every((item) => item.vetoes.length === 1));
  assert.ok(camera.plans.some((item) => item.planId === camera.bestExposurePlanId));
  assert.equal(fusion.recommendedPlanId, 'p3');
  assert.equal(fusion.bestExposurePlanId, 'p3');
  assert.equal(fusion.bestExposureIsRecommended, true);
  assert.equal(fusion.exposureDelta, 0);
  assert.deepEqual(fusion.plans.map((item) => item.planId), ['p1', 'p3']);
  assert.equal(fusion.plans.find((item) => item.planId === 'p1')?.feasible, false);
  const line = adversaryTopPlansReasoning(summaries, 2);
  assert.ok(line.includes('对抗暴露同族 Top-2 对比'));
  assert.ok(line.includes('全否决无推荐'));
  assert.ok(line.includes('对抗暴露最高候选'));
  assert.ok(line.includes('含 1 个全否决族仅作信息参考'));
  assert.ok(line.includes('各族推荐方案均为同族对抗最优'));
  assert.equal(adversaryTopPlansReasoning([], 2), '对抗暴露同族 Top-2 对比：无可用候选方案。');
});
