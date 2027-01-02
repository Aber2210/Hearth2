// F3-09 planner adaptive placement picking (WU-205): pure canvas geometry picks the nearest placement within
// a finger's width, shared by regular and adaptive plans.
import assert from 'node:assert/strict';
import test from 'node:test';
import type { Adaptive3DResult } from '@hearth/planner';
import { Plan, makePlacement, oneBedroomScene, type Scene } from '@hearth/spec';
import { adaptiveResultToPlan } from '../src/planner/adaptive.ts';
import { pickPlacementAt, planFitScale } from '../src/planner/scene2d.ts';

const WIDTH = 900;
const HEIGHT = 640;

function screenOf(scene: Scene, x: number, y: number): [number, number] {
  const scale = Math.min((WIDTH - 40) / scene.size[0], (HEIGHT - 40) / scene.size[1]);
  const ox = (WIDTH - scene.size[0] * scale) / 2;
  const oy = (HEIGHT - scene.size[1] * scale) / 2;
  return [ox + x * scale, oy + y * scale];
}

function planWith(scene: Scene, placements: Array<{ id: string; pos: [number, number] }>): Plan {
  return Plan.parse({
    schemaVersion: 1, sceneId: scene.id, seed: 0, placements: placements.map((item) => makePlacement({
      id: item.id, techId: 'mmwave-fmcw', mount: 'wall', pos: item.pos, heightM: 2.3, costCny: 990,
    })),
    bom: [], totalCostCny: 0, requirements: [], overallScore: 0, privacy: { meanIntrusion: 0, violations: [] },
    modalityDiversity: 0, warnings: [], coverage: [], elapsedMs: 0,
  });
}

test('F3-09 pickPlacementAt selects the nearest placement within 16 px on the canvas (WU-205)', () => {
  const scene = oneBedroomScene();
  const plan = planWith(scene, [{ id: 'near', pos: [1, 1] }, { id: 'far', pos: [3, 2] }]);
  const [ax, ay] = screenOf(scene, 1, 1);
  const [bx, by] = screenOf(scene, 3, 2);
  assert.equal(pickPlacementAt(WIDTH, HEIGHT, scene, plan, ax, ay), 'near');
  assert.equal(pickPlacementAt(WIDTH, HEIGHT, scene, plan, ax + 15, ay), 'near');
  assert.equal(pickPlacementAt(WIDTH, HEIGHT, scene, plan, ax + 16, ay), null, '16 px is outside the finger radius');
  assert.equal(pickPlacementAt(WIDTH, HEIGHT, scene, plan, bx - 4, by + 3), 'far');
  assert.equal(pickPlacementAt(WIDTH, HEIGHT, scene, plan, (ax + bx) / 2, (ay + by) / 2), null);
  assert.equal(pickPlacementAt(WIDTH, HEIGHT, scene, null, ax, ay), null);
  assert.equal(pickPlacementAt(WIDTH, HEIGHT, scene, planWith(scene, []), ax, ay), null);
  const closePlan = planWith(scene, [{ id: 'a', pos: [1, 1] }, { id: 'b', pos: [1.1, 1] }]);
  const [cx, cy] = screenOf(scene, 1.1, 1);
  assert.equal(pickPlacementAt(WIDTH, HEIGHT, scene, closePlan, cx, cy), 'b');
  assert.equal(pickPlacementAt(WIDTH, HEIGHT, scene, closePlan, ax, ay), 'a');
  assert.equal(pickPlacementAt(WIDTH, HEIGHT, scene, plan, Number.NaN, ay), null);
});

test('F3-09 adaptive placements are picked from their converted Plan separately (WU-205)', () => {
  const scene = oneBedroomScene();
  const fall = scene.requirements.find((req) => req.capability === 'fall');
  assert.ok(fall);
  const result: Adaptive3DResult = {
    placements: [makePlacement({
      id: 'mmw-1', techId: 'mmwave-fmcw', mount: 'wall', pos: [0.2, 2], heightM: 2.3, yawDeg: 0, tiltDeg: 40, costCny: 990,
    })],
    steps: [
      { placementId: 'mmw-1', techId: 'mmwave-fmcw', mount: 'wall', pos: [0.2, 2], costCny: 990, gain: 0.2, objectiveAfter: 0.2, totalCostCny: 990 },
    ],
    totalCostCny: 990,
    objective: 0.2,
    requirements: [{ requirementId: fall.id, capability: 'fall', zoneId: fall.zoneId, weight: fall.weight, targetCount: 10, ratio: 0.5, satisfaction: 0.25 }],
    targetCount: 120,
    generated: 6,
    considered: 4,
    excludedExposure: 1,
    warnings: [],
    volume: { cellM: 0.25, cols: 28, rows: 27, layers: 11, heightM: 2.7, totalVoxels: 28 * 27 * 11, wallVoxels: 100, furnitureVoxels: 50, airVoxels: 5000 },
    elapsedMs: 42,
  };
  const adaptivePlan = adaptiveResultToPlan(scene, result);
  assert.equal(adaptivePlan.placements[0]?.id, 'mmw-1');
  const regularPlan = planWith(scene, [{ id: 'regular', pos: [4, 3] }]);
  const [ax, ay] = screenOf(scene, 0.2, 2);
  const [rx, ry] = screenOf(scene, 4, 3);
  assert.equal(pickPlacementAt(WIDTH, HEIGHT, scene, adaptivePlan, ax, ay), 'mmw-1');
  assert.equal(pickPlacementAt(WIDTH, HEIGHT, scene, regularPlan, ax, ay), null, 'regular plan does not contain adaptive placements');
  assert.equal(pickPlacementAt(WIDTH, HEIGHT, scene, regularPlan, rx, ry), 'regular');
  assert.equal(pickPlacementAt(WIDTH, HEIGHT, scene, adaptivePlan, rx, ry), null);
});

test('F3-09 planFitScale stays positive on tiny/transient canvas dimensions so 2D arcs never get negative radius', () => {
  const scene = oneBedroomScene();
  const tinySizes: Array<[number, number]> = [[0, 0], [1, 1], [10, 20], [39, 39], [Number.NaN, 100]];
  const plan = planWith(scene, [{ id: 'p1', pos: [1, 1] }]);
  for (const [w, h] of tinySizes) {
    const s = planFitScale(w, h, scene.size);
    assert.ok(Number.isFinite(s) && s > 0, `scale must be positive for (${w}, ${h}), got ${s}`);
    assert.doesNotThrow(() => pickPlacementAt(w, h, scene, plan, 0, 0));
  }
  assert.ok(planFitScale(WIDTH, HEIGHT, scene.size) > 0.001, 'normal canvas keeps its natural fit scale');
});
