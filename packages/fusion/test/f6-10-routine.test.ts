// F6-08 长时间不动 / 久卧、F6-09 如厕超时、F6-10 夜间离床未归：规则按分钟到小时计，这里把阈值调小来跑。
import assert from 'node:assert/strict';
import test from 'node:test';
import { createAnomalyMonitor, DEFAULT_THRESHOLDS, neverAgoS, type AnomalyEvent, type FusionThresholds, type TrackView } from '@hearth/fusion';
import type { Mode } from '@hearth/spec';
import { demoScene, view } from './drills.ts';

const scene = demoScene();
const bathroom = scene.rooms.find((r) => r.kind === 'bathroom')?.id;
const short: Partial<FusionThresholds> = { outOfBedS: 20, immobilityS: 30, inBedS: 40, toiletS: 15 };

/** Run one track past a fresh monitor for `seconds`; returns everything the monitor raised or closed. */
const run = (make: (t: number) => TrackView, seconds: number, mode: Mode = 'care'): AnomalyEvent[] => {
  const monitor = createAnomalyMonitor(scene, { ...DEFAULT_THRESHOLDS, ...short });
  const out: AnomalyEvent[] = [];
  for (let k = 1; k <= seconds * 10; k++) out.push(...monitor.update([make(k / 10)], mode, k / 10));
  return out;
};

const raised = (out: readonly AnomalyEvent[]): AnomalyEvent[] => out.filter((e) => e.phase === 'raised');

test('F6-10 out of bed at night for too long without returning', () => {
  // In bed until t = 5, up until t = 28, back in bed after.
  const abed = (t: number): TrackView => view({ inBed: true, inBedForS: t >= 28 ? t - 28 : t, posture: 'lying' });
  const out = run((t) => (t < 5 || t >= 28 ? abed(t) : view({ inBedAgoS: t - 5 })), 33, 'night');
  const [e, ...rest] = raised(out);
  assert.equal(e?.type, 'night-out-of-bed');
  assert.equal(rest.length, 0);
  assert.equal(e?.severity, 'warning');
  assert.ok((e?.t ?? 0) > 24.5 && (e?.t ?? 0) < 26.5, `raised at ${e?.t}: twenty seconds after leaving bed at t = 5`);
  assert.ok(e?.message.includes('夜间离床'));
  const closed = out.filter((x) => x.phase === 'cleared');
  assert.deepEqual(closed.map((x) => x.type), ['night-out-of-bed']);
  assert.ok((closed[0]?.t ?? 0) > 30.5, 'back in bed, it closes three seconds on');
});

test('F6-10 the same is not judged by day, nor before the person has been in bed', () => {
  assert.equal(run((t) => (t < 5 ? view({ inBed: true, inBedForS: t, posture: 'lying' }) : view({ inBedAgoS: t - 5 })), 30, 'care').length, 0);
  assert.equal(run(() => view({ inBedAgoS: neverAgoS }), 30, 'night').length, 0, 'never in bed tonight');
});

test('F6-08 someone out of bed who has not moved for hours is a note, not before then, not once they move again', () => {
  const still = raised(run((t) => view({ stillForS: t }), 31));
  assert.deepEqual(still.map((e) => e.type), ['immobility']);
  assert.equal(still[0]?.severity, 'info');
  assert.ok((still[0]?.t ?? 0) > 29.5, `raised at ${still[0]?.t}`);
  assert.equal(run((t) => view({ stillForS: t < 20 ? t : 0 }), 31).length, 0);
});

test('F6-08 lying in bed too long by day is its own note, not counted as lying motionless', () => {
  const abed = raised(run((t) => view({ inBed: true, inBedForS: t, posture: 'lying', stillForS: t }), 41));
  assert.deepEqual(abed.map((e) => e.type), ['in-bed-too-long']);
  assert.equal(abed[0]?.severity, 'info');
});

test('F6-09 too long in the bathroom', () => {
  assert.ok(bathroom !== undefined, 'the one-bedroom home has a bathroom');
  const [e, ...rest] = raised(run((t) => view({ roomId: bathroom, roomForS: t }), 16));
  assert.equal(e?.type, 'toilet-timeout');
  assert.equal(rest.length, 0);
  assert.equal(e?.severity, 'warning');
  assert.ok((e?.t ?? 0) > 14.5 && (e?.t ?? 0) < 16.5, `raised at ${e?.t}`);
  assert.equal(run((t) => view({ roomForS: t }), 16).length, 0, 'elsewhere in the home, any length of stay is ordinary');
});

test('F6-10 the default 15-minute night-out-of-bed hold outlasts the 5-minute in-bed memory, and never-in-bed stays silent', () => {
  const monitor = createAnomalyMonitor(scene, DEFAULT_THRESHOLDS);
  const out: AnomalyEvent[] = [];
  for (let k = 1; k <= 9200; k++) {
    const t = k / 10;
    const track = t < 10 || t >= 915
      ? view({ inBed: true, inBedForS: t < 10 ? t : t - 915, posture: 'lying' })
      : view({ inBedAgoS: t - 10, posture: 'standing' });
    out.push(...monitor.update([track], 'night', t));
  }
  const raisedOut = out.filter((e) => e.phase === 'raised');
  assert.deepEqual(raisedOut.map((e) => e.type), ['night-out-of-bed']);
  assert.equal(raisedOut[0]?.severity, 'warning');
  assert.ok((raisedOut[0]?.t ?? 0) >= 910 && (raisedOut[0]?.t ?? 0) < 912, `raised at ${raisedOut[0]?.t}`);
  const cleared = out.filter((e) => e.phase === 'cleared');
  assert.equal(cleared.length, 1, 'returning to bed closes it');
  assert.equal(cleared[0]?.type, 'night-out-of-bed');
  assert.ok((cleared[0]?.t ?? 0) >= 918, `cleared at ${cleared[0]?.t}`);

  const silent = createAnomalyMonitor(scene, DEFAULT_THRESHOLDS);
  let events = 0;
  for (let k = 1; k <= 9200; k++) events += silent.update([view({ inBedAgoS: neverAgoS })], 'night', k / 10).length;
  assert.equal(events, 0, 'never in bed this night: nothing to call a return');
});
