// F3-09 adaptive 3D planner UI helpers (WU-155): parameter form parsing/validation, Chinese parameter summary
// and the exportable JSON (options + raw result + schema-valid Plan projection). Pure helpers, no DOM needed.
import assert from 'node:assert/strict';
import test from 'node:test';
import type { Adaptive3DResult } from '@hearth/planner';
import { Plan, makePlacement, oneBedroomScene } from '@hearth/spec';
import {
  DEFAULT_ADAPTIVE_ASK, describeAdaptiveOptions, parseAdaptiveAsk, serializeAdaptiveResult, type AdaptiveAsk,
} from '../src/planner/adaptive.ts';

const volume = {
  cellM: 0.25, cols: 28, rows: 27, layers: 11, heightM: 2.7,
  totalVoxels: 28 * 27 * 11, wallVoxels: 100, furnitureVoxels: 50, airVoxels: 5000,
};

test('F3-09 adaptive parameter form validates overrides and builds worker options (WU-155)', () => {
  const defaults = parseAdaptiveAsk(DEFAULT_ADAPTIVE_ASK);
  assert.equal(defaults.ok, true);
  if (defaults.ok) assert.deepEqual(defaults.options, { cellM: 0.25, minGain: 0.004 });
  assert.deepEqual(DEFAULT_ADAPTIVE_ASK, { cellM: 0.25, budgetCny: '', maxSensors: '', minGain: 0.004 });

  const custom = parseAdaptiveAsk({ cellM: 0.5, budgetCny: ' 800 ', maxSensors: ' 4 ', minGain: 0.01 });
  assert.equal(custom.ok, true);
  if (custom.ok) assert.deepEqual(custom.options, { cellM: 0.5, minGain: 0.01, budgetCny: 800, maxSensors: 4 });
  const zeroBudget = parseAdaptiveAsk({ ...DEFAULT_ADAPTIVE_ASK, budgetCny: '0' });
  assert.equal(zeroBudget.ok, true);
  if (zeroBudget.ok) assert.equal(zeroBudget.options.budgetCny, 0);

  const invalid: [AdaptiveAsk, RegExp][] = [
    [{ ...DEFAULT_ADAPTIVE_ASK, cellM: 0.05 }, /体素网格/],
    [{ ...DEFAULT_ADAPTIVE_ASK, cellM: 3 }, /体素网格/],
    [{ ...DEFAULT_ADAPTIVE_ASK, cellM: Number.NaN }, /体素网格/],
    [{ ...DEFAULT_ADAPTIVE_ASK, minGain: -0.1 }, /最小增益/],
    [{ ...DEFAULT_ADAPTIVE_ASK, minGain: 1.5 }, /最小增益/],
    [{ ...DEFAULT_ADAPTIVE_ASK, budgetCny: '-1' }, /预算/],
    [{ ...DEFAULT_ADAPTIVE_ASK, budgetCny: '100.5' }, /预算/],
    [{ ...DEFAULT_ADAPTIVE_ASK, budgetCny: '10000001' }, /预算/],
    [{ ...DEFAULT_ADAPTIVE_ASK, maxSensors: '0' }, /设备上限/],
    [{ ...DEFAULT_ADAPTIVE_ASK, maxSensors: '65' }, /设备上限/],
    [{ ...DEFAULT_ADAPTIVE_ASK, maxSensors: '2.5' }, /设备上限/],
  ];
  for (const [ask, pattern] of invalid) {
    const parsed = parseAdaptiveAsk(ask);
    assert.equal(parsed.ok, false, JSON.stringify(ask));
    if (!parsed.ok) assert.match(parsed.error, pattern);
  }

  assert.equal(describeAdaptiveOptions({}), '参数：体素 0.25 米 · 预算 沿用方案 · 设备上限 沿用方案 · 最小增益 0.004');
  assert.equal(
    describeAdaptiveOptions({ cellM: 0.5, budgetCny: 800, maxSensors: 4, minGain: 0.01 }),
    '参数：体素 0.50 米 · 预算 ¥800 · 设备上限 4 台 · 最小增益 0.01',
  );
});

test('F3-09 adaptive JSON export carries options, raw result and a schema-valid Plan (WU-155)', () => {
  const scene = oneBedroomScene();
  const fall = scene.requirements.find((req) => req.capability === 'fall');
  assert.ok(fall);
  const result: Adaptive3DResult = {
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
  const options = { cellM: 0.5, budgetCny: 800, maxSensors: 4, minGain: 0.01 };
  const serialized = serializeAdaptiveResult(scene, result, options);
  assert.equal(serializeAdaptiveResult(scene, result, options), serialized, 'export is deterministic');
  const parsed = JSON.parse(serialized) as {
    schemaVersion: number; sceneId: string; options?: unknown; result: Adaptive3DResult; plan: unknown;
  };
  assert.equal(parsed.schemaVersion, 1);
  assert.equal(parsed.sceneId, scene.id);
  assert.deepEqual(parsed.options, options);
  assert.equal(parsed.result.objective, 0.2);
  assert.equal(parsed.result.placements.length, 1);
  assert.equal(parsed.result.placements[0]?.techId, 'mmwave-fmcw');
  assert.deepEqual(parsed.result.warnings, ['测试警告']);
  const plan = Plan.parse(parsed.plan);
  assert.equal(plan.sceneId, scene.id);
  assert.equal(plan.totalCostCny, 990);
  assert.equal(plan.placements[0]?.id, 'mmw-1');
  assert.equal(plan.placements[0]?.techId, 'mmwave-fmcw');
  assert.equal(plan.bom[0]?.techId, 'mmwave-fmcw');
  assert.equal(plan.bom[0]?.unitCostCny, 950);
  assert.equal(plan.requirements[0]?.requirementId, fall.id);
  assert.ok(Math.abs((plan.requirements[0]?.meanLevel ?? 0) - 0.25 * fall.minLevel) < 1e-9);

  const bare = JSON.parse(serializeAdaptiveResult(scene, result)) as Record<string, unknown>;
  assert.equal('options' in bare, false);
  assert.equal(bare.schemaVersion, 1);
  assert.equal(Plan.parse(bare.plan).placements.length, 1);
});
