// F3-01 candidate generation: the places a sensor could go must be real, mountable places.
import assert from 'node:assert/strict';
import test from 'node:test';
import { buildContext, CELL_VOID, CELL_WALK, pointInRect } from '@hearth/physics';
import { eligibleTechnologies } from '@hearth/planner';
import { oneBedroomScene, twoBedroomScene, type Rect, type Scene } from '@hearth/spec';
import { generateCandidates } from '../src/candidates.ts';

const GROUND_MOUNTS = new Set(['wall', 'ceiling', 'table']);

/** Share of a region's cells that are inside the home. */
function insideShare(ctx: ReturnType<typeof buildContext>, rect: Rect): number {
  const g = ctx.grid;
  let total = 0;
  let inside = 0;
  for (let row = 0; row < g.rows; row++) {
    for (let col = 0; col < g.cols; col++) {
      if (!pointInRect(g.centerX(row * g.cols + col), g.centerY(row * g.cols + col), rect)) continue;
      total++;
      if (g.kind[row * g.cols + col] !== CELL_VOID) inside++;
    }
  }
  return total === 0 ? 0 : inside / total;
}

function home(base: Scene): Scene {
  return { ...base, constraints: { ...base.constraints, budgetCny: 20000 } };
}

test('F3-01 point sensors stand on walkable ground inside the home; mats lie inside the home', () => {
  for (const base of [oneBedroomScene(), twoBedroomScene()]) {
    const scene = home(base);
    const ctx = buildContext(scene, 0.5);
    const { candidates, warnings } = generateCandidates(scene, ctx, eligibleTechnologies(scene));
    assert.ok(candidates.length > 100, `candidates: ${candidates.length}`);
    assert.ok(warnings.some((w) => w.includes('协同定位')), 'anchor-based technology is reported, not silently dropped');
    let points = 0;
    let mats = 0;
    for (const c of candidates) {
      const g = ctx.grid;
      // A mat is an area sensor: its centre is only a label, so the region is what must fit inside the home.
      if (c.placement.mount === 'floor' && c.placement.region) {
        assert.ok(insideShare(ctx, c.placement.region) > 0.9, `${c.id} (${c.tech.id}) reaches outside the home`);
        mats++;
        continue;
      }
      if (!GROUND_MOUNTS.has(c.placement.mount) && c.placement.mount !== 'floor') continue;
      const col = Math.floor(c.placement.pos[0] / g.cellM);
      const row = Math.floor(c.placement.pos[1] / g.cellM);
      const inside = col >= 0 && row >= 0 && col < g.cols && row < g.rows;
      assert.ok(inside, `${c.id} (${c.tech.id}) lies outside the grid`);
      assert.equal(g.kind[row * g.cols + col], CELL_WALK, `${c.id} (${c.tech.id}) is not on walkable ground`);
      points++;
    }
    assert.ok(points > 50, `point sensors: ${points}`);
    assert.ok(mats > 5, `mats: ${mats}`);
    assert.equal(new Set(candidates.map((c) => c.id)).size, candidates.length, 'candidate ids are unique');
    assert.ok(candidates.every((c) => c.costCny >= 0));
  }
});

test('F3-01 windows only get a portal sensor where an intruder could climb in', () => {
  // One-bedroom: every window is an entry (living room, bedroom, kitchen) plus the front door, so all 8 openings count.
  // Two-bedroom: the bathroom and balcony windows are the two openings nobody climbs through, so 12 of 14 count.
  const expected: Array<[Scene, number]> = [[oneBedroomScene(), 8], [twoBedroomScene(), 12]];
  for (const [base, count] of expected) {
    const scene = home(base);
    const { candidates } = generateCandidates(scene, buildContext(scene, 0.5), eligibleTechnologies(scene));
    const portals = candidates.filter((c) => c.tech.id === 'door-contact');
    assert.equal(portals.length, count, `${scene.id}: ${portals.length} portal sensors`);
    for (const c of portals) {
      const onWall = scene.walls.some((w) => w.opening && Math.hypot((w.a[0] + w.b[0]) / 2 - c.placement.pos[0], (w.a[1] + w.b[1]) / 2 - c.placement.pos[1]) < 1e-6);
      assert.ok(onWall, `${c.id} is not at the middle of an opening`);
    }
  }
});

test('F3-01 every WiFi sensing receiver pairs with the router, within the link length its technology allows', () => {
  const scene = home(oneBedroomScene());
  const router = scene.interference.find((s) => s.kind === 'wifi-ap')?.pos;
  assert.ok(router, 'the one-bedroom home has a router');
  const { candidates, warnings } = generateCandidates(scene, buildContext(scene, 0.5), eligibleTechnologies(scene));
  assert.ok(!warnings.some((w) => w.includes('路由器')), 'with a router present the link warning is not raised');
  const receivers = candidates.filter((c) => c.placement.mount === 'link-rx');
  assert.ok(receivers.length > 0);
  for (const c of receivers) {
    assert.deepEqual(c.partner, router, `${c.id} must listen to the router`);
    const length = Math.hypot(c.placement.pos[0] - router[0], c.placement.pos[1] - router[1]);
    const max = c.tech.coverage.type === 'link' ? c.tech.coverage.maxLinkM : 0;
    assert.ok(length >= 1.5 && length <= max, `${c.id}: link ${length.toFixed(2)} m, limit ${max} m`);
  }
});

test('F3-01 anchor-based technology is named in a warning and yields no candidates', () => {
  const scene = home(oneBedroomScene());
  const { candidates, warnings } = generateCandidates(scene, buildContext(scene, 0.5), eligibleTechnologies(scene));
  assert.ok(candidates.every((c) => c.tech.coverage.type !== 'anchor'));
  assert.ok(warnings.some((w) => w.includes('协同定位')));
});
