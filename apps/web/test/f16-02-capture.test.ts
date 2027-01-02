// F16-02: guided local capture logic — shot lists, frame quality, overlap fingerprint, missing slots and draft.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Scene, interiorAreaM2 } from '@hearth/spec';
import {
  assessFrame, captureStatus, draftSceneFromCapture, frameSignature, overlapRatio, shotListForRoom,
  type CaptureProject, type CapturedShot, type FrameQuality,
} from '../src/capture/guidance.ts';

const flat = (width: number, height: number, value: number): number[] => new Array<number>(width * height).fill(value);
const checker = (width: number, height: number): number[] =>
  Array.from({ length: width * height }, (_, index) => ((Math.floor(index / width) + (index % width)) % 2 === 0 ? 0 : 255));

test('F16-02 each room gets 8–12 unique key views including corners, walls, openings and furniture', () => {
  const plain = shotListForRoom();
  assert.equal(plain.length, 9);
  assert.equal(plain[0]?.id, 'overview');
  assert.equal(plain.filter((slot) => slot.kind === 'corner').length, 4);
  assert.equal(plain.filter((slot) => slot.kind === 'wall').length, 4);
  assert.equal(new Set(plain.map((slot) => slot.id)).size, plain.length);
  const rich = shotListForRoom({ doors: 2, windows: 1, furniture: true });
  assert.equal(rich.length, 12);
  assert.ok(rich.some((slot) => slot.kind === 'opening' && slot.label.includes('门')));
  assert.ok(rich.some((slot) => slot.kind === 'opening' && slot.label.includes('窗')));
  assert.ok(rich.some((slot) => slot.kind === 'furniture' && slot.label.includes('家具')));
  for (let doors = 0; doors <= 5; doors++) {
    for (let windows = 0; windows <= 3; windows++) {
      for (const furniture of [false, true]) {
        const slots = shotListForRoom({ doors, windows, furniture });
        assert.ok(slots.length >= 8 && slots.length <= 12, `doors=${doors} windows=${windows} furniture=${furniture} -> ${slots.length}`);
        assert.equal(new Set(slots.map((slot) => slot.id)).size, slots.length);
        assert.ok(slots.every((slot) => slot.label.length > 0 && slot.hint.length > 0));
      }
    }
  }
});

test('F16-02 frame quality flags dark, bright and blurry frames and accepts a sharp frame', () => {
  const dark = assessFrame(flat(16, 16, 20), 16, 16);
  assert.equal(dark.ok, false);
  assert.ok(dark.warnings.some((line) => line.includes('过暗')));
  assert.ok(dark.warnings.some((line) => line.includes('模糊')));
  const bright = assessFrame(flat(16, 16, 240), 16, 16);
  assert.equal(bright.ok, false);
  assert.ok(bright.warnings.some((line) => line.includes('过亮')));
  const blurry = assessFrame(flat(16, 16, 128), 16, 16);
  assert.equal(blurry.ok, false);
  assert.equal(blurry.warnings.length, 1);
  assert.ok(blurry.warnings[0]?.includes('模糊'));
  const sharp = assessFrame(checker(16, 16), 16, 16);
  assert.equal(sharp.ok, true);
  assert.equal(sharp.warnings.length, 0);
  assert.ok(sharp.sharpness > 0.5);
  assert.ok(Math.abs(sharp.meanLuma - 127.5) < 0.1);
  assert.throws(() => assessFrame([0, 0, 0, 0], 1, 4), /2×2/);
  assert.throws(() => assessFrame([0, 0, 0], 2, 2), /长度不足/);
});

test('F16-02 frame fingerprints detect duplicate views and reject mismatched grids', () => {
  const a = frameSignature(checker(17, 15), 17, 15, 8);
  const b = frameSignature(checker(17, 15), 17, 15, 8);
  assert.equal(overlapRatio(a, b), 1);
  const flat0 = frameSignature(flat(17, 15, 0), 17, 15, 8);
  assert.equal(overlapRatio(a, flat0), 0);
  const inverted = frameSignature(checker(17, 15).map((value) => 255 - value), 17, 15, 8);
  assert.equal(overlapRatio(a, inverted), 0);
  const otherFlat = frameSignature(flat(17, 15, 200), 17, 15, 8);
  assert.equal(overlapRatio(flat0, otherFlat), 1, 'two featureless frames look the same');
  const coarse = frameSignature(checker(17, 15), 17, 15, 4);
  assert.throws(() => overlapRatio(a, coarse), /网格不一致/);
  assert.throws(() => frameSignature(checker(17, 15), 17, 15, 1), /整数/);
});

const goodQuality: FrameQuality = {
  width: 64, height: 48, meanLuma: 120, sharpness: 0.2, warnings: [], ok: true,
};
const shot = (slotId: string): CapturedShot => ({ slotId, quality: goodQuality, overlap: 0 });

test('F16-02 capture status reports missing slots, overlap warnings, missing sizes and consent', () => {
  const hint = { doors: 1, windows: 1, furniture: true };
  const allSlots = shotListForRoom(hint);
  const roomShots = allSlots.map((slot) => shot(slot.id));
  const incomplete: CaptureProject = {
    consent: true,
    rooms: [{ name: '客厅', kind: 'living', hint, widthM: 4, depthM: 3.5, shots: roomShots.slice(0, 5) }],
  };
  const status = captureStatus(incomplete);
  assert.equal(status.rooms, 1);
  assert.equal(status.totalSlots, 12);
  assert.equal(status.capturedSlots, 5);
  assert.equal(status.complete, false);
  assert.equal(status.missing.length, 7);
  assert.ok(status.missing.every((item) => item.roomName === '客厅' && item.label.length > 0));
  assert.ok(status.warnings.some((line) => line.includes('缺少已知尺寸')) === false);

  const complete = captureStatus({
    ...incomplete,
    rooms: [{ ...incomplete.rooms[0]!, shots: roomShots }],
  });
  assert.equal(complete.complete, true);
  assert.equal(complete.missing.length, 0);
  assert.equal(complete.capturedSlots, 12);

  const duplicate = captureStatus({
    consent: false,
    rooms: [{
      name: '卧室', kind: 'bedroom', hint: { doors: 0, windows: 0, furniture: false }, shots: [
        { ...shot('overview'), overlap: 0.95 },
        { ...shot('corner-1'), overlap: 0 },
      ],
    }],
  });
  assert.ok(duplicate.warnings.some((line) => line.includes('未同意')));
  assert.ok(duplicate.warnings.some((line) => line.includes('缺少已知尺寸')));
  assert.equal(duplicate.overlapWarnings.length, 1);
  assert.ok(duplicate.overlapWarnings[0]?.includes('overview'));
  assert.equal(duplicate.missing.length, 7);
});

test('F16-02 draft Scene comes from measured/default dimensions with provenance and consent gate', () => {
  const hint = { doors: 1, windows: 0, furniture: false };
  const project: CaptureProject = {
    name: '采集初稿',
    consent: true,
    rooms: [
      { name: '客厅', kind: 'living', hint, widthM: 4, depthM: 3.5, shots: [shot('overview'), shot('corner-1')] },
      { name: '卧室', kind: 'bedroom', shots: [shot('overview')] },
    ],
  };
  const scene = draftSceneFromCapture(project);
  assert.equal(Scene.safeParse(scene).success, true);
  assert.equal(scene.rooms.length, 2);
  assert.equal(scene.name, '采集初稿');
  assert.ok(Math.abs(interiorAreaM2(scene) - 23) < 1e-6, '4×3.5 + default 3×3');
  assert.deepEqual(scene.rooms[0]?.polygon[1], [4, 0]);
  assert.deepEqual(scene.rooms[1]?.polygon[0], [4, 0]);
  assert.equal(scene.provenance['consent.local-capture']?.source, 'user');
  assert.equal(scene.provenance['room.room-1.polygon']?.source, 'calibration');
  assert.equal(scene.provenance['room.room-1.polygon']?.confidence, 0.7);
  assert.equal(scene.provenance['room.room-2.polygon']?.source, 'default');
  assert.ok((scene.provenance['room.room-2.polygon']?.confidence ?? 1) <= 0.3);
  assert.equal(scene.provenance['capture.photos']?.source, 'image-inference');
  assert.ok(scene.provenance['capture.photos']?.note?.includes('no image stored or uploaded'));
  assert.ok((scene.requirements?.length ?? 0) > 0);
  assert.ok(scene.walls.every((wall) => wall.opening === null));

  assert.throws(() => draftSceneFromCapture({ ...project, consent: false }), /未同意/);
  assert.throws(() => draftSceneFromCapture({ consent: true, rooms: [] }), /至少需要.*房间/);
  assert.throws(
    () => draftSceneFromCapture({ consent: true, rooms: [{ name: '坏尺寸', kind: 'other', widthM: 0, depthM: 3, shots: [] }] }),
    /必须大于 0/,
  );
});
