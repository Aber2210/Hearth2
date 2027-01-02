// F4-02 simulated drivers: the digital twin must replay exactly, agree with the physics, and reproduce the drills.
import assert from 'node:assert/strict';
import test from 'node:test';
import { buildContext, CELL_REST, CELL_WALK, evaluateLink, pointInPolygon } from '@hearth/physics';
import { createSimulation, DT_S, findPath, type SimFrame } from '@hearth/sim';
import {
  Plan, Scene, Scenario, drillById, makePlacement, oneBedroomScene,
  type Plan as PlanType, type Point, type Scene as SceneType, type Scenario as ScenarioType,
} from '@hearth/spec';

const scene = oneBedroomScene();

/** A fixed sensor set for the one-bedroom home: radar on the living room and the bedroom, a mat in the bathroom. */
const home = (): PlanType =>
  Plan.parse({
    schemaVersion: 1, sceneId: scene.id, seed: 0, totalCostCny: 2426, overallScore: 0,
    privacy: { meanIntrusion: 2, violations: [] }, modalityDiversity: 2, elapsedMs: 0,
    placements: [
      makePlacement({ id: 'radar-living', techId: 'mmwave-fmcw', mount: 'wall', pos: [1.35, 6.45], heightM: 2.3, yawDeg: -90, tiltDeg: 40, costCny: 965 }),
      makePlacement({ id: 'radar-bedroom', techId: 'mmwave-fmcw', mount: 'wall', pos: [5.25, 0.15], heightM: 2.3, yawDeg: 90, tiltDeg: 40, costCny: 965 }),
      makePlacement({ id: 'mat-bathroom', techId: 'pressure-floor', mount: 'floor', pos: [4.35, 5.7], heightM: 0, region: [3.6, 4.8, 1.5, 1.8], costCny: 496 }),
    ],
    bom: [], requirements: [], warnings: [], coverage: [],
  });

function run(scn: ScenarioType, plan: PlanType = home(), world: SceneType = scene, seed = 7): SimFrame[] {
  const sim = createSimulation(world, plan, scn, seed, { loop: false });
  const frames: SimFrame[] = [];
  while (!sim.finished) frames.push(sim.step());
  return frames;
}

const drill = (id: string): ScenarioType => {
  const d = drillById(id);
  assert.ok(d, `no drill "${id}"`);
  return d.scenario;
};

// What the evidence for "someone is down" looks like: a radar report of a body centre near the floor that is not standing.
const onFloor = (d: SimFrame['detections'][number]): boolean =>
  d.techId === 'mmwave-fmcw' && d.posture !== 'standing' && d.heightM < 0.35;

test('F4-02 the same seed replays exactly, and a different seed does not', () => {
  const a = run(drill('fall-living-room'));
  const b = run(drill('fall-living-room'));
  const strip = (frames: SimFrame[]) => frames.map((f) => JSON.stringify({ t: f.t, p: f.people.map((x) => [x.pos, x.posture, x.heightM]), d: f.detections }));
  assert.deepEqual(strip(b), strip(a));
  assert.notDeepEqual(strip(run(drill('fall-living-room'), home(), scene, 8)), strip(a));
  assert.equal(a.length, 1300, '130 s at the fixed step');
  assert.ok(a.every((f) => Math.abs(f.t - (a.indexOf(f) + 1) * DT_S) < 1e-9), 'time advances by whole steps');
});

test('F2-04 a radar only reports when a person is within reach of its link', () => {
  const ctx = buildContext(scene, 0.25);
  for (const id of ['fall-living-room', 'intrusion-while-away', 'two-people-crossing']) {
    const sim = createSimulation(scene, home(), drill(id), 3, { loop: false });
    let reports = 0;
    let unexplained = 0;
    while (!sim.finished) {
      const f = sim.step();
      for (const d of f.detections) {
        if (d.techId !== 'mmwave-fmcw') continue;
        reports++;
        const sensor = sim.sensors.find((s) => s.placement.id === d.sensorId);
        assert.ok(sensor, d.sensorId);
        const seen = f.people.some((p) => evaluateLink(ctx, sensor.placement, sensor.tech, { x: p.pos[0], y: p.pos[1], h: p.heightM }).q >= 0.15);
        // The rest are a device's rare false reports, which must stay rare.
        if (!seen) unexplained++;
      }
    }
    assert.ok(reports > 300, `${id}: radar reports ${reports}`);
    assert.ok(unexplained / reports < 0.02, `${id}: ${unexplained} of ${reports} radar reports have no one in reach`);
  }
});

test('F1-06 a sensor reports nothing from inside a privacy zone stricter than it is', () => {
  // The bathroom door stands open and a radar (intrusion 3) looks straight in at someone at the sink (ceiling 2).
  const open = Scene.parse({
    ...scene,
    walls: scene.walls.map((w) => (w.opening?.id === 'door-bathroom' ? { ...w, opening: { ...w.opening, state: 'open' as const } } : w)),
  });
  const atSink = Scenario.parse({
    schemaVersion: 1, id: 'at-sink', name: '洗手', description: '站在卫生间里', mode: 'care', durationS: 6,
    actors: [{ id: 'p1', name: '李奶奶', color: '#4fc3f7', residentId: 'r1', start: [4.5, 5.3], startPosture: 'standing' }],
  });
  const base = home();
  const radar = makePlacement({ id: 'radar-door', techId: 'mmwave-fmcw', mount: 'wall', pos: [4.35, 4.65], heightM: 1.6, yawDeg: 90, tiltDeg: 45, costCny: 965 });
  const withRadar = Plan.parse({ ...base, placements: [radar, ...base.placements] });
  const count = (frames: SimFrame[], techId: string) => frames.reduce((s, f) => s + f.detections.filter((d) => d.techId === techId).length, 0);

  const masked = run(atSink, withRadar, open);
  const bathroom = open.privacyZones.find((z) => z.id === 'pz-bathroom')!.polygon;
  const inside = (frames: SimFrame[]) => frames.flatMap((f) => f.detections.filter((d) => d.techId === 'mmwave-fmcw' && pointInPolygon(d.pos[0], d.pos[1], bathroom)));
  assert.equal(inside(masked).length, 0, "the radar's view of the bathroom is dropped");
  assert.ok(count(masked, 'pressure-floor') > 20, 'the mat (intrusion 1) still reports the person');

  // Same geometry, no privacy zone: the radar does see in, so the empty result above is the mask at work.
  const bare = Scene.parse({ ...open, privacyZones: [] });
  assert.ok(inside(run(atSink, withRadar, bare)).length > 20, 'without the zone the radar reports the person');
});

test('F14-01 the fall drill plays out and the living-room radar sees a body on the floor', () => {
  const frames = run(drill('fall-living-room'));
  const person = (f: SimFrame) => f.people[0];
  assert.ok(person(frames[250]!)!.speed > 0.1, 'walking at 25 s');
  const after = frames.filter((f) => f.t >= 33);
  assert.ok(after.length > 900);
  assert.ok(after.every((f) => person(f)!.posture === 'fallen' && person(f)!.heightM < 0.25 && person(f)!.speed < 0.01), 'down and not moving for the rest of the drill');
  const seen = after.filter((f) => f.detections.some(onFloor)).length;
  // The body lies partly behind the dining table as seen from the radar, so some frames have nothing to report.
  assert.ok(seen / after.length > 0.7, `a body on the floor is reported in ${(100 * seen) / after.length | 0}% of the steps`);
  assert.ok(frames.filter((f) => f.t < 27).every((f) => !f.detections.some(onFloor)), 'nobody is on the floor before the fall');
});

test('F6-06 the apnea drill shows up in the breathing readings: 14/min, then nothing for long enough to alarm', () => {
  const readings = run(drill('apnea-in-bed'))
    .flatMap((f) => f.detections.filter((d) => d.sensorId === 'radar-bedroom' && d.vital !== undefined).map((d) => ({ t: d.t, rr: d.vital?.rrBpm ?? -1 })));
  assert.ok(readings.length > 100, `vital readings: ${readings.length}`);
  const before = readings.filter((r) => r.t < 36);
  const during = readings.filter((r) => r.t >= 50 && r.t <= 60);
  const after = readings.filter((r) => r.t >= 70);
  assert.ok(before.length > 25 && before.every((r) => r.rr > 12.5 && r.rr < 15.5), 'normal breathing before the pause');
  assert.ok(during.length >= 9 && during.every((r) => r.rr < 3), `readings during the pause: ${during.map((r) => r.rr.toFixed(1)).join(' ')}`);
  assert.ok(after.length > 40 && after.every((r) => r.rr > 12.5 && r.rr < 15.5), 'breathing recovers');
});

test('F5-04 tagged technology sees only a resident who is wearing it, and never a stranger', () => {
  const wearable = makePlacement({ id: 'watch', techId: 'wearable-imu', mount: 'wearable', pos: [0, 0], heightM: 1, residentId: 'r1', costCny: 1325 });
  const plan = Plan.parse({ ...home(), placements: [wearable] });
  const count = (frames: SimFrame[]) => frames.reduce((s, f) => s + f.detections.length, 0);
  assert.equal(count(run(drill('intrusion-while-away'), plan)), 0, 'a stranger carries no tag');
  // The tag is worn 60% of the time, so over a dozen runs some have it and some do not.
  const runs = Array.from({ length: 14 }, (_, i) => count(run(drill('fall-living-room'), plan, scene, i + 1)) > 0);
  assert.ok(runs.some(Boolean) && runs.some((worn) => !worn), `worn in ${runs.filter(Boolean).length} of 14 runs`);
});

test('F5-03 people walk around furniture and leave through the doorway, and a drill simulates in milliseconds', () => {
  const ctx = buildContext(scene, 0.25);
  for (const id of ['fall-living-room', 'apnea-in-bed', 'two-people-crossing']) {
    const started = performance.now();
    const frames = run(drill(id));
    assert.ok(performance.now() - started < 1000, `${id} must simulate in under a second`);
    for (const f of frames) {
      if (f.t < 0.3) continue;
      for (const p of f.people.filter((x) => x.residentId !== undefined)) {
        const col = Math.floor(p.pos[0] / 0.25);
        const row = Math.floor(p.pos[1] / 0.25);
        const kind = ctx.grid.kind[row * ctx.grid.cols + col];
        assert.ok(kind === CELL_WALK || kind === CELL_REST, `${id} t=${f.t}: ${p.id} stands in a wall or inside furniture at ${p.pos.join(',')}`);
      }
    }
  }
  const last = run(drill('intrusion-while-away')).at(-1)!.people[0]!;
  assert.ok(Math.hypot(last.pos[0] - 1.2, last.pos[1] - 6.75) < 0.05, `the stranger leaves through the front door (at ${last.pos.join(',')})`);
  const two = run(drill('two-people-crossing')).at(-1)!;
  assert.equal(two.people.length, 2);
  assert.ok(two.detections.length > 0);
});

test('F5-03 a route never crosses furniture, and reaches a corner that needs a detour', () => {
  const grid = buildContext(scene, 0.25).grid;
  // From the hallway to the pocket behind the bedroom wardrobe: the bed and the wardrobe are both in the way.
  const route = findPath(grid, [4.6, 4.2], [6.6, 0.3], scene.entries);
  assert.ok(route.length >= 3, `waypoints: ${route.length}`);
  const end = route.at(-1)!;
  assert.ok(Math.hypot(end[0] - 6.6, end[1] - 0.3) < 0.3, `the route ends at its destination, not at ${end.join(',')}`);
  let prev: Point = [4.6, 4.2];
  for (const p of route) {
    const steps = Math.max(1, Math.ceil(Math.hypot(p[0] - prev[0], p[1] - prev[1]) / 0.1));
    for (let k = 1; k <= steps; k++) {
      const x = prev[0] + (p[0] - prev[0]) * (k / steps);
      const y = prev[1] + (p[1] - prev[1]) * (k / steps);
      const kind = grid.kind[Math.floor(y / 0.25) * grid.cols + Math.floor(x / 0.25)];
      assert.ok(kind === CELL_WALK, `route passes through furniture or a wall at ${x.toFixed(2)},${y.toFixed(2)} (kind ${kind})`);
    }
    prev = p;
  }
  // Nobody can walk into a wall: there is no route from outside the home to a point beyond an entry.
  assert.deepEqual(findPath(grid, [0, 0], [-1, -1], scene.entries), []);
});
