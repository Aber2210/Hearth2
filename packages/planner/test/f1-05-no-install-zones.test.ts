// F1-05 / F3-01 no-install keep-out zones (constraints.noInstallZones): schema, candidate exclusion,
// link partner filtering, wearable exemption, adversary suggestion filtering and opt-in neutrality.
import test from 'node:test';
import assert from 'node:assert/strict';
import { availableTechs, getTech } from '@hearth/catalog';
import { buildContext } from '@hearth/physics';
import { Constraints, benchmarkHome, oneBedroomScene, type Point, type Scene } from '@hearth/spec';
import {
  adversaryReport, inNoInstallZone, plan, planAdaptive3D, pointInClosedPolygon,
} from '../src/index.ts';
import { generateCandidates } from '../src/candidates.ts';

const box = (x: number, y: number, half: number): Point[] => [
  [x - half, y - half],
  [x + half, y - half],
  [x + half, y + half],
  [x - half, y + half],
];

const withZones = (scene: Scene, zones: Array<{ id: string; polygon: Point[] }>): Scene => ({
  ...scene,
  constraints: { ...scene.constraints, noInstallZones: zones },
});

const mustTech = (id: string) => {
  const t = getTech(id);
  assert.ok(t, `catalog contains ${id}`);
  return t;
};

test('F1-05 Constraints accepts optional noInstallZones and still rejects unknown keys and tiny polygons', () => {
  const empty = Constraints.parse({});
  assert.equal(empty.noInstallZones, undefined);

  const literal: Scene['constraints'] = {
    forbiddenTechs: [],
    includeResearch: false,
    allowCameras: false,
    allowDrilling: true,
    maxSensors: 16,
  };
  assert.equal(literal.noInstallZones, undefined);

  const parsed = Constraints.parse({ ...literal, noInstallZones: [{ id: 'z1', name: '灶台上方', polygon: box(1, 1, 0.5) }] });
  assert.equal(parsed.noInstallZones?.length, 1);
  assert.throws(() => Constraints.parse({ ...literal, noInstallZone: [] }));
  assert.throws(() => Constraints.parse({ ...literal, noInstallZones: [{ id: 'bad', polygon: [[0, 0], [1, 0]] }] }));
});

test('F1-05 closed-polygon containment treats interior, edges and corners as inside', () => {
  const poly = box(1, 1, 1);
  assert.equal(pointInClosedPolygon(1, 1, poly), true);
  assert.equal(pointInClosedPolygon(0, 1, poly), true);
  assert.equal(pointInClosedPolygon(0, 0, poly), true);
  assert.equal(pointInClosedPolygon(2, 2, poly), true);
  assert.equal(pointInClosedPolygon(-0.001, 1, poly), false);
  assert.equal(pointInClosedPolygon(1, 2.001, poly), false);
});

test('F1-05 generateCandidates removes candidates whose position lies on or inside a keep-out polygon', () => {
  const base = oneBedroomScene();
  const techs = availableTechs({ includeResearch: false }).filter((t) => t.id === 'mmwave-fmcw');
  const ctx = buildContext(base, 0.5);
  const before = generateCandidates(base, ctx, techs).candidates;
  const wallSpot = before.find((c) => c.placement.mount === 'wall');
  assert.ok(wallSpot, 'expected at least one wall-mounted radar candidate');

  const [px, py] = wallSpot.placement.pos;
  // Put px,py exactly on a polygon corner so boundary points are proven excluded, not just strict interior.
  const cornerZone: Point[] = [[px, py], [px + 0.3, py], [px + 0.3, py + 0.3], [px, py + 0.3]];
  const scene = withZones(base, [{ id: 'keep-1', polygon: cornerZone }]);
  assert.equal(inNoInstallZone(scene, [px, py]), true);

  const after = generateCandidates(scene, buildContext(scene, 0.5), techs);
  assert.ok(after.candidates.length < before.length, 'at least one candidate must be removed');
  const stillThere = after.candidates.some(
    (c) => c.tech.id === wallSpot.tech.id && c.placement.pos[0] === px && c.placement.pos[1] === py,
  );
  assert.equal(stillThere, false);
  assert.ok(after.warnings.some((w) => w.includes('禁装区')));
});

test('F1-05 link candidates are excluded when their partner transmitter is inside a keep-out zone', () => {
  const base = oneBedroomScene();
  const router = base.interference.find((i) => i.kind === 'wifi-ap');
  assert.ok(router, 'one-bedroom preset has a wifi-ap router');
  const csi = mustTech('wifi-csi');
  const before = generateCandidates(base, buildContext(base, 0.5), [csi]).candidates;
  assert.ok(before.length > 0, 'baseline WiFi CSI link candidates exist');

  // Zone only covers the router (radius 0.3 m); every receiver is at least 1.5 m away by link-length rule.
  const scene = withZones(base, [{ id: 'router-keepout', polygon: box(router.pos[0], router.pos[1], 0.3) }]);
  const after = generateCandidates(scene, buildContext(scene, 0.5), [csi]).candidates;
  assert.equal(after.length, 0, 'all links depending on a forbidden router position are excluded');
});

test('F1-05 plan and planAdaptive3D never place sensors inside keep-out zones and stay deterministic', () => {
  const base = oneBedroomScene();
  const baseline = plan(base, { seed: 7 }).plan;
  assert.ok(baseline.placements.length > 0);
  const anchor = baseline.placements[0];
  assert.ok(anchor);
  const scene = withZones(base, [{ id: 'plan-keepout', polygon: box(anchor.pos[0], anchor.pos[1], 0.6) }]);

  const first = plan(scene, { seed: 7 }).plan;
  const second = plan(scene, { seed: 7 }).plan;
  assert.deepEqual(first.placements, second.placements);
  for (const p of first.placements) {
    assert.equal(inNoInstallZone(scene, p.pos), false, `placement ${p.id} must not be in keep-out zone`);
  }

  const adaptive = planAdaptive3D(scene, { cellM: 0.5 }).placements;
  for (const p of adaptive) {
    assert.equal(inNoInstallZone(scene, p.pos), false, `adaptive 3D placement ${p.id} must not be in keep-out zone`);
  }

  // Opt-in neutrality: omitted vs explicit empty array produces byte-identical placements and warnings.
  const explicitEmpty = withZones(base, []);
  const emptyPlan = plan(explicitEmpty, { seed: 7 }).plan;
  assert.deepEqual(emptyPlan.placements, baseline.placements);
  assert.deepEqual(emptyPlan.warnings, baseline.warnings);
});

test('F1-05 wearable devices are exempt and adversary suggestions avoid keep-out zones', () => {
  const base = oneBedroomScene();
  const wearableScene = withZones(base, [{ id: 'origin-keepout', polygon: box(0, 0, 0.5) }]);
  assert.equal(inNoInstallZone(wearableScene, [0, 0]), true);
  const wearables = generateCandidates(wearableScene, buildContext(wearableScene, 0.5), [mustTech('wearable-imu')]).candidates;
  assert.ok(wearables.length > 0);
  assert.ok(wearables.every((c) => c.placement.mount === 'wearable'));

  const home = benchmarkHome('H1');
  const planned = plan(home, { coarseCellM: 1, fineCellM: 0.5 }).plan;
  const before = adversaryReport(home, planned, { cellM: 0.5 });
  const baselineSuggestions = before.routes.flatMap((r) => r.suggestions);
  assert.ok(baselineSuggestions.length > 0, 'H1 adversary baseline produces suggestions');

  const smallBoxes = baselineSuggestions.map((s, i) => ({ id: `adv-keep-${i}`, polygon: box(s.pos[0], s.pos[1], 0.05) }));
  const homeKeep = withZones(home, smallBoxes);
  const after = adversaryReport(homeKeep, planned, { cellM: 0.5, includeJoint: true, maxJointPoints: 2 });
  for (const route of after.routes) {
    for (const s of route.suggestions) {
      assert.equal(inNoInstallZone(homeKeep, s.pos), false, 'adversary suggestion must avoid keep-out zones');
    }
  }
  if (after.joint !== undefined) {
    for (const step of after.joint.steps) {
      assert.equal(inNoInstallZone(homeKeep, step.pos), false, 'joint suggestion must avoid keep-out zones');
    }
  }
});
