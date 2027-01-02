// `npm run bench:check` — assert the fixed scene benchmark covers the promised parameter envelope.
import {
  ENVIRONMENT_COVERED_KINDS, ENVIRONMENT_MATRIX, ENVIRONMENT_PROFILES, HOME_IDS, HOME_SPECS,
  INTERFERENCE_KINDS, MATERIAL_MATRIX, MATERIAL_OVERLAYS, PET_TARGET_CASES, ROOM_KINDS, TARGET_CASES, TARGET_COUNTS,
  WALL_MATERIALS, applyEnvironmentProfile, applyMaterialOverlay, benchmarkHome, benchmarkHomes,
  interiorAreaM2, oneBedroomScene, twoBedroomScene, targetScenario,
} from '@hearth/spec';

const issues = [];
const check = (cond, msg) => { if (!cond) issues.push(msg); };
const homes = benchmarkHomes();
check(homes.length === 8, `expected 8 homes, got ${homes.length}`);
check(HOME_IDS.length === 8 && new Set(HOME_IDS).size === 8, 'HOME_IDS must have 8 unique ids');
check(new Set(homes.map((h) => h.id)).size === 8, 'home scene ids must be unique');
check(JSON.stringify(benchmarkHome('H1')) === JSON.stringify(oneBedroomScene()), 'H1 legacy preset drifted');
check(JSON.stringify(benchmarkHome('H3')) === JSON.stringify(twoBedroomScene()), 'H3 legacy preset drifted');

for (const spec of HOME_SPECS) {
  const h = benchmarkHome(spec.id);
  const area = interiorAreaM2(h);
  check(area >= spec.areaMinM2 && area <= spec.areaMaxM2, `${spec.id} area ${area.toFixed(2)} outside ${spec.areaMinM2}-${spec.areaMaxM2}`);
  const beds = h.rooms.filter((r) => r.kind === 'bedroom').length;
  check(beds === spec.bedrooms, `${spec.id} bedrooms ${beds} != ${spec.bedrooms}`);
  check(h.rooms.length === spec.rooms, `${spec.id} rooms ${h.rooms.length} != ${spec.rooms}`);
  check(h.residents.length === spec.residents, `${spec.id} residents ${h.residents.length} != ${spec.residents}`);
  check(h.requirements.length > 0, `${spec.id} has no requirements`);
  check(h.privacyZones.length > 0, `${spec.id} has no privacy zones`);
  if (!spec.legacy) check(h.provenance['benchmark.home']?.source === 'default', `${spec.id} missing benchmark provenance`);
}

const roomKinds = new Set(homes.flatMap((h) => h.rooms.map((r) => r.kind)));
for (const kind of ROOM_KINDS) check(roomKinds.has(kind), `room kind not covered: ${kind}`);

const materials = new Set();
for (const [overlay, ids] of Object.entries(MATERIAL_MATRIX)) {
  check(overlay in MATERIAL_OVERLAYS, `unknown material overlay ${overlay}`);
  for (const id of ids) {
    const before = benchmarkHome(id);
    const after = applyMaterialOverlay(before, overlay);
    check(after.walls.length === before.walls.length, `${overlay} on ${id} changed wall count`);
    check(after.rooms.length === before.rooms.length, `${overlay} on ${id} changed room count`);
    for (const w of after.walls) materials.add(w.material);
  }
}
for (const m of WALL_MATERIALS) check(materials.has(m), `wall material not covered by overlays: ${m}`);

const envKinds = new Set();
let envCases = 0;
for (const [profile, ids] of Object.entries(ENVIRONMENT_MATRIX)) {
  check(profile in ENVIRONMENT_PROFILES, `unknown environment profile ${profile}`);
  for (const id of ids) {
    envCases++;
    const before = benchmarkHome(id);
    const baseInterference = JSON.stringify(before.interference);
    const after = applyEnvironmentProfile(before, profile);
    for (const src of after.interference) envKinds.add(src.kind);
    check(JSON.stringify(benchmarkHome(id).interference) === baseInterference, `${profile} on ${id} mutated cached home`);
  }
}
check(envCases === 23, `environment matrix should have 23 cases, got ${envCases}`);
for (const k of INTERFERENCE_KINDS) check(envKinds.has(k), `interference kind not covered: ${k}`);
for (const k of ENVIRONMENT_COVERED_KINDS) check(INTERFERENCE_KINDS.includes(k), `unknown interference kind in profiles: ${k}`);

check(TARGET_CASES.length === 7, `expected 7 fixed target cases, got ${TARGET_CASES.length}`);
check(TARGET_COUNTS.join(',') === '0,1,2,3,4,6,8', 'fixed target counts drifted');
for (const count of TARGET_COUNTS) {
  const sc = targetScenario(benchmarkHome('H6'), count);
  check(sc.actors.length === count, `T${count} scenario has ${sc.actors.length} actors`);
  const tagged = sc.actors.filter((a) => a.residentId !== undefined).length;
  check(tagged === Math.min(count, 4), `T${count} should tag ${Math.min(count, 4)} residents, got ${tagged}`);
}
check(PET_TARGET_CASES.length === 2, 'expected P1/P2 pet target cases');
for (const petCase of PET_TARGET_CASES) {
  const sc = targetScenario(benchmarkHome('H6'), petCase.people, 1, petCase.pets);
  check(sc.actors.length === petCase.people + petCase.pets, `${petCase.id} actor count mismatch`);
  check(sc.actors.filter((a) => a.kind === 'pet').length === petCase.pets, `${petCase.id} pet count mismatch`);
  check(sc.actors.every((a) => (a.kind === 'pet') === (a.residentId === undefined)), `${petCase.id} pet/resident mix`);
}

if (issues.length > 0) {
  console.error(`✗ 基准场景覆盖检查失败（${issues.length} 项）：`);
  for (const issue of issues) console.error(`- ${issue}`);
  process.exit(1);
}
console.log('✓ 基准场景覆盖检查通过：H0–H7、M1–M5、E1–E8（23 组合）、T0/T1/T2/T3/T4/T6/T8、11 房间类型 / 11 墙体材料 / 17 干扰类型。');
