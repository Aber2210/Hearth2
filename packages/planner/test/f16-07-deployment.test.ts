// F16-07: deployment card (corner-relative steps, BOM range, route) and acceptance deviation write-back/replan.
import test from 'node:test';
import assert from 'node:assert/strict';
import { deploymentCard, evaluateAcceptance, plan } from '@hearth/planner';
import { Scene, benchmarkHome, type Point } from '@hearth/spec';

test('F16-07 deployment card has corner-relative steps, tolerances, routing, BOM range, power and route', () => {
  const scene = benchmarkHome('H1');
  const result = plan(scene, { coarseCellM: 1, fineCellM: 0.5 }).plan;
  assert.ok(result.placements.length > 0);
  const card = deploymentCard(scene, result, { family: 'fusion' });
  assert.equal(card.sceneId, scene.id);
  assert.equal(card.family, 'fusion');
  assert.equal(card.items.length, result.placements.length);
  for (const item of card.items) {
    assert.ok(item.installMethod.length > 0);
    assert.ok(item.routing.length > 0);
    assert.ok(item.toleranceM >= 0);
    assert.ok(item.toleranceDeg >= 0);
    assert.ok(item.heightM >= 0);
    assert.ok(item.power.watts >= 0);
    if (item.roomId) {
      const room = scene.rooms.find((candidate) => candidate.id === item.roomId);
      assert.ok(room);
      if (item.corner) {
        assert.ok(['nw', 'ne', 'sw', 'se'].includes(item.corner.id));
        assert.ok(item.corner.dxM >= 0 && item.corner.dyM >= 0);
        const xs = room.polygon.map((point) => point[0]);
        const ys = room.polygon.map((point) => point[1]);
        assert.ok(item.corner.dxM <= Math.max(...xs) - Math.min(...xs) + 1e-6);
        assert.ok(item.corner.dyM <= Math.max(...ys) - Math.min(...ys) + 1e-6);
      }
    }
  }
  assert.equal(card.bom.length, result.bom.length);
  assert.ok(card.totalCostRangeCny[0] <= card.totalCostRangeCny[1]);
  assert.ok(card.totalCostRangeCny[0] <= result.totalCostCny + 1e-6);
  assert.ok(result.totalCostCny <= card.totalCostRangeCny[1] + 1e-6);
  assert.ok(card.installMinutes > 0);
  assert.ok(card.powerWattsTotal >= 0);
  for (const line of card.bom) {
    assert.ok(line.unitCostRangeCny[0] <= line.unitCostRangeCny[1]);
    assert.ok(line.hardwareRangeCny[0] <= line.hardwareRangeCny[1]);
    assert.ok(line.installMinutes >= 0);
  }
  const routedRooms = new Set(card.route.filter((point) => point.kind === 'room').map((point) => point.roomId));
  for (const room of scene.rooms) assert.ok(routedRooms.has(room.id));
  assert.ok(card.route.length >= scene.rooms.length);
  assert.ok(card.route.every((point) => point.check.length > 0));
});

test('F16-07 acceptance verifies positions, writes back calibration and triggers replan on deviation', () => {
  const scene = benchmarkHome('H1');
  const result = plan(scene, { coarseCellM: 1, fineCellM: 0.5 }).plan;
  const card = deploymentCard(scene, result);
  assert.ok(card.items.length > 0);
  const exact = card.items.map((item) => ({
    placementId: item.placementId, measuredPos: [item.pos[0], item.pos[1]] as Point, measuredHeightM: item.heightM,
  }));
  const ok = evaluateAcceptance(scene, card, exact);
  assert.equal(ok.accepted, true);
  assert.equal(ok.triggersReplan, false);
  assert.equal(ok.deviations.some((item) => item.exceedsTolerance), false);
  assert.equal(ok.scene.provenance['replan.triggered'], undefined);
  const firstId = card.items[0]?.placementId ?? '';
  assert.equal(ok.scene.provenance[`calibration.placement.${firstId}`]?.source, 'calibration');
  assert.equal(ok.scene.provenance[`calibration.placement.${firstId}`]?.confidence, 0.9);

  const target = card.items.find((item) => item.toleranceM > 0);
  assert.ok(target);
  const readings = card.items.map((item) => item.placementId === target.placementId
    ? { placementId: item.placementId, measuredPos: [item.pos[0] + item.toleranceM + 0.05, item.pos[1]] as Point, measuredHeightM: item.heightM }
    : { placementId: item.placementId, measuredPos: [item.pos[0], item.pos[1]] as Point, measuredHeightM: item.heightM });
  const bad = evaluateAcceptance(scene, card, readings);
  assert.equal(bad.accepted, false);
  assert.equal(bad.triggersReplan, true);
  assert.ok(bad.reason?.includes(target.placementId));
  const deviation = bad.deviations.find((item) => item.placementId === target.placementId && item.kind === 'position');
  assert.ok(deviation && deviation.exceedsTolerance);
  assert.ok(Math.abs(deviation.deltaM - (target.toleranceM + 0.05)) < 1e-6);
  assert.equal(bad.scene.provenance[`calibration.placement.${target.placementId}`]?.confidence, 0.3);
  assert.ok(bad.scene.provenance['replan.triggered']?.note?.includes(target.placementId));
  assert.equal(Scene.safeParse(bad.scene).success, true);
  const replanned = plan(bad.scene, { coarseCellM: 1, fineCellM: 0.5 }).plan;
  assert.equal(replanned.sceneId, scene.id);
  assert.equal(bad.scene.provenance['replan.triggered']?.source, 'calibration');

  const missing = evaluateAcceptance(scene, card, []);
  assert.equal(missing.accepted, false);
  assert.equal(missing.triggersReplan, false);
  assert.equal(missing.deviations.filter((item) => item.kind === 'missing').length, card.items.length);
  assert.equal(missing.scene.provenance[`calibration.placement.${firstId}`]?.confidence, 0.5);
});
