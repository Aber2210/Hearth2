// F6-04 跌倒检测、F6-05 跌倒后未起身升级、F6-13 多模态复核：告警写明由谁看到、持续多久。
import assert from 'node:assert/strict';
import test from 'node:test';
import { createAnomalyMonitor, DEFAULT_THRESHOLDS, type AnomalyEvent, type FusionThresholds, type TrackView } from '@hearth/fusion';
import { DRILLS } from '@hearth/spec';
import { demoScene, events, handPlan, play, view } from './drills.ts';

const scene = demoScene();

const sensorBriefs: Record<string, { name: string; modality: string }> = {
  radar: { name: '毫米波 FMCW 雷达', modality: '射频' },
  mat: { name: '压力地垫', modality: '力学' },
};
const monitorFor = (thresholds: Partial<FusionThresholds> = {}) =>
  createAnomalyMonitor(scene, { ...DEFAULT_THRESHOLDS, ...thresholds }, (id) => sensorBriefs[id] ?? { name: '传感器', modality: '未知' });

/** Someone on the floor, for `held` seconds, as seen by `sensors`. */
const down = (held: number, sensors: string[]): TrackView =>
  view({ heightM: 0.2, posture: 'fallen', downForS: held, lastUprightAgoS: held, downSensors: sensors, sensors });
const upright = (): TrackView => view({ heightM: 1, posture: 'standing' });

test('F6-04 a fall is raised two seconds after the person is down; F6-05 it becomes critical once down for a minute', () => {
  const steps = play(scene, handPlan(scene), DRILLS[0]!, 1);
  const raised = events(steps, 'raised');
  assert.deepEqual(raised.map((e) => e.type), ['fall'], 'nothing else is raised');
  assert.equal(raised[0]?.severity, 'severe');
  // The script has the person fall at 29 s; the radar takes a moment to be sure they are on the floor.
  assert.ok(raised[0]!.t > 30 && raised[0]!.t < 34, `raised at ${raised[0]!.t}`);
  assert.ok(raised[0]!.message.includes('跌倒'));
  const escalated = events(steps, 'escalated');
  assert.equal(escalated.length, 1);
  assert.equal(escalated[0]?.severity, 'critical');
  const unrisen = escalated[0]!.t - raised[0]!.t;
  assert.ok(unrisen > 54 && unrisen < 60, `escalated ${unrisen.toFixed(1)} s after the alert`);
  assert.equal(events(steps, 'cleared').length, 0, 'the person is still down when the drill ends');
});

test('F6-13 the evidence names the sensors that saw it, and says when a second physical modality agrees', () => {
  const [alone] = monitorFor().update([down(2.1, ['radar'])], 'care', 10);
  assert.equal(alone?.type, 'fall');
  assert.ok(alone?.evidence.some((e) => e.includes('毫米波 FMCW 雷达')));
  assert.ok(alone?.evidence.some((e) => e.includes('仅') && e.includes('一种物理模态')), 'one kind of sensor alone is said to leave blind spots');
  assert.deepEqual(alone?.modalities, ['射频']);

  const [corroborated] = monitorFor().update([down(2.1, ['radar', 'mat'])], 'care', 10);
  assert.ok(corroborated?.evidence.some((e) => e.includes('交叉确认') && e.includes('射频') && e.includes('力学')));
  assert.deepEqual([...(corroborated?.modalities ?? [])].sort(), ['力学', '射频']);
});

test('F6-04 one frame off the floor does not end a fall, and one frame on the floor does not start one', () => {
  const monitor = monitorFor();
  const out: AnomalyEvent[] = [];
  // Down for a moment and up again: nothing comes of it.
  out.push(...monitor.update([down(0.4, ['radar'])], 'care', 1), ...monitor.update([upright()], 'care', 1.1));
  // Down from t = 2, with a single standing frame at t = 6.
  for (let k = 20; k <= 90; k++) {
    const t = k / 10;
    out.push(...monitor.update([k === 60 ? upright() : down(t - 2, ['radar'])], 'care', t));
  }
  const phases = out.filter((e) => e.type === 'fall').map((e) => e.phase);
  assert.deepEqual(phases, ['raised']);
  // Getting up for good ends it, three seconds on.
  for (let k = 91; k <= 125; k++) out.push(...monitor.update([upright()], 'care', k / 10));
  const cleared = out.filter((e) => e.phase === 'cleared');
  assert.equal(cleared.length, 1);
  assert.equal(cleared[0]?.severity, 'info');
  assert.ok(cleared[0]?.message.includes('已起身'));
});
