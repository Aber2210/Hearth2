// F1-09 benchmark coverage: 8 fixed homes, material/environment overlays, target counts and legacy freeze.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ENVIRONMENT_MATRIX, ENVIRONMENT_PROFILES, HOME_IDS, HOME_SPECS, INTERFERENCE_KINDS,
  MATERIAL_MATRIX, ROOM_KINDS, TARGET_CASES, TARGET_COUNTS, WALL_MATERIALS,
  applyEnvironmentProfile, applyMaterialOverlay, benchmarkHome, benchmarkHomes,
  interiorAreaM2, oneBedroomScene, targetScenario, twoBedroomScene,
  type EnvironmentId, type HomeId, type MaterialOverlayId,
} from '@hearth/spec';

test('F1-09 H0-H7 match the published envelope and keep legacy H1/H3 unchanged', () => {
  const homes = benchmarkHomes();
  assert.equal(homes.length, 8);
  assert.equal(HOME_IDS.length, 8);
  assert.equal(new Set(homes.map((h) => h.id)).size, 8);
  for (const spec of HOME_SPECS) {
    const scene = benchmarkHome(spec.id);
    const area = interiorAreaM2(scene);
    assert.ok(area >= spec.areaMinM2 && area <= spec.areaMaxM2, `${spec.id}: area ${area}`);
    assert.equal(scene.rooms.filter((r) => r.kind === 'bedroom').length, spec.bedrooms, spec.id);
    assert.equal(scene.rooms.length, spec.rooms, spec.id);
    assert.equal(scene.residents.length, spec.residents, spec.id);
    assert.ok(scene.requirements.length > 0, `${spec.id}: needs requirements`);
    assert.ok(scene.privacyZones.length > 0, `${spec.id}: needs privacy zones`);
    if (!spec.legacy) assert.equal(scene.provenance['benchmark.home']?.source, 'default');
  }
  assert.deepEqual(benchmarkHome('H1'), oneBedroomScene(), 'legacy H1 must stay byte-for-byte equivalent');
  assert.deepEqual(benchmarkHome('H3'), twoBedroomScene(), 'legacy H3 must stay byte-for-byte equivalent');
  assert.equal(benchmarkHomes().length, 8);
});

test('F1-09 fixed homes cover all 11 room kinds and each is schema-valid JSON', () => {
  const homes = benchmarkHomes();
  const kinds = new Set(homes.flatMap((h) => h.rooms.map((r) => r.kind)));
  for (const kind of ROOM_KINDS) assert.ok(kinds.has(kind), `missing room kind ${kind}`);
  for (const h of homes) {
    assert.deepEqual(JSON.parse(JSON.stringify(h)), h);
    assert.equal(h.floor, 1);
  }
});

test('F1-09 material overlays cover all 11 wall materials without mutating the base home', () => {
  const materials = new Set();
  let cases = 0;
  const pairs = Object.entries(MATERIAL_MATRIX) as Array<[MaterialOverlayId, readonly HomeId[]]>;
  for (const [overlay, ids] of pairs) {
    for (const id of ids) {
      cases++;
      const base = benchmarkHome(id);
      const snapshot = JSON.stringify(base);
      const out = applyMaterialOverlay(base, overlay);
      assert.equal(out.rooms.length, base.rooms.length);
      assert.equal(out.walls.length, base.walls.length);
      assert.ok(out.provenance['overlay.material']?.note?.includes(overlay));
      for (const w of out.walls) {
        materials.add(w.material);
        if (w.opening) assert.ok(['metal', 'wood', 'glass', ...WALL_MATERIALS].includes(w.opening.leafMaterial));
      }
      assert.equal(JSON.stringify(base), snapshot);
    }
  }
  assert.equal(cases, 10);
  assert.equal(new Set(pairs.map(([m]) => m)).size, 5);
  for (const m of WALL_MATERIALS) assert.ok(materials.has(m), `material ${m} not covered`);
});

test('F1-09 environment profiles cover 17 interference kinds over 23 matrix cases', () => {
  const kinds = new Set();
  let cases = 0;
  const pairs = Object.entries(ENVIRONMENT_MATRIX) as Array<[EnvironmentId, readonly HomeId[]]>;
  for (const [env, ids] of pairs) {
    assert.ok(env in ENVIRONMENT_PROFILES);
    for (const id of ids) {
      cases++;
      const base = benchmarkHome(id);
      const before = JSON.stringify(base.interference);
      const out = applyEnvironmentProfile(base, env);
      assert.ok(out.interference.length > 0);
      for (const src of out.interference) kinds.add(src.kind);
      assert.equal(JSON.stringify(benchmarkHome(id).interference), before, 'cached home mutated');
    }
  }
  assert.equal(cases, 23);
  for (const kind of INTERFERENCE_KINDS) assert.ok(kinds.has(kind), `interference kind ${kind} not covered`);
  assert.equal(new Set(Object.values(ENVIRONMENT_MATRIX).flat()).size, 8);
});

test('F1-09 target cases T0-T4/T6/T8 build valid scenarios with resident and visitor assignment', () => {
  assert.deepEqual(TARGET_CASES.map((t) => t.id), ['T0', 'T1', 'T2', 'T3', 'T4', 'T6', 'T8']);
  assert.deepEqual([...TARGET_COUNTS], [0, 1, 2, 3, 4, 6, 8]);
  const home = benchmarkHome('H6');
  for (const count of TARGET_COUNTS) {
    const scn = targetScenario(home, count);
    assert.equal(scn.actors.length, count);
    assert.equal(scn.actors.filter((a) => a.residentId !== undefined).length, Math.min(count, home.residents.length));
    for (const actor of scn.actors) assert.ok(actor.start[0] >= 0 && actor.start[0] <= home.size[0]);
  }
  assert.equal(targetScenario(home, 0).actors.length, 0, 'T0 is an empty home (legacy schema still accepts no actors)');
});