// F2-03 selection on the sample homes, with the constraints that bound it: F1-06 privacy, F2-02 availability,
// F2-05 single-modality warning, F2-06 bill of materials, F3-05 runtime.
import assert from 'node:assert/strict';
import test from 'node:test';
import { availableTechs, getTech } from '@hearth/catalog';
import { buildContext, pointInPolygon, privacyExposure } from '@hearth/physics';
import { plan } from '@hearth/planner';
import { oneBedroomScene, requirementTemplate, twoBedroomScene, type Scene } from '@hearth/spec';

type Profile = 'elderly' | 'security' | 'both';

/** A sample home with the ready-made needs of one care profile and, optionally, tighter constraints. */
function home(base: Scene, profile: Profile, constraints: Partial<Scene['constraints']> = {}): Scene {
  return { ...base, requirements: requirementTemplate(base, profile), constraints: { ...base.constraints, ...constraints } };
}

/** Coarser grids keep the suite quick; the search-quality checks run on the default grid. */
const fast = { coarseCellM: 1, fineCellM: 0.5 };

test('F2-03 the same home is planned to the same sensors every time', () => {
  const scene = home(oneBedroomScene(), 'both');
  const first = plan(scene).plan;
  const second = plan(scene).plan;
  assert.ok(first.placements.length > 0);
  assert.deepEqual(second.placements, first.placements);
  assert.deepEqual(second.bom, first.bom);
  assert.equal(second.overallScore, first.overallScore);
});

test('F2-03 a bigger budget never buys a worse plan, and no plan exceeds its budget', () => {
  for (const base of [oneBedroomScene(), twoBedroomScene()]) {
    let previous = 0;
    let previousBudget = 0;
    for (const budgetCny of [600, 1500, 5000, 20000]) {
      const { plan: p } = plan(home(base, 'both', { budgetCny }), fast);
      assert.ok(p.totalCostCny <= budgetCny, `${base.id} at ¥${budgetCny} costs ¥${p.totalCostCny}`);
      assert.ok(p.placements.length <= base.constraints.maxSensors, 'the sensor-count limit holds');
      assert.ok(
        p.overallScore >= previous - 1e-9,
        `${base.id}: ¥${budgetCny} scores ${p.overallScore.toFixed(3)}, below ¥${previousBudget} at ${previous.toFixed(3)}`,
      );
      previous = p.overallScore;
      previousBudget = budgetCny;
    }
  }
});

test('F2-03 the search does not let one expensive first pick swallow the budget', () => {
  const { plan: p } = plan(home(twoBedroomScene(), 'elderly'));
  const radars = p.placements.filter((x) => x.techId === 'mmwave-fmcw').length;
  // With a single greedy run this brief ended as one LiDAR and a single radar, scoring 0.40.
  assert.ok(radars >= 2, `radars: ${radars}; plan: ${p.placements.map((x) => x.id).join(' ')}`);
  assert.ok(p.overallScore >= 0.6, `score ${p.overallScore.toFixed(3)}`);
  assert.ok(p.elapsedMs < 10000, `F3-05: a two-bedroom home must plan within 10 s (took ${p.elapsedMs} ms)`);
});

test('F2-03 two devices that read the same quantity at the same spot are never both counted', () => {
  const { plan: p } = plan(home(twoBedroomScene(), 'both'), fast);
  const devices = p.placements.map((x) => `${getTech(x.techId)?.wave}|${x.mount}|${x.pos.join(',')}`);
  assert.equal(new Set(devices).size, devices.length, devices.join(' / '));
});

test('F2-02 / F2-06 only purchasable or self-built technology is planned, and the bill matches the sensors', () => {
  const allowed = new Set(availableTechs().map((t) => t.id));
  for (const base of [oneBedroomScene(), twoBedroomScene()]) {
    const { plan: p } = plan(home(base, 'both', { budgetCny: 20000 }), fast);
    assert.ok(p.placements.length > 0);
    for (const x of p.placements) assert.ok(allowed.has(x.techId), `${x.id} is not a purchasable technology`);
    assert.equal(p.bom.reduce((s, l) => s + l.qty, 0), p.placements.length, 'one bill-of-materials unit per sensor');
    const total = p.bom.reduce((s, l) => s + l.unitCostCny * (l.areaM2 ?? l.qty) + l.installCny, 0);
    assert.ok(Math.abs(total - p.totalCostCny) < 1e-6, `bill says ¥${total.toFixed(2)}, plan says ¥${p.totalCostCny}`);
  }
});

test('F1-06 no planned sensor is mounted in, or can see into, a privacy zone stricter than itself', () => {
  const cases = [[oneBedroomScene(), 5000], [twoBedroomScene(), 20000]] as const;
  for (const [base, budgetCny] of cases) {
    const scene = home(base, 'both', { budgetCny });
    const { plan: p } = plan(scene, fast);
    assert.ok(p.placements.length > 0);
    const ctx = buildContext(scene, p.coverage[0]?.cellM ?? 0.5);
    const router = scene.interference.find((s) => s.kind === 'wifi-ap')?.pos;
    for (const x of p.placements) {
      const tech = getTech(x.techId);
      assert.ok(tech, x.techId);
      const zone = scene.privacyZones.find((z) => pointInPolygon(x.pos[0], x.pos[1], z.polygon));
      if (zone) {
        assert.ok(tech.privacy.intrusion <= zone.maxIntrusion, `${x.id} (intrusion ${tech.privacy.intrusion}) is mounted in ${zone.name}`);
      }
      const reached = privacyExposure(ctx, x, tech, x.mount === 'link-rx' ? router : undefined);
      assert.deepEqual(reached, [], `${x.id} can see into ${reached.join(', ')}`);
    }
    assert.deepEqual(p.privacy.violations, []);
    assert.ok(!p.warnings.some((w) => w.includes('探测范围进入')), p.warnings.join('\n'));
  }
});

test('F1-06 cameras stay out of plans until the household allows them', () => {
  const constraints = { budgetCny: 20000 };
  const plain = plan(home(twoBedroomScene(), 'security', constraints), fast).plan;
  const intrusive = (p: typeof plain) => p.placements.filter((x) => (getTech(x.techId)?.privacy.intrusion ?? 0) >= 4);
  assert.equal(intrusive(plain).length, 0);
  assert.ok(plain.warnings.some((w) => w.includes('允许摄像头')), 'the household is told how to opt in');
  const optedIn = plan(home(twoBedroomScene(), 'security', { ...constraints, allowCameras: true }), fast).plan;
  assert.ok(intrusive(optedIn).length > 0, optedIn.placements.map((x) => x.id).join(' '));
});

test('F2-05 a key need covered by a single physical modality is flagged', () => {
  const base = oneBedroomScene();
  const scene: Scene = {
    ...base,
    requirements: [{ id: 'living:fall', zoneId: 'living', capability: 'fall', minLevel: 2, weight: 1 }],
    constraints: { ...base.constraints, allowedTechs: ['mmwave-fmcw'] },
  };
  const { plan: p } = plan(scene, fast);
  assert.ok((p.requirements[0]?.ratio ?? 0) >= 0.6, 'the need is met, which is what makes the single modality worth flagging');
  assert.ok(p.warnings.some((w) => w.includes('波束盲区')), p.warnings.join('\n'));
});

test('F2-03 an impossible brief yields an empty plan and says why', () => {
  const { plan: p } = plan(home(oneBedroomScene(), 'elderly', { budgetCny: 50 }), fast);
  assert.equal(p.placements.length, 0);
  assert.equal(p.totalCostCny, 0);
  assert.deepEqual(p.bom, []);
  assert.ok(p.warnings.some((w) => w.includes('没有任何传感器组合')), p.warnings.join('\n'));
});

test('F2-03 forbidden and allowed technology lists are honoured, and anchor-based technology is left out with a warning', () => {
  const base = oneBedroomScene();
  const withoutRadar = plan(home(base, 'elderly', { budgetCny: 3000, forbiddenTechs: ['mmwave-fmcw'] }), fast).plan;
  assert.ok(withoutRadar.placements.length > 0);
  assert.ok(withoutRadar.placements.every((x) => x.techId !== 'mmwave-fmcw'));
  assert.ok(withoutRadar.warnings.some((w) => w.includes('协同定位')), 'one BLE anchor cannot localise on its own');
  const radarOnly = plan(home(base, 'elderly', { budgetCny: 3000, allowedTechs: ['mmwave-fmcw'] }), fast).plan;
  assert.ok(radarOnly.placements.length > 0);
  assert.ok(radarOnly.placements.every((x) => x.techId === 'mmwave-fmcw'));
});

test('F1-06 radar cannot be planned for a room whose privacy ceiling forbids it', () => {
  const base = oneBedroomScene();
  const scene: Scene = {
    ...base,
    requirements: [{ id: 'bathroom:fall', zoneId: 'bathroom', capability: 'fall', minLevel: 2, weight: 1 }],
    constraints: { ...base.constraints, allowedTechs: ['mmwave-fmcw'], budgetCny: 20000 },
  };
  assert.equal(plan(scene, fast).plan.placements.length, 0, 'radar (intrusion 3) stays out of the bathroom (ceiling 2)');
  const withMats = plan({ ...scene, constraints: { ...scene.constraints, allowedTechs: ['mmwave-fmcw', 'pressure-floor'] } }, fast).plan;
  assert.ok(withMats.placements.some((x) => x.techId === 'pressure-floor'), 'a pressure mat (intrusion 1) is allowed instead');
});

test('F1-06 a plan never ships a sensor that still reaches a privacy zone after the re-search (WU-276)', () => {
  const strictZones = (scene: Scene): Scene => ({ ...scene, privacyZones: scene.privacyZones.map((z) => ({ ...z, maxIntrusion: 1 })) });
  for (const [base, profile] of [[oneBedroomScene(), 'both'], [twoBedroomScene(), 'both']] as const) {
    for (const scene of [home(base, profile, { allowCameras: true }), strictZones(home(base, profile)), strictZones(home(base, profile, { allowCameras: true }))]) {
      const { plan: p } = plan(scene);
      assert.deepEqual(p.privacy.violations, [], JSON.stringify(p.warnings));
      assert.ok(!p.warnings.some((w) => w.includes('探测范围进入')), p.warnings.join('\n'));
    }
  }
});
