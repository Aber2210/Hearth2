// F2-02/F2-04/F3-09 plan BOM CSV export (WU-226): header columns, line order, area-priced totals,
// optional area cell, RFC 4180 quoting and CRLF endings.
import assert from 'node:assert/strict';
import test from 'node:test';
import { plan } from '@hearth/planner';
import { oneBedroomScene, requirementTemplate, type Plan } from '@hearth/spec';
import {
  PLAN_BOM_CSV_FILE, PLAN_BOM_CSV_HEADER, planBomLineTotal, serializePlanBomCsv,
} from '../src/planner/planBomCsv.ts';

const PLAN: Pick<Plan, 'bom'> = {
  bom: [
    { techId: 'mmw', qty: 2, unitCostCny: 800, installCny: 120 },
    { techId: 'mat', qty: 1, areaM2: 12.5, unitCostCny: 200, installCny: 0 },
  ],
};
const names = (id: string): string => (id === 'mmw' ? '毫米波雷达' : id === 'mat' ? '防跌倒地垫, "加厚"' : id);

test('F2 BOM CSV exports every line with quantity, area pricing and line total (WU-226)', () => {
  assert.equal(PLAN_BOM_CSV_FILE, 'plan-bom.csv');
  assert.equal(
    PLAN_BOM_CSV_HEADER.join(','),
    'tech_id,tech_name,qty,area_m2,unit_cost_cny,install_cny,line_total_cny',
  );
  const csv = serializePlanBomCsv(PLAN, names);
  const lines = csv.split('\r\n');
  assert.equal(lines.length, 4, 'header + two BOM lines + trailing empty segment');
  assert.equal(lines[0], PLAN_BOM_CSV_HEADER.join(','));
  // installCny is the line's installation total (WU-276): 800 × 2 + 120, the install fee is not multiplied again.
  assert.equal(lines[1], ['mmw', '毫米波雷达', '2', '', '800', '120', '1720'].join(','));
  assert.equal(lines[2], ['mat', '"防跌倒地垫, ""加厚"""', '1', '12.5', '200', '0', '2500'].join(','));
  assert.equal(lines[3], '');
  assert.equal(csv.endsWith('\r\n'), true);
  assert.equal(csv.endsWith('\r\n\r\n'), false);
  assert.equal(csv, serializePlanBomCsv(PLAN, names), 'deterministic');
});

test('F2 BOM CSV handles line totals, default names and an empty BOM (WU-226)', () => {
  assert.equal(planBomLineTotal({ qty: 3, unitCostCny: 100, installCny: 50 }), 350);
  assert.equal(planBomLineTotal({ qty: 3, areaM2: 2, unitCostCny: 100, installCny: 50 }), 250, 'an area-priced line is priced by its area, not by area × quantity');
  assert.equal(serializePlanBomCsv({ bom: [] }), `${PLAN_BOM_CSV_HEADER.join(',')}\r\n`);
  assert.equal(serializePlanBomCsv({ bom: [] }), `${PLAN_BOM_CSV_HEADER.join(',')}\r\n`, 'deterministic empty');
  const before = JSON.stringify(PLAN);
  const csv = serializePlanBomCsv(PLAN);
  assert.equal(JSON.stringify(PLAN), before, 'input plan BOM is not mutated');
  assert.equal(csv.includes('undefined'), false);
  assert.equal(csv.split('\r\n')[1]?.startsWith('mmw,mmw,2,'), true, 'default tech name falls back to tech id');
  assert.equal(csv.split('\r\n')[1]?.split(',').length, 7, 'first row has 7 columns when no cell needs quoting');
});

test('F2 BOM line totals add up to the plan total: installCny is the line installation total, not a per-unit price (WU-276)', () => {
  const base = oneBedroomScene();
  const planned = plan({ ...base, requirements: requirementTemplate(base, 'both'), constraints: { ...base.constraints, budgetCny: 5000 } }).plan;
  assert.ok(planned.bom.length > 0);
  const lines = planned.bom.reduce((sum, line) => sum + planBomLineTotal(line), 0);
  assert.ok(Math.abs(lines - planned.totalCostCny) < 1e-6, `lines add up to ${lines} but the plan total is ${planned.totalCostCny}`);
});
