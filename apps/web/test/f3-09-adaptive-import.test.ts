// F3-09 adaptive 3D result JSON import (WU-202): validate exported result/options for the current scene,
// rebuild a clean result object and reject malformed or foreign-scene files with Chinese errors.
import assert from 'node:assert/strict';
import test from 'node:test';
import type { Adaptive3DResult } from '@hearth/planner';
import { makePlacement, oneBedroomScene, type Scene } from '@hearth/spec';
import {
  adaptiveResultToPlan, parseAdaptiveResultImport, serializeAdaptiveResult,
} from '../src/planner/adaptive.ts';

const volume = {
  cellM: 0.25, cols: 28, rows: 27, layers: 11, heightM: 2.7,
  totalVoxels: 28 * 27 * 11, wallVoxels: 100, furnitureVoxels: 50, airVoxels: 5000,
};

function sampleResult(scene: Scene): Adaptive3DResult {
  const fall = scene.requirements.find((req) => req.capability === 'fall');
  assert.ok(fall);
  return {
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
    warnings: ['测试警告'],
    volume,
    elapsedMs: 42,
  };
}

test('F3-09 adaptive result JSON imports with options, clean copies and a valid Plan (WU-202)', () => {
  const scene = oneBedroomScene();
  const result = sampleResult(scene);
  const options = { cellM: 0.5, budgetCny: 800, maxSensors: 4, minGain: 0.01 };
  const text = serializeAdaptiveResult(scene, result, options);
  const parsed = parseAdaptiveResultImport(text, scene);
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;
  assert.deepEqual(parsed.result, result);
  assert.deepEqual(parsed.options, options);
  assert.notEqual(parsed.result, result, 'import rebuilds a fresh result');
  assert.notEqual(parsed.result.placements[0], result.placements[0]);
  const plan = adaptiveResultToPlan(scene, parsed.result);
  assert.equal(plan.sceneId, scene.id);
  assert.equal(plan.totalCostCny, 990);
  assert.equal(plan.placements[0]?.id, 'mmw-1');
  assert.equal(plan.bom[0]?.techId, 'mmwave-fmcw');
  assert.equal(plan.requirements[0]?.requirementId, result.requirements[0]?.requirementId);

  const bare = parseAdaptiveResultImport(serializeAdaptiveResult(scene, result), scene);
  assert.equal(bare.ok, true);
  if (bare.ok) {
    assert.equal(bare.options, undefined);
    assert.deepEqual(bare.result, result);
  }

  const raw = JSON.parse(text) as {
    options: Record<string, unknown>;
    result: { extra?: string; placements: Array<Record<string, unknown>> };
  };
  raw.options.extra = 'x';
  raw.result.extra = 'y';
  raw.result.placements[0]!.extra = 'z';
  const cleaned = parseAdaptiveResultImport(JSON.stringify(raw), scene);
  assert.equal(cleaned.ok, true);
  if (cleaned.ok) {
    assert.deepEqual(cleaned.options, options, 'unknown option fields are dropped');
    assert.deepEqual(cleaned.result, result, 'unknown result fields are dropped');
    assert.equal('extra' in (cleaned.result as unknown as Record<string, unknown>), false);
    assert.equal('extra' in (cleaned.result.placements[0] as unknown as Record<string, unknown>), false);
  }
});

test('F3-09 adaptive result import rejects malformed or foreign-scene files (WU-202)', () => {
  const scene = oneBedroomScene();
  const result = sampleResult(scene);
  const text = serializeAdaptiveResult(scene, result);
  const errorOf = (input: string, target: Scene = scene): string => {
    const parsed = parseAdaptiveResultImport(input, target);
    assert.equal(parsed.ok, false, `expected failure for ${input.slice(0, 40)}`);
    return parsed.ok ? '' : parsed.error;
  };

  assert.match(errorOf(''), /为空/);
  assert.match(errorOf('   '), /为空/);
  assert.match(errorOf('{'), /JSON/);
  assert.match(errorOf('[]'), /结构/);
  assert.match(errorOf('x'.repeat(2_000_001)), /上限/);
  assert.match(errorOf(text, { ...scene, id: 'other-scene' }), /不属于当前场景/);

  type Raw = {
    schemaVersion?: unknown;
    sceneId?: unknown;
    options?: unknown;
    result?: Record<string, unknown>;
  };
  const mutate = (fn: (raw: Raw) => void): string => {
    const raw = JSON.parse(text) as Raw;
    fn(raw);
    return errorOf(JSON.stringify(raw));
  };

  assert.match(mutate((raw) => { raw.schemaVersion = 2; }), /版本/);
  assert.match(mutate((raw) => { raw.schemaVersion = '1'; }), /版本/);
  assert.match(mutate((raw) => { raw.sceneId = 42; }), /不属于当前场景/);
  assert.match(mutate((raw) => { delete raw.result; }), /缺少三维自适应结果/);
  assert.match(mutate((raw) => { raw.options = null; }), /参数/);
  assert.match(mutate((raw) => { raw.options = { cellM: 0.05 }; }), /参数/);
  assert.match(mutate((raw) => { raw.options = { minGain: 1.5 }; }), /参数/);
  assert.match(mutate((raw) => { raw.options = { budgetCny: 10.5 }; }), /参数/);
  assert.match(mutate((raw) => { raw.options = { maxSensors: 0 }; }), /参数/);
  assert.match(mutate((raw) => { raw.options = { maxSensors: 65 }; }), /参数/);
  assert.match(mutate((raw) => { raw.result!.placements = 'x'; }), /布点/);
  assert.match(mutate((raw) => { raw.result!.placements = [{ id: 'broken' }]; }), /布点/);
  assert.match(mutate((raw) => { raw.result!.steps = [{ placementId: 1 }]; }), /步骤/);
  assert.match(mutate((raw) => { raw.result!.requirements = [{ requirementId: 'a', capability: 'nope', zoneId: 'living' }]; }), /需求/);
  assert.match(mutate((raw) => {
    raw.result!.requirements = [{ requirementId: 'a', capability: 'fall', zoneId: 'living', weight: 1, targetCount: 1, ratio: 0.5, satisfaction: 'x' }];
  }), /需求/);
  assert.match(mutate((raw) => { raw.result!.volume = { ...(raw.result!.volume as object), cellM: null }; }), /体素摘要/);
  assert.match(mutate((raw) => { raw.result!.objective = 'x'; }), /统计数值/);
  assert.match(mutate((raw) => { raw.result!.warnings = [1]; }), /警告/);
  assert.match(mutate((raw) => { raw.result!.warnings = 'none'; }), /警告/);
});
