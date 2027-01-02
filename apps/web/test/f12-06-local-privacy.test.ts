// F12-06 local offline home mirrors privacy pause: no people, tracks, anomalies or doors while paused.
import assert from 'node:assert/strict';
import test from 'node:test';
import { plan } from '@hearth/planner';
import { benchmarkHome } from '@hearth/spec';
import { createLocalHome } from '../src/lib/localHome.ts';

test('F12-06 the local offline home mutes people, tracks and doors during privacy pause', () => {
  const scene = benchmarkHome('H1');
  const home = createLocalHome(scene, plan(scene, { coarseCellM: 1, fineCellM: 0.5 }).plan);
  assert.equal(home.start('fall-living-room', 1), true);
  let sawPeople = false;
  let sawTracks = false;
  for (let i = 0; i < 120 && !sawTracks; i++) {
    const step = home.step();
    assert.ok(step);
    if (step.people.length > 0) sawPeople = true;
    if (step.frame.tracks.length > 0) sawTracks = true;
  }
  assert.ok(sawPeople, 'the drill moves people before the pause');
  assert.ok(sawTracks, 'the local engine tracks someone before the pause');

  home.setMode('privacy');
  assert.equal(home.mode, 'privacy');
  assert.equal(home.start('fall-living-room', 2), false, 'drills cannot start while paused');
  for (let i = 0; i < 30; i++) {
    const step = home.step();
    assert.ok(step);
    assert.deepEqual(step.people, []);
    assert.deepEqual(step.doors, []);
    assert.deepEqual(step.frame.tracks, []);
    assert.deepEqual(step.frame.anomalies, []);
  }

  home.setMode('care');
  assert.equal(home.mode, 'care');
  let retracked = false;
  for (let i = 0; i < 200 && !retracked; i++) {
    const step = home.step();
    if (step && step.frame.tracks.length > 0) retracked = true;
  }
  assert.ok(retracked, 'resuming rebuilds tracks locally');
});
