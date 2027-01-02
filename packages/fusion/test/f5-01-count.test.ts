// F5-01 多目标检测与计数：家里几个人，就确认几条轨迹。
import assert from 'node:assert/strict';
import test from 'node:test';
import { plan } from '@hearth/planner';
import { DRILLS } from '@hearth/spec';
import { confirmed, demoScene, handPlan, noSensors, play, type Step } from './drills.ts';

const scene = demoScene();

const countAt = (steps: readonly Step[], t: number): number => {
  const s = steps.find((x) => Math.abs(x.t - t) < 0.051);
  return confirmed(s ?? { t, truth: [], detections: [], frame: { t, tracks: [], anomalies: [] } }).length;
};

test('F5-01 two people at home count as two, from start to finish', () => {
  const planned = plan(scene).plan;
  const steps = play(scene, planned, DRILLS[3]!, 5);
  assert.deepEqual([5, 15, 30, 45, 59].map((t) => countAt(steps, t)), [2, 2, 2, 2, 2]);
});

test('F5-01 one person at home counts as one', () => {
  for (const drill of [DRILLS[0]!, DRILLS[1]!]) {
    const steps = play(scene, handPlan(scene), drill, 2);
    assert.deepEqual([5, 30, 60].map((t) => countAt(steps, t)), [1, 1, 1], drill.scenario.id);
  }
});

test('F5-01 nobody home counts as zero', () => {
  const steps = play(scene, noSensors(scene), DRILLS[0]!, 1);
  assert.equal(steps.some((s) => confirmed(s).length > 0), false);
});
