// F1-09 seeded benchmark generator: deterministic, constraint-respecting, target count 0-8, pets explicit.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  HOME_SPECS, TARGET_COUNTS, applyMaterialOverlay, applyEnvironmentProfile, benchmarkHome,
  generateCase, interiorAreaM2, validateScenarioEvents,
} from '@hearth/spec';
import type { GeneratorRequest } from '@hearth/spec';

const homes = new Map(HOME_SPECS.map((s) => [s.id, s]));

test('F1-09 same seed/request yields an identical case, different seeds vary the case', () => {
  const req: GeneratorRequest = { seed: 7, people: 2 };
  const a = generateCase(req);
  const b = generateCase(req);
  assert.deepEqual(a.scene, b.scene);
  assert.deepEqual(a.scenario, b.scenario);
  assert.equal(a.homeId, b.homeId);
  assert.equal(a.material, b.material);
  assert.equal(a.environment, b.environment);

  const variants = new Set(Array.from({ length: 20 }, (_, i) => JSON.stringify({
    h: generateCase({ seed: i + 1 }).homeId,
    m: generateCase({ seed: i + 1 }).material,
    e: generateCase({ seed: i + 1 }).environment,
    p: generateCase({ seed: i + 1 }).scenario.actors.length,
  })));
  assert.ok(variants.size > 1, 'seeded variation should produce more than one case');
  assert.equal(generateCase({ seed: 7, people: 2 }).scenario.id, a.scenario.id);
});

test('F1-09 50 seeds respect area/room/bedroom constraints and produce valid scenes/events', () => {
  const reqBase = { areaBand: '60-95' as const, maxRooms: 9, minBedrooms: 1, maxBedrooms: 2 };
  for (let seed = 1; seed <= 50; seed++) {
    const c = generateCase({ ...reqBase, seed });
    const spec = homes.get(c.homeId);
    assert.ok(spec, c.homeId);
    assert.ok(spec.areaMinM2 < 95 && spec.areaMaxM2 > 60, `${c.homeId} outside band`);
    assert.ok(spec.rooms <= 9 && spec.bedrooms >= 1 && spec.bedrooms <= 2);
    const area = interiorAreaM2(c.scene);
    assert.ok(area >= spec.areaMinM2 && area <= spec.areaMaxM2, `${c.homeId}: area ${area}`);
    assert.deepEqual(c.scene, JSON.parse(JSON.stringify(c.scene)));
    assert.doesNotThrow(() => validateScenarioEvents(c.scene, c.scenario.events));
    assert.ok(c.scenario.events.length >= 2, 'generated case includes timed opening/interference events');
    assert.ok(c.scenario.actors.length >= 0 && c.scenario.actors.length <= 8);
    assert.ok(c.scene.provenance['benchmark.generated']?.note?.includes(String(seed)));
  }
});

test('F1-09 generator covers 0-8 people (including T5/T7) and explicit overlays', () => {
  for (let people = 0; people <= 8; people++) {
    const c = generateCase({ seed: 3, home: 'H6', people, material: 'M5', environment: 'E8' });
    assert.equal(c.scenario.actors.length, people);
    assert.equal(c.material, 'M5');
    assert.equal(c.environment, 'E8');
    assert.equal(c.scenario.id, `target-T${people}-bench-h6`);
    assert.ok(c.scenario.events.length >= 2);
  }
  assert.deepEqual([...TARGET_COUNTS], [0, 1, 2, 3, 4, 6, 8]);
  for (const material of ['M1', 'M2', 'M3', 'M4', 'M5'] as const) {
    const c = generateCase({ seed: 1, home: 'H4', material, environment: 'E3', people: 1 });
    assert.deepEqual(c.scene.walls.map((w) => w.material), applyMaterialOverlay(benchmarkHome('H4'), material).walls.map((w) => w.material));
  }
  for (const environment of ['E1', 'E2', 'E3', 'E4', 'E5', 'E6', 'E7', 'E8'] as const) {
    const c = generateCase({ seed: 1, home: 'H3', environment, people: 0 });
    assert.deepEqual(c.scene.interference, applyEnvironmentProfile(benchmarkHome('H3'), environment).interference);
  }
});

test('F1-09 generator rejects invalid requests: no matching home, bad seed/people/pets', () => {
  assert.throws(() => generateCase({ seed: 1, areaBand: '140-200', maxRooms: 3 }), /no home matches/);
  assert.throws(() => generateCase({ seed: 1.5 }), /seed must be an integer/);
  assert.throws(() => generateCase({ seed: 1, people: 9 }), /people must be an integer between 0 and 8/);
  assert.throws(() => generateCase({ seed: 1, people: -1 }), /people must be an integer between 0 and 8/);
  assert.throws(() => generateCase({ seed: 1, pets: 3 }), /pets must be an integer between 0 and 2/);
  assert.throws(() => generateCase({ seed: 1, pets: -1 }), /pets must be an integer between 0 and 2/);
  assert.throws(() => generateCase({ seed: 1, pets: 1.5 }), /pets must be an integer between 0 and 2/);
});

test('F5-08 generator supports 0-2 pets as deterministic pet actors', () => {
  const one = generateCase({ seed: 5, home: 'H0', people: 1, pets: 1 });
  const again = generateCase({ seed: 5, home: 'H0', people: 1, pets: 1 });
  assert.deepEqual(one.scenario, again.scenario);
  assert.equal(one.scenario.actors.length, 2);
  assert.equal(one.scenario.actors.filter((actor) => actor.kind === 'pet').length, 1);
  assert.equal(one.scenario.actors.filter((actor) => actor.kind === 'human').length, 1);
  assert.equal(one.scenario.id, 'target-T1-P1-bench-h0');
  const pet = one.scenario.actors.find((actor) => actor.kind === 'pet');
  assert.ok(pet && pet.residentId === undefined && pet.heightM <= 0.4);
  assert.ok((pet?.segments.length ?? 0) >= 2, 'pet moves between rooms');
  const two = generateCase({ seed: 6, home: 'H2', people: 0, pets: 2 });
  assert.equal(two.scenario.actors.length, 2);
  assert.ok(two.scenario.actors.every((actor) => actor.kind === 'pet'));
  assert.equal(generateCase({ seed: 7, pets: 0 }).scenario.actors.some((actor) => actor.kind === 'pet'), false);
});
