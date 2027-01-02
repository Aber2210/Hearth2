// F16-01: underlay calibration math used by the local 2D correction editor (pure; no DOM).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  metresPerPixel, pixelToScene, rectFromCornersPx, rectToPixel, sceneToPixel, transformFor, worldToCanvas,
} from '../src/planner/underlay.ts';

test('F16-01 two-point calibration converts pixels to metres and back', () => {
  const mpp = metresPerPixel({ x: 100, y: 100 }, { x: 300, y: 100 }, 1.0);
  assert.equal(mpp, 0.005);
  assert.deepEqual(pixelToScene({ x: 300, y: 200 }, mpp), [1.5, 1]);
  const px = sceneToPixel([1.5, 1], mpp);
  assert.ok(Math.abs(px.x - 300) < 1e-9 && Math.abs(px.y - 200) < 1e-9);
  assert.throws(() => metresPerPixel({ x: 1, y: 1 }, { x: 1, y: 1 }, 1), /不能重合/);
  assert.throws(() => metresPerPixel({ x: 0, y: 0 }, { x: 10, y: 0 }, 0), /大于 0/);
});

test('F16-01 traced pixel corners become normalized scene rectangles with origin offset', () => {
  const mpp = 0.01;
  const origin = { x: 50, y: 40 };
  assert.deepEqual(rectFromCornersPx({ x: 250, y: 240 }, { x: 50, y: 40 }, mpp, origin), [0, 0, 2, 2]);
  assert.deepEqual(rectFromCornersPx({ x: 150, y: 90 }, { x: 250, y: 140 }, mpp, origin), [1, 0.5, 1, 0.5]);
  const back = rectToPixel([1, 0.5, 1, 0.5], mpp, origin);
  assert.deepEqual({ x: back.x, y: back.y, w: Math.round(back.w), h: Math.round(back.h) }, { x: 150, y: 90, w: 100, h: 50 });
  assert.throws(() => rectFromCornersPx({ x: 10, y: 10 }, { x: 10, y: 20 }, mpp), /面积必须大于 0/);
});

test('F16-01 underlay transform maps metres to canvas pixels consistently', () => {
  const t = transformFor(0.01, { x: 50, y: 40 });
  assert.equal(t.pixelsPerMetre, 100);
  assert.deepEqual(worldToCanvas([1, 0.5], t), { x: 150, y: 90 });
  assert.deepEqual(pixelToScene({ x: 150, y: 90 }, 0.01, { x: 50, y: 40 }), [1, 0.5]);
  assert.throws(() => transformFor(0), /比例必须大于 0/);
});
