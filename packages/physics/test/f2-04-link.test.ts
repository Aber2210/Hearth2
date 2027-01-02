// Tests for @hearth/physics: the link models must reproduce everyday physical intuition.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getTech, type TechType } from '@hearth/catalog';
import {
  Scene, buildScene, makePlacement, oneBedroomScene,
  type Furniture, type Interference, type Placement, type Point, type Scene as SceneType, type RoomSpec,
} from '@hearth/spec';
import {
  buildContext, evaluateLink, levelMap, privacyExposure, sensorField, zoneCells,
  CELL_BLOCKED, CELL_REST, CELL_WALK, type PhysicsContext, type Target,
} from '@hearth/physics';

function must(id: string): TechType {
  const t = getTech(id);
  assert.ok(t, `catalog has no "${id}"`);
  return t;
}

/** A test home: the given rooms, plus whatever furniture and noise a test needs. */
function home(rooms: RoomSpec[], furniture: Furniture[] = [], interference: Interference[] = []): SceneType {
  const base = buildScene({ id: 'test', name: 'test', rooms, openings: [], furniture });
  return Scene.parse({ ...base, interference });
}

const oneRoom: RoomSpec[] = [{ id: 'r', name: '房间', kind: 'living', rect: [0, 0, 6, 4] }];
const twoRooms: RoomSpec[] = [
  { id: 'a', name: 'A', kind: 'living', rect: [0, 0, 4, 4] },
  { id: 'b', name: 'B', kind: 'bedroom', rect: [4, 0, 4, 4] },
];

const at = (x: number, y: number, h = 1): Target => ({ x, y, h });
const q = (ctx: PhysicsContext, id: string, sensor: Placement, target: Target, partner?: Point) =>
  evaluateLink(ctx, sensor, must(id), target, partner).q;

test('F1-01 the grid knows where a person can be: floor, furniture tops, blocked, rooms', () => {
  const ctx = buildContext(oneBedroomScene(), 0.25);
  const counts = { walk: 0, rest: 0, blocked: 0, void: 0 };
  for (const k of ctx.grid.kind) {
    if (k === CELL_WALK) counts.walk++;
    else if (k === CELL_REST) counts.rest++;
    else if (k === CELL_BLOCKED) counts.blocked++;
    else counts.void++;
  }
  assert.ok(counts.walk > 500, `walkable cells ${counts.walk}`);
  assert.ok(counts.rest > 20, `rest cells (bed, sofa) ${counts.rest}`);
  assert.ok(counts.blocked > 20, `blocked cells ${counts.blocked}`);
  assert.ok(counts.void > 0, 'outside the home is void');
  assert.equal(zoneCells(ctx.grid, ctx.scene, 'any').length, counts.walk + counts.rest);
  const living = zoneCells(ctx.grid, ctx.scene, 'living').length;
  const bedroom = zoneCells(ctx.grid, ctx.scene, 'bedroom').length;
  assert.ok(living > 200 && bedroom > 100, `living ${living}, bedroom ${bedroom}`);
  assert.ok(living + bedroom < zoneCells(ctx.grid, ctx.scene, 'any').length, 'two of five rooms cannot cover the home');
});

test('F2-04 a wall-mounted mmWave radar sees its own room but has a blind spot right under itself', () => {
  const ctx = buildContext(oneBedroomScene());
  const radar = makePlacement({
    id: 's', techId: 'mmwave-fmcw', mount: 'wall', pos: [0.12, 1.2], heightM: 2.3, yawDeg: 0, tiltDeg: 40,
  });
  assert.ok(q(ctx, 'mmwave-fmcw', radar, at(2.0, 2.5)) > 0.7, 'in the beam, same room');
  assert.equal(q(ctx, 'mmwave-fmcw', radar, at(0.4, 1.2, 0.2)), 0, 'blind spot directly below the sensor');
  assert.ok(q(ctx, 'mmwave-fmcw', radar, at(1.5, 1.2, 0.2)) > 0.5, 'someone lying on the floor further out is seen');
});

test('F1-02 one drywall ends a 60 GHz link, while UWB at 1.5 GHz goes through the same wall', () => {
  const radar = makePlacement({ id: 's', techId: 'mmwave-fmcw', mount: 'wall', pos: [0.12, 2.0], heightM: 2.3, yawDeg: 0, tiltDeg: 25 });
  const nextDoor = at(5.0, 2.0);
  assert.ok(q(buildContext(home([oneRoom[0]!, { ...oneRoom[0]!, rect: [0, 0, 8, 4] }])), 'mmwave-fmcw', radar, nextDoor) > 0.8, 'no wall in between');
  assert.equal(q(buildContext(home(twoRooms)), 'mmwave-fmcw', radar, nextDoor), 0, 'a drywall costs 11 dB at 60 GHz against a 10 dB budget');
  const uwb = makePlacement({ ...radar, id: 'u', techId: 'uwb-radar', tiltDeg: 30 });
  const through = evaluateLink(buildContext(home(twoRooms)), uwb, must('uwb-radar'), nextDoor);
  assert.ok(through.wallsDb < 3, `UWB loses only a couple of dB through drywall (got ${through.wallsDb.toFixed(1)} dB)`);
  assert.ok(through.q > 0.6, `and the link survives (q = ${through.q.toFixed(2)})`);
});

test('F1-03 furniture blocks a camera outright but only taxes a radio link', () => {
  const wardrobe: Furniture = {
    id: 'w', name: '衣柜', kind: 'wardrobe', rect: [3, 0.5, 0.6, 3.0], heightM: 2.2, lieOn: false, rfDensity: 'high', color: '#000000',
  };
  const ctx = buildContext(home(oneRoom, [wardrobe]));
  const camera = makePlacement({ id: 'c', techId: 'rgb-camera', mount: 'wall', pos: [0.3, 2.0], heightM: 1.6, yawDeg: 0, tiltDeg: 10 });
  const hidden = q(ctx, 'rgb-camera', camera, at(4.5, 2.0));
  assert.ok(hidden < 0.2, `a full wardrobe hides the person from the camera (q = ${hidden})`);
  const beside = makePlacement({ ...camera, pos: [0.3, 0.2] });
  assert.ok(q(ctx, 'rgb-camera', beside, at(4.5, 0.2)) > 0.8, 'same camera with a clear path');
  const radio = makePlacement({ ...camera, id: 'd', techId: 'microwave-doppler' });
  assert.ok(q(ctx, 'microwave-doppler', radio, at(4.5, 2.0)) > hidden, 'radio gets through, weakened');
});

test('F1-02 an open doorway passes a thermal camera; a closed wooden door does not', () => {
  const ctx = buildContext(oneBedroomScene());
  const throughOpenDoor = makePlacement({
    id: 't', techId: 'thermal-ir', mount: 'wall', pos: [5.2, 4.7], heightM: 2.2, yawDeg: -90, tiltDeg: 35,
  });
  assert.ok(q(ctx, 'thermal-ir', throughOpenDoor, at(5.2, 3.0)) > 0.8, 'through the open bedroom door');
  const atClosedDoor = makePlacement({ ...throughOpenDoor, pos: [4.35, 4.7], yawDeg: 90 });
  assert.equal(q(ctx, 'thermal-ir', atClosedDoor, at(4.35, 5.4)), 0, 'the bathroom door is closed');
  const besideDoor = makePlacement({ ...throughOpenDoor, pos: [5.2, 4.7], yawDeg: 90 });
  assert.equal(q(ctx, 'thermal-ir', besideDoor, at(5.2, 5.4)), 0, 'the kitchen wall next to the doorway');
});

test('F1-06 a privacy zone is a hard mask for sensors that intrude beyond its ceiling', () => {
  const ctx = buildContext(oneBedroomScene());
  const spot = makePlacement({
    id: 'x', techId: 'rgb-camera', mount: 'wall', pos: [5.2, 4.7], heightM: 2.2, yawDeg: -90, tiltDeg: 35,
  });
  const inBedroom = at(5.2, 3.0);
  assert.equal(q(ctx, 'rgb-camera', spot, inBedroom), 0, 'camera (intrusion 5) is masked in the bedroom (ceiling 3)');
  assert.ok(q(ctx, 'thermal-ir', spot, inBedroom) > 0.8, 'thermal camera (intrusion 2) is allowed');
  assert.ok(q(ctx, 'mmwave-fmcw', spot, inBedroom) > 0.5, 'mmWave radar (intrusion 3) is allowed');
  assert.ok(q(ctx, 'rgb-camera', spot, at(5.2, 3.75)) > 0.5, 'the hallway itself is not private');
});

test('F1-06 exposure names the zones a sensor could see into, which the mask alone would keep invisible', () => {
  const scene = oneBedroomScene();
  const ctx = buildContext(scene, 0.5);
  const facingBedroom = { mount: 'wall' as const, pos: [5.2, 4.7] as Point, heightM: 2.2, yawDeg: -90, tiltDeg: 35 };
  const camera = makePlacement({ id: 'c', techId: 'rgb-camera', ...facingBedroom });
  assert.deepEqual(privacyExposure(ctx, camera, must('rgb-camera')), ['pz-bedroom']);
  assert.equal(q(ctx, 'rgb-camera', camera, at(5.2, 3.0)), 0, 'the quality itself stays masked');
  assert.deepEqual(privacyExposure(ctx, makePlacement({ id: 'm', techId: 'mmwave-fmcw', ...facingBedroom }), must('mmwave-fmcw')), [], 'radar (intrusion 3) is within the bedroom ceiling');

  // Radar at the bathroom door: a closed door keeps the beam out, an open one lets it in.
  const radar = makePlacement({ id: 'r', techId: 'mmwave-fmcw', mount: 'wall', pos: [4.35, 4.65], heightM: 2.3, yawDeg: 90, tiltDeg: 35 });
  assert.deepEqual(privacyExposure(ctx, radar, must('mmwave-fmcw')), []);
  const openScene = Scene.parse({
    ...scene,
    walls: scene.walls.map((w) => (w.opening?.id === 'door-bathroom' ? { ...w, opening: { ...w.opening, state: 'open' as const } } : w)),
  });
  assert.deepEqual(privacyExposure(buildContext(openScene, 0.5), radar, must('mmwave-fmcw')), ['pz-bathroom']);
});

test('F2-04 a WiFi sensing link lives on the transmitter–receiver line and fades away from it', () => {
  const ctx = buildContext(oneBedroomScene());
  const router: Point = [3.2, 0.9];
  const node = makePlacement({ id: 'n', techId: 'wifi-csi', mount: 'link-rx', pos: [3.45, 6.4], heightM: 1 });
  assert.ok(q(ctx, 'wifi-csi', node, at(3.3, 3.6), router) > 0.6, 'on the line');
  assert.ok(q(ctx, 'wifi-csi', node, at(2.3, 3.6), router) < 0.3, 'a metre off the line');
  assert.equal(q(ctx, 'wifi-csi', node, at(1.2, 3.6), router), 0, 'far off the line');
  assert.equal(q(ctx, 'wifi-csi', node, at(5.0, 1.5), router), 0, 'another room');
  assert.equal(q(ctx, 'wifi-csi', node, at(3.3, 3.6)), 0, 'a link needs a partner');
});

test('F1-04 a microwave oven degrades a 2.4 GHz sensor more the closer the person is to the oven', () => {
  const oven: Interference = { id: 'o', kind: 'microwave', pos: [3, 2], radiusM: 4, strength: 0.9 };
  const ctx = buildContext(home(oneRoom, [], [oven]));
  const tag = must('ble-aoa');
  const anchor = makePlacement({ id: 'a', techId: 'ble-aoa', mount: 'ceiling', pos: [0.3, 0.3], heightM: 2.4 });
  const nearOven = evaluateLink(ctx, anchor, tag, at(3, 2));
  const farFromOven = evaluateLink(ctx, anchor, tag, at(3, 3.9));
  assert.ok(nearOven.noiseDb > farFromOven.noiseDb + 2, `${nearOven.noiseDb} vs ${farFromOven.noiseDb}`);
  assert.ok(nearOven.q < farFromOven.q, 'noise outweighs the slightly longer range');
});

test('F1-08 PIR notices someone moving but never someone still; mmWave does both', () => {
  const ctx = buildContext(oneBedroomScene());
  const spot = { mount: 'wall' as const, pos: [0.12, 3.0] as Point, heightM: 2.3, yawDeg: 0, tiltDeg: 40 };
  const pirField = sensorField(ctx, makePlacement({ id: 'p', techId: 'pir', ...spot }), must('pir'));
  const radarField = sensorField(ctx, makePlacement({ id: 'm', techId: 'mmwave-fmcw', ...spot }), must('mmwave-fmcw'));
  const max = (m: Float32Array) => m.reduce((a, b) => Math.max(a, b), 0);
  assert.equal(max(levelMap(pirField, must('pir'), 'presence')), 0, 'a still person is invisible to PIR');
  assert.ok(max(levelMap(pirField, must('pir'), 'intrusion')) > 2, 'a moving person is not');
  assert.ok(max(levelMap(radarField, must('mmwave-fmcw'), 'presence')) > 4, 'radar sees a still person at close to full level');
});

test('F2-04 a dozen sensors over the full 0.25 m grid settle in well under a second', () => {
  const ctx = buildContext(oneBedroomScene(), 0.25);
  const ids = ['mmwave-fmcw', 'thermal-ir', 'rgb-camera', 'tof-depth', 'wifi-csi', 'microwave-doppler', 'pir', 'lidar', 'ble-aoa', 'seismic', 'pressure-floor', 'bed-sensor'];
  const sensors = ids.map((id, i) =>
    makePlacement({ id: `s${i}`, techId: id, mount: 'wall', pos: [0.12, 1.2 + i * 0.3], heightM: 2.3, tiltDeg: 40, region: [3.9, 0.7, 1.6, 1.6] }),
  );
  const started = performance.now();
  for (const s of sensors) sensorField(ctx, s, must(s.techId), [3.2, 0.9]);
  const elapsed = performance.now() - started;
  assert.ok(elapsed < 1000, `took ${elapsed.toFixed(0)} ms`);
});
