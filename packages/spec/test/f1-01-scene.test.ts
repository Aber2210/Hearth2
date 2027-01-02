// Tests for @hearth/spec. File names carry the requirement ids they verify.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DRILLS,
  Scene,
  buildPolygonScene,
  buildScene,
  interiorAreaM2,
  oneBedroomScene,
  polygonAreaM2,
  requirementTemplate,
  twoBedroomScene,
  zoneOfRoom,
  type RoomSpec,
} from '@hearth/spec';

const near = (a: number, b: number, tol = 1e-6) => Math.abs(a - b) < tol;

test('F1-01 buildScene emits each shared wall once and cuts openings out of walls', () => {
  const scene = oneBedroomScene();
  const shared = scene.walls.filter((w) => w.a[0] === 3.6 && w.b[0] === 3.6 && w.a[1] === 0);
  assert.equal(shared.length, 1);
  assert.equal(shared[0]!.b[1], 3.6);
  assert.equal(shared[0]!.material, 'drywall');
  assert.equal(shared[0]!.opening, null);

  const entry = scene.walls.find((w) => w.opening?.id === 'entry');
  assert.ok(entry);
  assert.equal(entry.opening?.kind, 'door');
  assert.equal(entry.opening?.leafMaterial, 'metal');
  assert.equal(entry.material, 'concrete');
  assert.ok(near(entry.a[0], 0.725) && near(entry.b[0], 1.675) && near(entry.a[1], 6.6));

  const ids = scene.walls.flatMap((w) => (w.opening ? [w.opening.id] : []));
  assert.equal(new Set(ids).size, ids.length);
  assert.equal(ids.length, 8);
  assert.ok(scene.walls.length > 20);
  assert.deepEqual(scene.size, [6.9, 6.6]);
});

test('F1-02 a shared wall takes the stronger material (bathroom brick beats drywall)', () => {
  const scene = oneBedroomScene();
  const w = scene.walls.find((x) => x.a[0] === 3.6 && x.b[0] === 3.6 && near(x.a[1], 4.8));
  assert.ok(w);
  assert.equal(w.material, 'tile-brick');
  assert.equal(w.thicknessM, 0.12);
});

test('F1-10 scenes round-trip through JSON; invalid input is rejected', () => {
  for (const scene of [oneBedroomScene(), twoBedroomScene()]) {
    assert.deepEqual(Scene.parse(JSON.parse(JSON.stringify(scene))), scene);
  }
  const bad = Scene.safeParse({ ...oneBedroomScene(), rooms: [] });
  assert.equal(bad.success, false);
});

test('F1-05 the builder refuses openings that do not lie on an edge', () => {
  const rooms: RoomSpec[] = [
    { id: 'a', name: 'A', kind: 'living', rect: [0, 0, 3, 3] },
    { id: 'b', name: 'B', kind: 'bedroom', rect: [3, 0, 3, 3] },
  ];
  assert.throws(
    () => buildScene({ id: 'x', name: 'x', rooms, openings: [{ id: 'd', kind: 'door', rooms: ['a', 'b'], at: 9, widthM: 0.8 }] }),
    /does not lie on its edge/,
  );
  assert.throws(
    () => buildScene({ id: 'x', name: 'x', rooms: [rooms[0]!], openings: [{ id: 'd', kind: 'door', rooms: ['a', 'b'], at: 1, widthM: 0.8 }] }),
    /unknown room/,
  );
  assert.throws(() => buildScene({ id: 'x', name: 'x', rooms: [], openings: [] }), /at least one room/);
});

test('F1-06 privacy zones and F1-07 residents are part of the sample scenes', () => {
  const one = oneBedroomScene();
  assert.deepEqual(one.privacyZones.map((z) => [z.id, z.maxIntrusion]), [['pz-bedroom', 3], ['pz-bathroom', 2]]);
  assert.equal(one.residents.length, 1);
  assert.equal(twoBedroomScene().residents.length, 2);
  assert.equal(zoneOfRoom({ id: 'q', name: 'Q', kind: 'study', rect: [1, 1, 2, 2] }, '书房', 3).polygon.length, 4);
});

test('F1-08 requirement templates differ by profile and merge without duplicates', () => {
  const scene = oneBedroomScene();
  const elderly = requirementTemplate(scene, 'elderly');
  const security = requirementTemplate(scene, 'security');
  const both = requirementTemplate(scene, 'both');
  assert.ok(elderly.some((r) => r.capability === 'breathing'));
  assert.ok(!security.some((r) => r.capability === 'breathing'));
  assert.ok(!elderly.some((r) => r.capability === 'identification'));
  assert.ok(security.some((r) => r.capability === 'identification'));
  const ids = both.map((r) => r.id);
  assert.equal(new Set(ids).size, ids.length);
  assert.deepEqual(scene.requirements, both);
});

test('F14-01 drills are valid and their segments fit the duration', () => {
  assert.equal(DRILLS.length, 8);
  for (const { scenario } of DRILLS) {
    for (const actor of scenario.actors) {
      const total = actor.segments.reduce((s, x) => s + x.durationS, 0);
      assert.ok(total <= scenario.durationS, `${scenario.id}/${actor.id}: ${total} > ${scenario.durationS}`);
    }
  }
  assert.deepEqual(DRILLS.map((d) => d.expectAlert), [
    'fall', 'apnea', 'intrusion', 'none', 'in-bed-too-long', 'toilet-timeout', 'night-out-of-bed', 'immobility',
  ]);
});

test('F1-01 polygon rooms carry area and explicit walls/openings; provenance round-trips', () => {
  const scene = buildPolygonScene({
    id: 'l-shape',
    name: 'L 形示例',
    rooms: [{
      id: 'living', name: '客厅', kind: 'living',
      polygon: [[0, 0], [4, 0], [4, 2], [6, 2], [6, 6], [0, 6]],
    }],
    walls: [
      { id: 'w0', a: [0, 0], b: [4, 0], material: 'concrete' },
      { id: 'w1', a: [4, 0], b: [4, 2], material: 'concrete' },
      { id: 'w2', a: [4, 2], b: [6, 2], material: 'concrete', opening: { id: 'win', kind: 'window', from: 0.25, to: 0.75 } },
      { id: 'w3', a: [6, 2], b: [6, 6], material: 'concrete' },
      { id: 'w4', a: [6, 6], b: [0, 6], material: 'concrete', opening: { id: 'entry', kind: 'door', from: 0.1, to: 0.25, leafMaterial: 'metal' } },
      { id: 'w5', a: [0, 6], b: [0, 0], material: 'concrete' },
    ],
    entries: [[0.9, 6]],
    provenance: { 'room.living.polygon': { source: 'user', confidence: 0.9 } },
  });
  assert.equal(polygonAreaM2(scene.rooms[0]!.polygon), 32);
  assert.equal(interiorAreaM2(scene), 32);
  assert.deepEqual(scene.size, [6, 6]);
  assert.equal(scene.floor, 0);
  assert.equal(scene.walls.length, 6);
  const win = scene.walls.find((w) => w.opening?.id === 'win');
  assert.ok(win?.opening);
  assert.equal(win.opening.kind, 'window');
  assert.equal(win.opening.state, 'closed');
  assert.equal(win.opening.sillM, 0.9);
  assert.equal(scene.provenance['room.living.polygon']?.source, 'user');
  assert.deepEqual(Scene.parse(JSON.parse(JSON.stringify(scene))), scene);
  assert.equal(Scene.safeParse({ ...scene, provenance: { x: { source: 'user', confidence: 2 } } }).success, false);
  assert.equal(oneBedroomScene().provenance && typeof oneBedroomScene().provenance === 'object', true);
});

test('F1-01 polygon builder rejects degenerate rooms, walls and openings', () => {
  const room = { id: 'r', name: 'R', kind: 'living' as const, polygon: [[0, 0], [2, 0], [2, 2], [0, 2]] as [number, number][] };
  assert.throws(() => buildPolygonScene({ id: 'x', name: 'x', rooms: [room], walls: [] }), /at least one wall/);
  assert.throws(() => buildPolygonScene({
    id: 'x', name: 'x', rooms: [room],
    walls: [{ a: [0, 0], b: [0, 0], material: 'concrete' }],
  }), /zero length/);
  assert.throws(() => buildPolygonScene({
    id: 'x', name: 'x', rooms: [room],
    walls: [{ a: [0, 0], b: [2, 0], material: 'concrete', opening: { id: 'd', kind: 'door', from: 0.8, to: 0.2 } }],
  }), /0 <= from < to <= 1/);
});
