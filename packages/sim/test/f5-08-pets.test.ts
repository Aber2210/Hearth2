// F5-08 pets in the simulator: pet actors are low-height, move between rooms, and replay deterministically.
import assert from 'node:assert/strict';
import test from 'node:test';
import { createSimulation } from '@hearth/sim';
import {
  Plan, benchmarkHome, makePlacement, targetScenario, type Plan as PlanType, type Scene,
} from '@hearth/spec';

const scene: Scene = benchmarkHome('H1');

const home = (): PlanType =>
  Plan.parse({
    schemaVersion: 1, sceneId: scene.id, seed: 0, totalCostCny: 1470, overallScore: 0,
    privacy: { meanIntrusion: 2, violations: [] }, modalityDiversity: 2, elapsedMs: 0,
    placements: [
      makePlacement({ id: 'radar-living', techId: 'mmwave-fmcw', mount: 'wall', pos: [1.35, 6.45], heightM: 2.3, yawDeg: -90, tiltDeg: 40, costCny: 965 }),
      makePlacement({ id: 'radar-bedroom', techId: 'mmwave-fmcw', mount: 'wall', pos: [5.25, 0.15], heightM: 2.3, yawDeg: 90, tiltDeg: 40, costCny: 965 }),
    ],
    bom: [], requirements: [], warnings: [], coverage: [],
  });

test('F5-08 targetScenario adds deterministic pet actors with low height and movement segments', () => {
  const a = targetScenario(scene, 1, 4, 1);
  const b = targetScenario(scene, 1, 4, 1);
  assert.deepEqual(a, b);
  assert.equal(a.actors.length, 2);
  const pet = a.actors.find((actor) => actor.kind === 'pet');
  assert.ok(pet);
  assert.ok(pet.heightM <= 0.4 && pet.heightM > 0);
  assert.equal(pet.residentId, undefined);
  assert.ok(pet.segments.length >= 2);
  assert.ok(pet.segments.every((segment) => segment.to !== undefined));
  assert.ok(a.actors.find((actor) => actor.kind === 'human')?.segments.length === 0);
  assert.throws(() => targetScenario(scene, 1, 1, 3), /0 and 2/);
  assert.throws(() => targetScenario(scene, 1, 1, -1), /0 and 2/);
});

test('F5-08 simulated pets stay low and move while same seed replays exactly', () => {
  const scenario = targetScenario(scene, 0, 2, 2);
  const frames: Array<{ id: string; kind: string; pos: [number, number]; heightM: number }> = [];
  const simA = createSimulation(scene, home(), scenario, 5, { loop: false });
  const simB = createSimulation(scene, home(), scenario, 5, { loop: false });
  for (let i = 0; i < 200; i++) {
    const fa = simA.step();
    const fb = simB.step();
    assert.deepEqual(fa.people, fb.people);
    for (const pet of fa.people.filter((p) => p.kind === 'pet')) {
      frames.push({ id: pet.id, kind: pet.kind, pos: [pet.pos[0], pet.pos[1]], heightM: pet.heightM });
    }
  }
  assert.ok(frames.length === 400, `expected 2 pets every frame, got ${frames.length}`);
  assert.ok(frames.every((f) => f.kind === 'pet' && f.heightM > 0.1 && f.heightM <= 0.35));
  const first = frames.find((f) => f.id === 'pet1');
  const last = [...frames].reverse().find((f) => f.id === 'pet1');
  assert.ok(first && last && Math.hypot(last.pos[0] - first.pos[0], last.pos[1] - first.pos[1]) > 0.3, 'pet1 should move');
});
