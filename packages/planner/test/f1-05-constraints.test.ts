// F1-05: when drilling is not allowed, no wall/ceiling candidate (or chosen placement) may be used.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { availableTechs } from '@hearth/catalog';
import { buildContext } from '@hearth/physics';
import { generateCandidates } from '../src/candidates.ts';
import { plan } from '../src/index.ts';
import { oneBedroomScene } from '@hearth/spec';

test('F1-05 allowDrilling=false removes wall and ceiling candidates and explains why', () => {
  const scene = oneBedroomScene();
  const ctx = buildContext(scene, 0.5);
  const techs = availableTechs({ includeResearch: false }).filter((t) => t.id !== 'rgb-camera' && t.id !== 'thermal-ir');
  const allowed = generateCandidates(scene, ctx, techs);
  assert.ok(allowed.candidates.some((c) => c.placement.mount === 'wall' || c.placement.mount === 'ceiling'));

  const noDrill = { ...scene, constraints: { ...scene.constraints, allowDrilling: false } };
  const none = generateCandidates(noDrill, buildContext(noDrill, 0.5), techs);
  assert.equal(none.candidates.filter((c) => c.placement.mount === 'wall' || c.placement.mount === 'ceiling').length, 0);
  assert.ok(none.warnings.some((w) => w.includes('不允许打孔')));
  assert.ok(none.candidates.length > 0, 'table/floor/portal/link candidates remain available');
});

test('F1-05 planned placements honour allowDrilling=false', () => {
  const scene = oneBedroomScene();
  const noDrill = { ...scene, constraints: { ...scene.constraints, allowDrilling: false, budgetCny: 5000 } };
  const { plan: result } = plan(noDrill);
  assert.ok(result.placements.length > 0);
  assert.equal(result.placements.filter((p) => p.mount === 'wall' || p.mount === 'ceiling').length, 0);
  assert.ok(result.warnings.some((w) => w.includes('不允许打孔')));
});