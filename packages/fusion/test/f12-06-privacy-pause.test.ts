// F12-06 privacy pause in the fusion engine: sensors muted, tracks/anomalies/doors cleared and nothing leaked.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createFusion } from '@hearth/fusion';
import { createSimulation } from '@hearth/sim';
import { DRILLS } from '@hearth/spec';
import { demoScene, handPlan } from './drills.ts';

test('F12-06 privacy mode silences the fusion engine until another mode resumes it', () => {
  const scene = demoScene();
  const plan = handPlan(scene);
  const drill = DRILLS.find((d) => d.scenario.id === 'fall-living-room');
  assert.ok(drill);
  const sim = createSimulation(scene, plan, drill.scenario, 1, { loop: true });
  const fusion = createFusion(scene, plan, { mode: 'care' });
  let tracked = false;
  let alerted = false;
  for (let i = 0; i < 330 && !alerted; i++) {
    const f = sim.step();
    const frame = fusion.step(f.detections, f.t);
    if (frame.tracks.length > 0) tracked = true;
    if (frame.anomalies.length > 0) alerted = true;
  }
  assert.ok(tracked, 'someone was tracked before the pause');
  assert.ok(alerted, 'an anomaly was raised before the pause');

  fusion.setMode('privacy');
  assert.equal(fusion.mode, 'privacy');
  for (let i = 0; i < 40; i++) {
    const f = sim.step();
    assert.ok(f.detections.length > 0 || f.people.length > 0, 'the simulator still produces reports');
    const frame = fusion.step(f.detections, f.t);
    assert.deepEqual(frame.tracks, [], 'no track leaves the engine while paused');
    assert.deepEqual(frame.anomalies, [], 'no anomaly (including cleared) leaves the engine while paused');
    assert.deepEqual(fusion.doorEvents, [], 'no door event leaks while paused');
  }

  fusion.setMode('care');
  let retracked = false;
  for (let i = 0; i < 80 && !retracked; i++) {
    const f = sim.step();
    const frame = fusion.step(f.detections, f.t);
    if (frame.tracks.length > 0) retracked = true;
  }
  assert.ok(retracked, 'resuming rebuilds fresh tracks from new reports');
});

test('F12-06 an engine created in privacy stays silent and reset clears stale conditions', () => {
  const scene = demoScene();
  const plan = handPlan(scene);
  const drill = DRILLS.find((d) => d.scenario.id === 'fall-living-room');
  assert.ok(drill);
  const sim = createSimulation(scene, plan, drill.scenario, 2, { loop: true });
  const fusion = createFusion(scene, plan, { mode: 'privacy' });
  for (let i = 0; i < 10; i++) {
    const f = sim.step();
    const frame = fusion.step(f.detections, f.t);
    assert.deepEqual(frame.tracks, []);
    assert.deepEqual(frame.anomalies, []);
  }
  fusion.setMode('care');
  let seen = false;
  for (let i = 0; i < 30 && !seen; i++) {
    const f = sim.step();
    if (fusion.step(f.detections, f.t).tracks.length > 0) seen = true;
  }
  assert.ok(seen);
});
