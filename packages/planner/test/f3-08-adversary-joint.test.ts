// F3-08 / F14-03 greedy multi-point joint advice (WU-129): after the worst route is chosen, iteratively add
// simulated sensors along the re-evaluated minimum-exposure path and report cumulative objective gains.
import assert from 'node:assert/strict';
import test from 'node:test';
import { adversaryReport, compareFamilies, plan, type AdversaryJointStep } from '@hearth/planner';
import { benchmarkHome } from '@hearth/spec';

const FAST = { coarseCellM: 1, fineCellM: 0.5 } as const;
const near = (a: number, b: number, eps = 0.002): boolean => Math.abs(a - b) <= eps;

test('F3-08 greedy joint advice extends the best single-point gain on the worst route and respects options (WU-129)', () => {
  const scene = benchmarkHome('H1');
  const result = plan(scene, FAST).plan;
  const report = adversaryReport(scene, result, { cellM: 0.5 });
  assert.ok(report.worst);
  assert.ok(report.worst.worstProfile);
  const joint = report.joint;
  assert.ok(joint);
  assert.equal(joint.profile, report.worst.worstProfile);
  assert.equal(joint.profileLabel, report.worst.worstProfileLabel ?? joint.profile);
  assert.equal(joint.techId, 'mmwave-fmcw');
  assert.ok(joint.steps.length >= 1 && joint.steps.length <= 2, 'default maxJointPoints is 2');

  const ranked = report.worst.suggestions
    .filter((suggestion) => suggestion.gain !== undefined)
    .sort((a, b) => (b.gain?.objectiveCostGain ?? 0) - (a.gain?.objectiveCostGain ?? 0));
  const bestSingle = ranked[0];
  assert.ok(bestSingle?.gain);
  assert.equal(bestSingle.gain.objectiveCostGain, joint.steps[0]?.objectiveCostGain, 'step 1 matches the best single-point gain');
  assert.deepEqual(joint.steps[0]?.pos, bestSingle.pos);
  assert.equal(joint.steps[0]?.roomId, bestSingle.roomId);
  assert.equal(joint.steps[0]?.roomName, bestSingle.roomName);
  assert.equal(joint.objectiveCostBefore, bestSingle.gain.objectiveCostBefore);
  assert.ok(joint.objectiveCostGain >= bestSingle.gain.objectiveCostGain);
  assert.ok(joint.synergyGain >= 0);

  for (let index = 0; index < joint.steps.length; index += 1) {
    const step: AdversaryJointStep | undefined = joint.steps[index];
    assert.ok(step);
    assert.equal(step.step, index + 1);
    assert.equal(step.techId, joint.techId);
    assert.equal(step.techName, joint.techName);
    assert.equal(step.profile, joint.profile);
    assert.ok(step.objectiveCostAfter >= step.objectiveCostBefore - 1e-9);
    assert.ok(near(step.objectiveCostGain, Math.max(0, Math.round((step.objectiveCostAfter - step.objectiveCostBefore) * 1000) / 1000)));
    assert.ok(step.meanExposureAfter >= 0 && step.meanExposureAfter <= 1);
    assert.ok(step.blindRunBeforeM >= 0 && step.blindRunAfterM >= 0);
    assert.ok(step.pathLengthBeforeM > 0 && step.pathLengthAfterM > 0);
    const previous = joint.steps[index - 1];
    if (previous !== undefined) {
      assert.ok(near(step.objectiveCostBefore, previous.objectiveCostAfter), 'each step starts where the previous step ended');
      assert.ok(near(step.exposureScoreBefore, previous.exposureScoreAfter));
      assert.ok(Math.hypot(step.pos[0] - previous.pos[0], step.pos[1] - previous.pos[1]) >= 0.05, 'points are not duplicated');
    }
  }
  const last = joint.steps.at(-1);
  assert.ok(last);
  assert.equal(joint.objectiveCostAfter, last.objectiveCostAfter);
  assert.equal(joint.exposureScoreAfter, last.exposureScoreAfter);
  assert.equal(joint.blindRunAfterM, last.blindRunAfterM);
  assert.ok(near(joint.objectiveCostGain, Math.max(0, Math.round((joint.objectiveCostAfter - joint.objectiveCostBefore) * 1000) / 1000)));
  assert.ok(near(joint.synergyGain, Math.max(0, Math.round((joint.objectiveCostGain - bestSingle.gain.objectiveCostGain) * 1000) / 1000)));
  assert.deepEqual(adversaryReport(scene, result, { cellM: 0.5 }), report, 'joint advice is deterministic');

  const noJoint = adversaryReport(scene, result, { cellM: 0.5, includeJoint: false });
  assert.equal(noJoint.joint, undefined);
  assert.ok(noJoint.worst?.suggestions.some((suggestion) => suggestion.gain !== undefined), 'single-point gains remain');
  const noGains = adversaryReport(scene, result, { cellM: 0.5, includeGains: false });
  assert.equal(noGains.joint, undefined);
  assert.equal(noGains.worst?.suggestions.every((suggestion) => suggestion.gain === undefined), true);

  const onePoint = adversaryReport(scene, result, { cellM: 0.5, maxJointPoints: 1 });
  assert.equal(onePoint.joint?.steps.length, 1);
  const clampedLow = adversaryReport(scene, result, { cellM: 0.5, maxJointPoints: 0 });
  assert.equal(clampedLow.joint?.steps.length, 1, 'maxJointPoints is clamped to at least 1');
  const capped = adversaryReport(scene, result, { cellM: 0.5, maxJointPoints: 99 });
  assert.ok(capped.joint && capped.joint.steps.length >= joint.steps.length && capped.joint.steps.length <= 5);

  const pir = adversaryReport(scene, result, { cellM: 0.5, suggestionTechId: 'pir' });
  assert.equal(pir.joint?.techId, 'pir');
  assert.ok(pir.joint && pir.joint.steps.every((step) => step.techId === 'pir'));
  const tagged = adversaryReport(scene, result, { cellM: 0.5, suggestionTechId: 'ble-aoa' });
  assert.equal(tagged.joint, undefined);
  const unknown = adversaryReport(scene, result, { cellM: 0.5, suggestionTechId: 'no-such-tech' });
  assert.equal(unknown.joint, undefined);
  const noEntries = adversaryReport({ ...scene, entries: [] }, result, { cellM: 0.5 });
  assert.equal(noEntries.worst, undefined);
  assert.equal(noEntries.joint, undefined);
});

test('F3-08 compareFamilies reasoning reports the joint advice and opts out with adversary evaluation (WU-129)', () => {
  const scene = benchmarkHome('H1');
  const options = { topN: 1, planOptions: FAST, includeModal: false, includeSensitivity: false } as const;
  const report = compareFamilies(scene, options);
  const joint = report.adversary?.joint;
  assert.ok(joint && joint.steps.length >= 1);
  const line = report.reasoning.find((entry) => entry.includes('多点联合补点'));
  assert.ok(line);
  assert.ok(line.includes(joint.techName) && line.includes(joint.techId));
  assert.ok(line.includes('同一最差路径贪心估算'));
  assert.ok(line.includes(`+${joint.objectiveCostGain.toFixed(2)}`));
  assert.deepEqual(compareFamilies(scene, options), report, 'comparison with joint advice is deterministic');
  const off = compareFamilies(scene, { ...options, includeAdversary: false });
  assert.equal(off.reasoning.some((entry) => entry.includes('多点联合补点')), false);
});
