// F5-02 定位与跟踪：ID 连续、轨迹平滑；一人只成一条轨迹，两人不成一条。
import assert from 'node:assert/strict';
import test from 'node:test';
import { createFusion, type Fusion, type FusionFrame } from '@hearth/fusion';
import { createSimulation, createRng } from '@hearth/sim';
import type { Detection, Point } from '@hearth/spec';
import { DRILLS } from '@hearth/spec';
import { confirmed, demoScene, handPlan, noSensors, play, point, twinRadarPlan, type Step } from './drills.ts';

const scene = demoScene();

/** Feed an engine hand-written reports ten times a second; returns what it made of the last step. */
const driver = (fusion: Fusion) => {
  let t = 0;
  let last: FusionFrame = { t: 0, tracks: [], anomalies: [] };
  return (seconds: number, reports: (t: number) => Detection[]): FusionFrame => {
    for (let i = 0; i < seconds * 10; i++) {
      t = Math.round((t + 0.1) * 10) / 10;
      last = fusion.step(reports(t), t);
    }
    return last;
  };
};

const distance = (a: Point, b: Point): number => Math.hypot(a[0] - b[0], a[1] - b[1]);

const idsEver = (steps: readonly Step[]): number[] => [...new Set(steps.flatMap((s) => confirmed(s).map((x) => x.id)))];

test('F5-02 one person stays one track through the fall, the apnea and the intrusion drill', () => {
  for (const drill of DRILLS.slice(0, 3)) {
    const steps = play(scene, handPlan(scene), drill, 1);
    assert.equal(idsEver(steps).length, 1, `${drill.scenario.id}: track ids ${idsEver(steps).join(', ')}`);
    for (const s of steps) assert.ok(confirmed(s).length <= 1, `${drill.scenario.id}: two people tracked at t=${s.t}`);
  }
});

test('F5-02 the track stays within half a metre of the person while they lie still after the fall', () => {
  const steps = play(scene, handPlan(scene), DRILLS[0]!, 1);
  // The living-room radar has the person in view the whole time they are down.
  const lying = steps.filter((s) => s.t > 35 && s.t < 100);
  const errors = lying.map((s) => distance(confirmed(s)[0]?.pos ?? [99, 99], s.truth[0]?.pos ?? [0, 0]));
  assert.ok(errors.length > 600, 'the drill should lie still for about 65 s');
  const mean = errors.reduce((x, y) => x + y, 0) / errors.length;
  assert.ok(mean < 0.5, `mean error while lying ${mean.toFixed(2)} m`);
  assert.ok(Math.max(...errors) < 1.2, `worst error while lying ${Math.max(...errors).toFixed(2)} m`);
});

test('F5-02 one person seen by two devices is one track, fed by both', () => {
  const run = driver(createFusion(scene, twinRadarPlan(scene)));
  const rng = createRng(11);
  const truth: Point = [5.0, 1.5];
  const lying = (): Detection[] => ['radar-bed-east', 'radar-bed-west'].map((id) =>
    point(id, [truth[0] + rng.normal() * 0.3, truth[1] + rng.normal() * 0.3], { posture: 'lying', heightM: 0.2 }));
  run(3, lying);
  const { tracks } = run(3, lying);
  assert.equal(tracks.length, 1, 'one person, one track');
  assert.equal(tracks[0]?.state, 'confirmed');
  assert.deepEqual([...(tracks[0]?.sensors ?? [])].sort(), ['radar-bed-east', 'radar-bed-west']);
  assert.ok(distance(tracks[0]?.pos ?? [0, 0], truth) < 0.3, `track at ${tracks[0]?.pos.join(',')}, person at ${truth.join(',')}`);
});

test('F5-02 two people reported by one device are two tracks, each on its own person', () => {
  const run = driver(createFusion(scene, handPlan(scene)));
  const people: Point[] = [[5.0, 2.0], [5.0, 3.2]];
  const { tracks } = run(4, () => people.map((p) => point('radar-bedroom', p)));
  const known = tracks.filter((x) => x.state === 'confirmed');
  assert.equal(known.length, 2, `two people, two tracks (got ${tracks.map((x) => `${x.id}${x.state}`).join(' ')})`);
  for (const p of people) {
    assert.ok(known.some((x) => distance(x.pos, p) < 0.4), `no track near ${p.join(',')}: ${known.map((x) => x.pos.join(',')).join(' | ')}`);
  }
});

test('F5-02 a stray report far away takes the track nowhere', () => {
  const run = driver(createFusion(scene, handPlan(scene)));
  const truth: Point = [5.0, 2.0];
  const stray = point('mat-bathroom', [4.5, 5.5], { techId: 'pressure-floor', confidence: 0.5 });
  const { tracks } = run(4, (t) => (t === 3 ? [point('radar-bedroom', truth), stray] : [point('radar-bedroom', truth)]));
  const known = tracks.filter((x) => x.state === 'confirmed');
  assert.equal(known.length, 1, `confirmed tracks: ${known.map((x) => `${x.id}(${x.pos.join(',')})`).join(' ')}`);
  assert.ok(distance(known[0]?.pos ?? [0, 0], truth) < 0.3, 'the track stays with the person');
  // A stray report may raise a track that is still proving itself; unfed, it is gone within seconds.
  assert.equal(run(3, () => [point('radar-bedroom', truth)]).tracks.length, 1);
});

test('F5-02 after silence the track is lost, and the same person coming back keeps the same id', () => {
  const run = driver(createFusion(scene, handPlan(scene)));
  const truth: Point = [5.0, 2.0];
  const seen = (): Detection[] => [point('radar-bedroom', truth)];
  const id = run(3, seen).tracks[0]?.id;
  const coasting = run(1.5, () => []).tracks[0];
  assert.equal(coasting?.id, id, 'still the same track while it coasts');
  assert.equal(coasting?.state, 'confirmed');
  assert.ok(distance(coasting?.pos ?? [0, 0], truth) < 0.5, 'a person out of sight for a moment has not moved far');
  assert.equal(run(1.6, () => []).tracks.length, 0, 'lost after three seconds without a report');
  const back = run(1, seen).tracks[0];
  assert.equal(back?.id, id, 'back under its own id');
  assert.equal(back?.state, 'confirmed');
});

test('F5-02 the same reports give the same tracks', () => {
  const shape = (steps: readonly Step[]): string => steps.map((s) => `${s.t}: ${s.frame.tracks.map((x) => `${x.id}${x.state[0]}(${x.pos.map((v) => v.toFixed(2)).join(',')})`).join(' ')}`).join('\n');
  assert.equal(shape(play(scene, handPlan(scene), DRILLS[1]!, 5)), shape(play(scene, handPlan(scene), DRILLS[1]!, 5)));
});

test('F5-02 a home without sensors yields no tracks, however long the drill runs', () => {
  const sim = createSimulation(scene, noSensors(scene), DRILLS[0]!.scenario, 1, { loop: false });
  const fusion = createFusion(scene, noSensors(scene));
  let steps = 0;
  while (!sim.finished) {
    const f = sim.step();
    assert.equal(fusion.step(f.detections, f.t).tracks.length, 0);
    steps++;
  }
  assert.ok(steps > 1000);
});
