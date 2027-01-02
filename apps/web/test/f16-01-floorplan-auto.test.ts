// F16-01 / F16-09: local floor-plan raster auto-draft (rooms, wall snapping, door-gap candidates) and
// provenance through draftSceneFromTrace. Pure pixel fixtures; no network, no real photos.
import assert from 'node:assert/strict';
import test from 'node:test';
import { Scene, interiorAreaM2 } from '@hearth/spec';
import { detectFloorplanDraft } from '../src/planner/floorplan-auto.ts';
import { draftSceneFromTrace } from '../src/planner/underlay-scene.ts';

interface Canvas { width: number; height: number; data: Uint8ClampedArray }

const canvas = (width: number, height: number, value = 255): Canvas => {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let offset = 0; offset < data.length; offset += 4) {
    data[offset] = value;
    data[offset + 1] = value;
    data[offset + 2] = value;
    data[offset + 3] = 255;
  }
  return { width, height, data };
};

const paint = (target: Canvas, x: number, y: number, w: number, h: number, value = 0): void => {
  for (let py = Math.max(0, y); py < Math.min(target.height, y + h); py++) {
    for (let px = Math.max(0, x); px < Math.min(target.width, x + w); px++) {
      const offset = (py * target.width + px) * 4;
      target.data[offset] = value;
      target.data[offset + 1] = value;
      target.data[offset + 2] = value;
      target.data[offset + 3] = 255;
    }
  }
};

/** 120×90 synthetic plan: two rooms stacked on the right (inner wall + door gap), one tall room left. */
const floorplan = (): Canvas => {
  const c = canvas(120, 90);
  paint(c, 5, 5, 110, 2);
  paint(c, 5, 83, 110, 2);
  paint(c, 5, 5, 2, 80);
  paint(c, 113, 5, 2, 80);
  paint(c, 59, 5, 2, 33);
  paint(c, 59, 44, 2, 41);
  paint(c, 61, 44, 34, 2);
  paint(c, 101, 44, 12, 2);
  return c;
};

test('F16-01 raster auto-draft finds rectangular rooms, wall-snapped edges and door-gap candidates', () => {
  const draft = detectFloorplanDraft(floorplan());
  assert.equal(draft.width, 120);
  assert.equal(draft.height, 90);
  assert.ok(draft.inkRatio > 0.005 && draft.inkRatio < 0.5);
  assert.deepEqual(draft.rooms.map((room) => ({ x: room.x, y: room.y, w: room.w, h: room.h, fill: room.fill })), [
    { x: 6, y: 6, w: 54, h: 78, fill: 1 },
    { x: 60, y: 6, w: 54, h: 39, fill: 1 },
    { x: 60, y: 45, w: 54, h: 39, fill: 1 },
  ]);
  assert.equal(draft.openings.length, 2);
  const horizontal = draft.openings.find((opening) => opening.side === 's');
  const vertical = draft.openings.find((opening) => opening.side === 'w');
  assert.ok(horizontal && vertical);
  assert.equal(horizontal.roomIndex, 1);
  assert.equal(horizontal.kind, 'door');
  assert.equal(horizontal.widthPx, 6);
  assert.ok(Math.abs(horizontal.atFraction - (98 - 60) / 54) < 0.002);
  assert.deepEqual([horizontal.x, horizontal.y], [98, 45]);
  assert.equal(vertical.roomIndex, 1);
  assert.equal(vertical.widthPx, 6);
  assert.ok(Math.abs(vertical.atFraction - (41 - 6) / 39) < 0.002);
  assert.deepEqual([vertical.x, vertical.y], [60, 41]);
  assert.deepEqual(draft.warnings, []);
});

test('F16-01 auto rooms become a valid Scene with low-confidence image-inference provenance', () => {
  const draft = detectFloorplanDraft(floorplan());
  const mpp = 0.05;
  const scene = draftSceneFromTrace({
    consent: true,
    mpp,
    rooms: draft.rooms.map((room, index) => ({
      name: `自动房间 ${index + 1}`,
      kind: 'living' as const,
      a: { x: room.x, y: room.y },
      b: { x: room.x + room.w, y: room.y + room.h },
      source: 'image-inference' as const,
    })),
    openings: draft.openings.map((opening) => ({
      kind: opening.kind,
      room: opening.roomIndex,
      side: opening.side,
      atFraction: opening.atFraction,
      widthM: Math.round(opening.widthPx * mpp * 1000) / 1000,
      source: 'image-inference' as const,
    })),
    exteriorMaterial: 'brick',
    interiorMaterial: 'drywall',
  });
  assert.equal(Scene.safeParse(scene).success, true);
  assert.equal(scene.rooms.length, 3);
  assert.ok(Math.abs(interiorAreaM2(scene) - 21.06) < 1e-9);
  assert.equal(scene.provenance['room.room-1.polygon']?.source, 'image-inference');
  assert.equal(scene.provenance['room.room-1.polygon']?.confidence, 0.35);
  assert.equal(scene.provenance['opening.opening-1']?.source, 'image-inference');
  const doors = scene.walls.filter((wall) => wall.opening?.kind === 'door');
  assert.equal(doors.length, 2);
  const verticalDoor = doors.find((wall) => wall.a[0] === wall.b[0]);
  const horizontalDoor = doors.find((wall) => wall.a[1] === wall.b[1]);
  assert.ok(verticalDoor && horizontalDoor, 'one door on the shared vertical wall, one on the shared horizontal wall');
  assert.equal(verticalDoor.a[0], 3);
  assert.equal(horizontalDoor.a[1], 2.25);
});

test('F16-01 auto-draft ignores blank/irregular images, honors options and validates input', () => {
  const blank = detectFloorplanDraft(canvas(80, 60));
  assert.equal(blank.rooms.length, 0);
  assert.equal(blank.openings.length, 0);
  assert.ok(blank.warnings.some((line) => line.includes('线条过少')));
  assert.ok(blank.warnings.some((line) => line.includes('未识别到封闭矩形房间')));

  const dark = detectFloorplanDraft(canvas(40, 40, 10));
  assert.equal(dark.rooms.length, 0);
  assert.ok(dark.warnings.some((line) => line.includes('过暗')));

  const lshape = canvas(80, 80);
  paint(lshape, 4, 4, 72, 2);
  paint(lshape, 4, 74, 72, 2);
  paint(lshape, 4, 4, 2, 72);
  paint(lshape, 74, 4, 2, 72);
  paint(lshape, 30, 6, 20, 45);
  const irregular = detectFloorplanDraft(lshape);
  assert.equal(irregular.rooms.length, 0);
  assert.ok(irregular.warnings.some((line) => line.includes('非矩形')));

  const plan = floorplan();
  const largest = detectFloorplanDraft(plan, { maxRooms: 1 });
  assert.equal(largest.rooms.length, 1);
  assert.deepEqual([largest.rooms[0]?.x, largest.rooms[0]?.y, largest.rooms[0]?.w, largest.rooms[0]?.h], [6, 6, 54, 78]);
  assert.ok(largest.warnings.some((line) => line.includes('仅保留面积最大的 1 个')));

  const bigRoomsOnly = detectFloorplanDraft(plan, { minRoomAreaRatio: 0.3 });
  assert.equal(bigRoomsOnly.rooms.length, 1);
  assert.equal(bigRoomsOnly.rooms[0]?.areaPx, 3952);

  const noOpeningBridge = detectFloorplanDraft(plan, { maxGapPx: 2 });
  assert.equal(noOpeningBridge.openings.length, 0);
  assert.notEqual(noOpeningBridge.rooms.length, 3, 'unbridged wall gaps merge or de-rectangularize components');

  assert.throws(() => detectFloorplanDraft({ width: 8, height: 8, data: new Uint8ClampedArray(8 * 8 * 4) }), /16×16/);
  assert.throws(() => detectFloorplanDraft({ width: 16, height: 16, data: new Uint8ClampedArray(10) }), /长度不足/);
});
