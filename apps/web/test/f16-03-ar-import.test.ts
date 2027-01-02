// F16-03 native AR export import bridge: RoomPlan/ARCore-shaped JSON fixtures become Scenes with ar-measure provenance.
import assert from 'node:assert/strict';
import test from 'node:test';
import { interiorAreaM2, Scene } from '@hearth/spec';
import { importArScan, importArScanJson } from '../src/capture/arImport.ts';

type XY = [number, number];

/** Column-major 4x4 surface transform (x width axis in the floor x/z plane, translation at indices 12/14). */
const transform = (cx: number, cz: number, ux = 1, uz = 0): number[] => [
  ux, 0, uz, 0,
  0, 1, 0, 0,
  -uz, 0, ux, 0,
  cx, 100, cz, 1,
];

const surfaceWall = (id: string, a: XY, b: XY): { id: string; transform: number[]; dimensions: number[] } => {
  const dx = b[0] - a[0];
  const dz = b[1] - a[1];
  const length = Math.hypot(dx, dz);
  return {
    id,
    transform: transform((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, dx / length, dz / length),
    dimensions: [length, 270, 10],
  };
};

const roomplanCm = () => ({
  format: 'roomplan',
  schemaVersion: 1,
  unit: 'cm',
  rooms: [
    { id: 'living', name: '客厅', kind: 'living', polygon: [[0, 0], [400, 0], [400, 300], [0, 300]] },
    { id: 'bedroom', name: '主卧', polygon: [[400, 0], [700, 0], [700, 300], [400, 300]] },
  ],
  walls: [
    surfaceWall('w-top-left', [0, 0], [400, 0]),
    surfaceWall('w-shared', [400, 0], [400, 300]),
    surfaceWall('w-bottom-left', [400, 300], [0, 300]),
    surfaceWall('w-left', [0, 300], [0, 0]),
    surfaceWall('w-top-right', [400, 0], [700, 0]),
    surfaceWall('w-right', [700, 0], [700, 300]),
    surfaceWall('w-bottom-right', [700, 300], [400, 300]),
  ],
  doors: [{ id: 'door-entry', transform: transform(400, 150, 1, 0), dimensions: [90, 210, 10] }],
  windows: [{ id: 'window-north', transform: transform(200, 0, 1, 0), dimensions: [150, 120, 10] }],
  objects: [{ category: 'bed' }],
});

const arcoreScene = () => ({
  format: 'arcore',
  schemaVersion: 1,
  unit: 'm',
  rooms: [{ id: 'living', name: '客厅', polygon: [[0, 0], [5, 0], [5, 3], [3, 3], [3, 5], [0, 5]] }],
  walls: [
    { id: 'w-south', from: [0, 0], to: [5, 0], heightM: 2.6, thicknessM: 0.12 },
    { id: 'w-east', from: [5, 0], to: [5, 3], heightM: 2.6, thicknessM: 0.12 },
    { id: 'w-notch-h', from: [5, 3], to: [3, 3], heightM: 2.6, thicknessM: 0.12 },
    { id: 'w-notch-v', from: [3, 3], to: [3, 5], heightM: 2.6, thicknessM: 0.12 },
    { id: 'w-north', from: [3, 5], to: [0, 5], heightM: 2.6, thicknessM: 0.12 },
    { id: 'w-west', from: [0, 5], to: [0, 0], heightM: 2.6, thicknessM: 0.12 },
  ],
  doors: [
    { id: 'd-main', pos: [4, 0], widthM: 0.9 },
    { id: 'd-overlap', pos: [3.7, 0], widthM: 0.9 },
    { id: 'd-far', pos: [10, 10], widthM: 0.8 },
  ],
  windows: [{ id: 'w-left', pos: [0, 3], widthM: 1.2 }],
  entries: [[0, 5]],
  objects: [{ category: 'sofa' }, { category: 'table' }],
});

test('F16-03 a RoomPlan cm export becomes a valid Scene with scaled walls, snapped openings and ar-measure provenance', () => {
  const result = importArScan(roomplanCm(), { consent: true, id: 'roomplan-home', name: 'RoomPlan 样板间', profile: 'security' });
  assert.equal(result.source, 'roomplan');
  assert.equal(result.roomCount, 2);
  assert.equal(result.wallCount, 11, 'two of seven walls split around their opening');
  assert.equal(result.openingCount, 2);
  assert.ok(result.warnings.some((w) => w.includes('忽略 1 个 AR 物体')));
  const scene = Scene.parse(result.scene);
  assert.equal(scene.id, 'roomplan-home');
  assert.equal(scene.name, 'RoomPlan 样板间');
  assert.deepEqual(scene.rooms.map((room) => room.kind), ['living', 'bedroom'], 'name hint infers the bedroom kind');
  assert.ok(Math.abs(interiorAreaM2(scene) - 21) < 1e-6, `area ${interiorAreaM2(scene)}`);
  assert.deepEqual(scene.size.map((v) => Math.round(v * 100) / 100), [7, 3]);
  assert.ok(scene.requirements.length > 0);
  assert.equal(scene.privacyZones.length, 1, 'bedroom gets a default privacy zone');
  assert.equal(scene.privacyZones[0]?.maxIntrusion, 3);
  assert.equal(scene.provenance['room.living.polygon']?.source, 'ar-measure');
  assert.equal(scene.provenance['room.living.polygon']?.confidence, 0.7);
  assert.equal(scene.provenance['scene.walls']?.source, 'ar-measure');
  const doorWall = scene.walls.find((wall) => wall.opening?.kind === 'door');
  const windowWall = scene.walls.find((wall) => wall.opening?.kind === 'window');
  assert.ok(doorWall?.opening && windowWall?.opening);
  assert.equal(doorWall.opening.id, 'door-entry');
  assert.equal(windowWall.opening.id, 'window-north');
  assert.equal(doorWall.opening.from, 0);
  assert.equal(doorWall.opening.to, 1);
  assert.ok(Math.abs(doorWall.a[0] - 4) < 1e-6 && Math.abs(doorWall.b[0] - 4) < 1e-6);
  assert.deepEqual([doorWall.a[1], doorWall.b[1]].map((v) => Math.round(v * 100) / 100), [1.05, 1.95]);
  assert.deepEqual([windowWall.a[0], windowWall.b[0]].map((v) => Math.round(v * 100) / 100), [1.25, 2.75]);
  assert.ok(scene.walls.every((wall) => Math.abs(wall.heightM - 2.7) < 1e-6 && Math.abs(wall.thicknessM - 0.1) < 1e-6));
  assert.equal(importArScanJson(JSON.stringify(roomplanCm()), { consent: true }).roomCount, 2);
});

test('F16-03 an ARCore export dedupes/snaps openings, warns on unmatched or overlapping doors and keeps privacy defaults', () => {
  const result = importArScan(arcoreScene(), { consent: true });
  assert.equal(result.source, 'arcore');
  assert.equal(result.roomCount, 1);
  assert.equal(result.wallCount, 10, 'two of six walls split around an opening');
  assert.equal(result.openingCount, 2);
  assert.equal(result.scene.id, 'ar-arcore');
  assert.equal(result.scene.name, 'AR 导入（ARCore）');
  assert.equal(result.scene.rooms[0]?.kind, 'living');
  assert.ok(Math.abs(interiorAreaM2(result.scene) - 21) < 1e-6);
  assert.deepEqual(result.scene.entries, [[0, 5]]);
  assert.equal(result.scene.privacyZones.length, 0);
  assert.ok(result.scene.requirements.length > 0);
  assert.ok(Math.abs((result.scene.walls[0]?.heightM ?? 0) - 2.6) < 1e-6);
  assert.ok(Math.abs((result.scene.walls[0]?.thicknessM ?? 0) - 0.12) < 1e-6);
  assert.ok(result.warnings.some((w) => w.includes('d-far') && w.includes('未匹配到墙体')));
  assert.ok(result.warnings.some((w) => w.includes('重叠')), 'overlapping doors on one wall collapse to one');
  assert.ok(result.warnings.some((w) => w.includes('忽略 2 个 AR 物体')));
  assert.ok(result.scene.walls.some((wall) => wall.opening?.kind === 'door'));
  assert.ok(result.scene.walls.some((wall) => wall.opening?.kind === 'window'));
  assert.equal(result.scene.provenance['room.living.polygon']?.source, 'ar-measure');
  assert.equal(result.scene.provenance['scene.openings']?.confidence, 0.7);
});

test('F16-03 the AR importer derives deduped walls from rooms, infers kinds and rejects unsafe or malformed input', () => {
  const derived = importArScan({
    format: 'roomplan',
    schemaVersion: 1,
    unit: 'm',
    rooms: [{ polygon: [[0, 0], [4, 0], [4, 3], [0, 3]], name: '主卧' }],
  }, { consent: true });
  assert.equal(derived.roomCount, 1);
  assert.equal(derived.wallCount, 4);
  assert.equal(derived.openingCount, 0);
  assert.equal(derived.scene.rooms[0]?.kind, 'bedroom');
  assert.equal(derived.scene.privacyZones[0]?.maxIntrusion, 3);
  assert.deepEqual(derived.warnings, []);

  assert.throws(() => importArScan(roomplanCm(), { consent: false }), /需要先确认本地处理/);
  assert.throws(() => importArScan({ ...roomplanCm(), format: 'lidar' }, { consent: true }), /格式不受支持/);
  assert.throws(() => importArScan({ ...roomplanCm(), schemaVersion: 2 }, { consent: true }), /版本不受支持/);
  assert.throws(() => importArScan({ ...roomplanCm(), unit: 'km' }, { consent: true }), /单位不受支持/);
  assert.throws(() => importArScan({ ...roomplanCm(), rooms: [] }, { consent: true }), /没有房间数据/);
  assert.throws(() => importArScan({ ...roomplanCm(), rooms: [{ polygon: [[0, 0], [4, 0]] }] }, { consent: true }), /3–64 个顶点/);
  assert.throws(() => importArScan({ ...roomplanCm(), rooms: [{ polygon: [[0, 0], [1, 0], [2, 0]] }] }, { consent: true }), /面积无效/);
  assert.throws(() => importArScan({ ...roomplanCm(), unit: 'm', rooms: [{ polygon: [[0, 0], [4, 0], [4, 3]] }], walls: [{ id: 'bad', transform: [1], dimensions: [1, 1, 1] }] }, { consent: true }), /transform 需要 16 个数字/);
  assert.throws(() => importArScan({
    ...roomplanCm(), unit: 'm', rooms: [{ polygon: [[0, 0], [4, 0], [4, 3]] }],
    walls: [{ id: 'flat', transform: [0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1], dimensions: [100, 270, 10] }],
  }, { consent: true }), /朝向无效/);
  assert.throws(() => importArScan({
    format: 'arcore', schemaVersion: 1, rooms: [{ polygon: [[0, 0], [4, 0], [4, 3]] }],
    walls: [{ from: [0, 0], to: [0, 0] }],
  }, { consent: true }), /墙体 1 长度无效/);
  assert.throws(() => importArScan({ ...roomplanCm(), walls: 'bad' }, { consent: true }), /墙体列表格式无效/);
  assert.throws(() => importArScan({
    format: 'arcore', schemaVersion: 1, rooms: [{ polygon: [[0, 0], [4, 0], [4, 3]] }],
    walls: [{ from: [0, 0], to: [4, 0] }], entries: [[0]],
  }, { consent: true }), /入口 1.*需要 \[x, y\] 坐标/);
  assert.throws(() => importArScanJson('{not json', { consent: true }), /不是合法 JSON/);
});
