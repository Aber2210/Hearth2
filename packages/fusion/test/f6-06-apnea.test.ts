// F6-06 呼吸暂停（≥ 12 s）、F6-07 呼吸过缓 / 过速（持续 ≥ 60 s）。
import assert from 'node:assert/strict';
import test from 'node:test';
import { createAnomalyMonitor, DEFAULT_THRESHOLDS } from '@hearth/fusion';
import type { AnomalyEvent } from '@hearth/fusion';
import { DRILLS } from '@hearth/spec';
import { demoScene, events, handPlan, play, view } from './drills.ts';

const scene = demoScene();

test('F6-06 breathing that stops while asleep is critical after twelve seconds, and clears when it returns', () => {
  const steps = play(scene, handPlan(scene), DRILLS[1]!, 1);
  const raised = events(steps, 'raised');
  assert.deepEqual(raised.map((e) => e.type), ['apnea'], 'nothing else is raised');
  assert.equal(raised[0]?.severity, 'critical');
  assert.ok(raised[0]!.t > 57.5 && raised[0]!.t < 60.5, `raised at ${raised[0]!.t}`);
  assert.ok(raised[0]?.message.includes('呼吸暂停'));
  assert.ok(raised[0]?.evidence.some((e) => e.includes('12 秒')), 'the evidence quotes the rule that fired');
  assert.ok(raised[0]?.evidence.some((e) => e.includes('传感器：')), 'and the sensor behind it');
  const cleared = events(steps, 'cleared');
  assert.equal(cleared.length, 1);
  assert.equal(cleared[0]?.type, 'apnea');
  const lasted = (cleared[0]?.t ?? 0) - (raised[0]?.t ?? 0);
  assert.ok(lasted > 6 && lasted < 14, `the alert lasted ${lasted.toFixed(1)} s`);
  assert.ok(cleared[0]?.message.includes('呼吸恢复'));
});

/** Run one track past a fresh monitor for `seconds`; returns everything the monitor raised or closed. */
const run = (make: (t: number) => ReturnType<typeof view>, seconds: number): AnomalyEvent[] => {
  const monitor = createAnomalyMonitor(scene, DEFAULT_THRESHOLDS);
  const out: AnomalyEvent[] = [];
  for (let k = 1; k <= seconds * 10; k++) out.push(...monitor.update([make(k / 10)], 'care', k / 10));
  return out;
};

test('F6-07 breathing too slow or too fast for a minute is a warning', () => {
  for (const [type, rrBpm] of [['bradypnea', 6], ['tachypnea', 32]] as const) {
    const raised = run(() => view({ rrBpm, vitalQuality: 1 }), 61).filter((e) => e.phase === 'raised');
    assert.deepEqual(raised.map((e) => e.type), [type], `${rrBpm} /min`);
    assert.equal(raised[0]?.severity, 'warning');
    assert.ok((raised[0]?.t ?? 0) >= 60, 'held for the full minute first');
  }
  assert.equal(run(() => view({ rrBpm: 15, vitalQuality: 1 }), 61).length, 0, 'ordinary breathing raises nothing');
});

test('F6-07 a rate read off someone who is moving, or off a poor signal, is not judged', () => {
  assert.equal(run(() => view({ rrBpm: 6, vitalQuality: 1, speed: 0.5 }), 65).length, 0);
  assert.equal(run(() => view({ rrBpm: 32, vitalQuality: 0.1 }), 65).length, 0);
});
