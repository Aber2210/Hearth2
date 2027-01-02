// F5-04 身份二分：住户 / 陌生人。不认人脸，只认佩戴的标签；独居时家中仅有一人，按住户称呼。
import assert from 'node:assert/strict';
import test from 'node:test';
import { createFusion, type FusionFrame } from '@hearth/fusion';
import { plan } from '@hearth/planner';
import { Plan, DRILLS } from '@hearth/spec';
import { confirmed, demoScene, events, handPlan, play, point } from './drills.ts';

const scene = demoScene();

test('F5-04 the resident alone at home is named in the alert', () => {
  const [e] = events(play(scene, handPlan(scene), DRILLS[1]!, 1), 'raised');
  assert.equal(e?.residentId, 'r1');
  assert.ok(e?.message.startsWith('李奶奶'), e?.message);
});

test('F5-04 a worn tag names the person it belongs to', () => {
  const base = handPlan(scene);
  const tagged = Plan.parse({
    ...base,
    placements: [...base.placements, { id: 'tag-reader', techId: 'rfid-backscatter', mount: 'ceiling', pos: [5.25, 2.0], heightM: 2.6, yawDeg: 0, tiltDeg: 90, costCny: 2000 }],
  });
  const fusion = createFusion(scene, tagged);
  let frame: FusionFrame = { t: 0, tracks: [], anomalies: [] };
  for (let k = 1; k <= 30; k++) {
    frame = fusion.step([
      point('radar-bedroom', [5.0, 2.0]),
      point('tag-reader', [5.1, 2.1], { techId: 'rfid-backscatter', identity: 'resident', residentId: 'r1', confidence: 0.9 }),
    ], k / 10);
  }
  const track = frame.tracks[0];
  assert.equal(frame.tracks.length, 1);
  assert.equal(track?.identity, 'resident');
  assert.equal(track?.residentId, 'r1');
});

test('F5-04 without a tag nobody is given a tag id, and two people at home are not passed off as the resident', () => {
  const steps = play(scene, plan(scene).plan, DRILLS[3]!, 5);
  for (const s of steps) {
    for (const x of confirmed(s)) assert.equal(x.residentId, undefined, `track ${x} carries a tag id with no tag worn`);
  }
});
