// F5-08 non-human target suppression: low-height pet tracks are flagged and excluded from anomaly rules.
import assert from 'node:assert/strict';
import test from 'node:test';
import { createFusion, type Fusion, type FusionFrame } from '@hearth/fusion';
import { createSimulation } from '@hearth/sim';
import { targetScenario, type Detection, type Point } from '@hearth/spec';
import { demoScene, handPlan, point } from './drills.ts';

const scene = demoScene();
const confirmedTracks = (frame: FusionFrame) => frame.tracks.filter((track) => track.state === 'confirmed');

function drive(fusion: Fusion, reports: (t: number) => Detection[], seconds: number): FusionFrame {
  let t = 0;
  let last: FusionFrame = { t: 0, tracks: [], anomalies: [] };
  const anomalies: FusionFrame['anomalies'] = [];
  for (let i = 0; i < Math.round(seconds * 10); i++) {
    t = Math.round((t + 0.1) * 10) / 10;
    last = fusion.step(reports(t), t);
    anomalies.push(...last.anomalies);
  }
  return { ...last, anomalies };
}

const petDets = (sensorId: string, pos: Point, extra: Partial<Detection> = {}) => (): Detection[] => [
  point(sensorId, pos, { heightM: 0.3, posture: 'standing', confidence: 0.9, ...extra }),
];

test('F5-08 a low-height pet track is flagged nonHuman and raises no fall/stranger/intrusion alert', () => {
  const petPos: Point = [5.0, 2.0];
  const petLying = (): Detection[] => [point('radar-bedroom', petPos, { heightM: 0.25, posture: 'lying', identity: 'stranger', confidence: 0.9 })];
  const suppressed = createFusion(scene, handPlan(scene), { mode: 'care', suppressNonHuman: true });
  const frame = drive(suppressed, petLying, 4);
  const track = confirmedTracks(frame)[0];
  assert.ok(track, 'pet should still be tracked for transparency');
  assert.equal(track.nonHuman, true);
  assert.equal(frame.anomalies.filter((a) => a.phase === 'raised').length, 0);

  const naive = createFusion(scene, handPlan(scene), { mode: 'care', suppressNonHuman: false });
  const naiveFrame = drive(naive, petLying, 4);
  assert.equal(confirmedTracks(naiveFrame)[0]?.nonHuman, true, 'classification is visible even when suppression is off');
  assert.ok(naiveFrame.anomalies.some((a) => a.type === 'fall' && a.phase === 'raised'), 'without suppression the pet is a false fall');
});

test('F5-08 a pet moving while the home is armed raises no intrusion when suppressed', () => {
  const walk = (t: number): Detection[] => [
    point('radar-bedroom', [5.0 + (t % 2) * 0.4, 2.0], { heightM: 0.3, posture: 'standing', identity: 'unknown', confidence: 0.9 }),
  ];
  const p0: Point = [5.0, 2.0];
  const still = petDets('radar-bedroom', p0, { identity: 'unknown' });
  const suppressed = createFusion(scene, handPlan(scene), { mode: 'away', suppressNonHuman: true });
  const frame = drive(suppressed, (t) => (t < 1 ? still() : walk(t)), 4);
  assert.equal(confirmedTracks(frame).every((x) => x.nonHuman), true);
  assert.equal(frame.anomalies.filter((a) => a.phase === 'raised').length, 0);

  const naive = createFusion(scene, handPlan(scene), { mode: 'away', suppressNonHuman: false });
  const naiveFrame = drive(naive, (t) => (t < 1 ? still() : walk(t)), 4);
  assert.ok(naiveFrame.anomalies.some((a) => a.type === 'intrusion' && a.phase === 'raised'));
});

test('F5-08 simulated pet with a resident: pet tracks are flagged, suppression keeps the home alert-free', () => {
  const plan = handPlan(scene);
  const scenario = targetScenario(scene, 1, 3, 1);
  const run = (suppressNonHuman: boolean) => {
    const sim = createSimulation(scene, plan, scenario, 3, { loop: false });
    // A pet's only false alarm is the stranger warning, and care mode no longer reports strangers (SRS §5,
    // WU-276): the comparison runs in night mode, where that warning still applies.
    const fusion = createFusion(scene, plan, { mode: 'night', suppressNonHuman });
    let nonHumanViews = 0;
    let humanViews = 0;
    const anomalies: string[] = [];
    while (!sim.finished) {
      const frame = sim.step();
      const out = fusion.step(frame.detections, frame.t);
      for (const track of out.tracks) {
        if (track.nonHuman) nonHumanViews++;
        else humanViews++;
      }
      for (const anomaly of out.anomalies) if (anomaly.phase === 'raised') anomalies.push(anomaly.type);
    }
    return { nonHumanViews, humanViews, anomalies };
  };
  const kept = run(true);
  assert.ok(kept.nonHumanViews > 0, 'the pet should appear as a nonHuman track');
  assert.ok(kept.humanViews > 0, 'the resident should remain trackable');
  assert.deepEqual(kept.anomalies, []);
  const naive = run(false);
  assert.ok(naive.anomalies.length > kept.anomalies.length, 'without suppression the pet adds false alarms');
});
