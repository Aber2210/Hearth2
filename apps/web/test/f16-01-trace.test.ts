// F16-01 / F16-04 / F16-09: traced floor-plan underlay -> validated Scene with provenance and consent gate.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Scene, interiorAreaM2 } from '@hearth/spec';
import { draftSceneFromTrace } from '../src/planner/underlay-scene.ts';

const base = {
  consent: true,
  mpp: 0.01,
  rooms: [
    { name: '客厅', kind: 'living' as const, a: { x: 0, y: 0 }, b: { x: 400, y: 300 } },
    { name: '卧室', kind: 'bedroom' as const, a: { x: 700, y: 0 }, b: { x: 400, y: 300 } },
  ],
};

test('F16-01 traced rectangles build a valid Scene with areas, opening auto-pairing and provenance', () => {
  const scene = draftSceneFromTrace({
    ...base,
    exteriorMaterial: 'brick',
    interiorMaterial: 'drywall',
    openings: [
      { kind: 'door', room: 0, side: 'w' },
      { kind: 'door', room: 0, side: 'e' },
      { kind: 'window', room: 1, side: 's', widthM: 1.2 },
    ],
  });
  assert.equal(Scene.safeParse(scene).success, true);
  assert.equal(scene.rooms.length, 2);
  assert.equal(scene.rooms[0]?.name, '客厅');
  assert.equal(scene.rooms[1]?.kind, 'bedroom');
  assert.ok(Math.abs(interiorAreaM2(scene) - 21) < 1e-9);
  assert.equal(scene.provenance['scale.metresPerPixel']?.source, 'calibration');
  assert.equal(scene.provenance['room.room-1.polygon']?.source, 'user');
  assert.equal(scene.provenance['wall.exterior.material']?.source, 'user');
  assert.equal(scene.provenance['consent.local-image']?.source, 'user');
  assert.equal(scene.provenance['opening.opening-1']?.source, 'user');
  assert.ok((scene.requirements?.length ?? 0) > 0, 'default requirement template is applied');
  assert.ok(scene.walls.some((wall) => wall.material === 'brick'));

  const doors = scene.walls.filter((wall) => wall.opening?.kind === 'door');
  assert.equal(doors.length, 2, 'one exterior door and one shared-wall door');
  assert.ok(scene.walls.some((wall) => wall.opening?.kind === 'window'));
  const shared = scene.walls.find((wall) => wall.a[0] === 4 && wall.b[0] === 4 && wall.opening?.kind === 'door');
  assert.ok(shared, 'opening on a side touching another room lands on the shared wall');
});

test('F16-09 trace requires explicit local-image consent and rejects invalid openings', () => {
  assert.throws(() => draftSceneFromTrace({ ...base, consent: false }), /未同意/);
  assert.throws(() => draftSceneFromTrace({ ...base, rooms: [] }), /至少需要描出一个房间/);
  assert.throws(
    () => draftSceneFromTrace({ ...base, openings: [{ kind: 'door', room: 5, side: 'n' }] }),
    /不存在的房间/,
  );
  assert.throws(
    () => draftSceneFromTrace({ ...base, openings: [{ kind: 'door', room: 0, side: 'n', widthM: 0 }] }),
    /洞口 1 宽度必须大于 0/,
  );
  const noOpenings = draftSceneFromTrace({ ...base, rooms: [{ name: '   ', kind: 'other', a: { x: 10, y: 10 }, b: { x: 110, y: 60 } }] });
  assert.equal(noOpenings.rooms[0]?.name, '房间 1');
  assert.ok(Math.abs(interiorAreaM2(noOpenings) - 0.5) < 1e-9);
});
