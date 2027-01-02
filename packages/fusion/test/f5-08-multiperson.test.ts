// F5-08 multi-person fusion: 3–8 simultaneous people remain distinct confirmed tracks without merging.
import assert from 'node:assert/strict';
import test from 'node:test';
import { createFusion } from '@hearth/fusion';
import type { Point } from '@hearth/spec';
import { demoScene, handPlan, point } from './drills.ts';

const scene = demoScene();
const plan = handPlan(scene);

const PEOPLE: Array<{ sensor: string; pos: Point }> = [
  { sensor: 'radar-living', pos: [0.9, 5.0] },
  { sensor: 'radar-living', pos: [2.5, 5.0] },
  { sensor: 'radar-living', pos: [0.9, 6.0] },
  { sensor: 'radar-living', pos: [2.5, 6.0] },
  { sensor: 'radar-bedroom', pos: [4.5, 1.5] },
  { sensor: 'radar-bedroom', pos: [5.8, 1.5] },
  { sensor: 'radar-bedroom', pos: [4.5, 2.6] },
  { sensor: 'radar-bedroom', pos: [5.8, 2.6] },
];

test('F5-08 3–8 simultaneous stationary people become the same number of confirmed tracks', () => {
  for (const count of [3, 4, 6, 8]) {
    const people = PEOPLE.slice(0, count);
    const fusion = createFusion(scene, plan, { mode: 'care' });
    let t = 0;
    let last = { t: 0, tracks: [] as Array<{ pos: Point; state: string; nonHuman: boolean }>, anomalies: [] as Array<{ type: string; phase: string }> };
    for (let i = 0; i < 50; i++) {
      t = Math.round((t + 0.1) * 10) / 10;
      const detections = people.map((person) => point(person.sensor, person.pos, { identity: 'unknown', confidence: 0.9 }));
      const frame = fusion.step(detections, t);
      last = { t: frame.t, tracks: frame.tracks, anomalies: frame.anomalies };
    }
    const confirmed = last.tracks.filter((track) => track.state === 'confirmed' && !track.nonHuman);
    assert.ok(confirmed.length === count, `${count} people should give ${count} confirmed tracks, got ${confirmed.length}`);
    for (const person of people) {
      assert.ok(
        confirmed.some((track) => Math.hypot(track.pos[0] - person.pos[0], track.pos[1] - person.pos[1]) < 0.4),
        `no confirmed track near ${person.pos.join(',')} for ${count} people`,
      );
    }
    assert.equal(last.anomalies.filter((anomaly) => anomaly.phase === 'raised').length, 0, `${count} stationary people should not raise alerts`);
  }
});
