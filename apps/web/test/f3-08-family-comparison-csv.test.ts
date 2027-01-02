// F16-05 family six-dimension comparison CSV export (WU-218): header columns, plan row order/flags,
// skipped-family placeholder rows, RFC 4180 quoting and CRLF endings.
import assert from 'node:assert/strict';
import test from 'node:test';
import type { ArgumentReport, FamilyComparison, PlanArgument } from '@hearth/planner';
import {
  FAMILY_COMPARISON_CSV_FILE, FAMILY_COMPARISON_CSV_HEADER, serializeFamilyComparisonCsv,
} from '../src/planner/familyComparison.ts';

const plan = (patch: Partial<PlanArgument> = {}): PlanArgument => ({
  id: 'fusion:fusion-p1',
  family: 'fusion',
  rank: 1,
  variant: 'fusion',
  signature: 'sig',
  plan: {} as PlanArgument['plan'],
  sixDim: { satisfaction: 0.8, coverage: 0.75, costCny: 1234.5, privacy: 0.9, installComplexity: 2.25, confidence: 0.7 },
  recommendationScore: 0.82,
  pareto: true,
  recommended: true,
  reasons: [],
  vetoes: [],
  concerns: [],
  ...patch,
});

const family = (patch: Partial<FamilyComparison> = {}): FamilyComparison => ({
  family: 'fusion',
  label: '多模态融合',
  status: 'ok',
  techIds: ['mmw', 'pir'],
  plans: [plan()],
  paretoIds: ['fusion:fusion-p1'],
  recommendedPlanId: 'fusion:fusion-p1',
  rejected: 0,
  ...patch,
});

const report = (families: FamilyComparison[]): Pick<ArgumentReport, 'families'> => ({ families });

test('F3-08 family comparison CSV exports each plan row in report order with flags and six-dim scores (WU-218)', () => {
  assert.equal(FAMILY_COMPARISON_CSV_FILE, 'family-comparison.csv');
  assert.equal(
    FAMILY_COMPARISON_CSV_HEADER.join(','),
    'family,family_label,status,reason,plan_id,variant,recommended,pareto,feasible,comparison_score,satisfaction,coverage,cost_cny,privacy,install_complexity,confidence,vetoes,concerns',
  );
  const data = report([
    family({
      plans: [
        plan({ id: 'fusion:fusion-p1', variant: 'fusion', recommended: true, pareto: true, vetoes: [], concerns: ['需复核'] }),
        plan({
          id: 'fusion:fusion-p2', variant: 'fusion-b', recommended: false, pareto: false, vetoes: ['超预算'],
          recommendationScore: 0.61, concerns: [],
          sixDim: { satisfaction: 0.7, coverage: 0.6, costCny: 900, privacy: 0.8, installComplexity: 1.5, confidence: 0.65 },
        }),
      ],
    }),
  ]);
  const csv = serializeFamilyComparisonCsv(data);
  const lines = csv.split('\r\n');
  assert.equal(lines.length, 4, 'header + two plan rows + trailing empty segment');
  assert.equal(lines[0], FAMILY_COMPARISON_CSV_HEADER.join(','));
  assert.equal(lines[1], 'fusion,多模态融合,ok,,fusion:fusion-p1,fusion,yes,yes,yes,0.82,0.8,0.75,1234.5,0.9,2.25,0.7,,需复核');
  assert.equal(lines[2], 'fusion,多模态融合,ok,,fusion:fusion-p2,fusion-b,no,no,no,0.61,0.7,0.6,900,0.8,1.5,0.65,超预算,');
  assert.equal(lines[3], '');
  assert.equal(csv.endsWith('\r\n'), true);
  assert.equal(csv.endsWith('\r\n\r\n'), false);
  assert.equal(csv, serializeFamilyComparisonCsv(data), 'deterministic');
});

test('F3-08 family comparison CSV handles skipped families, quoting and empty inputs (WU-218)', () => {
  assert.equal(serializeFamilyComparisonCsv(report([])), `${FAMILY_COMPARISON_CSV_HEADER.join(',')}\r\n`);
  const data = report([
    family({
      family: 'camera', label: '客厅, "相机"', status: 'skipped', reason: '缺\n数据',
      plans: [], recommendedPlanId: undefined,
    }),
    family({
      family: 'fusion', label: '融合',
      plans: [plan({ id: 'fusion:p1', variant: 'a,b', vetoes: ['超预算, 隐私'], concerns: ['含"引号"'] })],
    }),
  ]);
  const before = JSON.stringify(data);
  const csv = serializeFamilyComparisonCsv(data);
  const lines = csv.split('\r\n');
  assert.equal(lines.length, 4);
  assert.equal(
    lines[1],
    ['camera', '"客厅, ""相机"""', 'skipped', '"缺\n数据"', ...Array(14).fill('')].join(','),
    'skipped family keeps four metadata cells plus fourteen empty plan cells',
  );
  assert.equal(
    lines[2],
    [
      'fusion', '融合', 'ok', '', 'fusion:p1', '"a,b"', 'yes', 'yes', 'no', '0.82', '0.8', '0.75', '1234.5',
      '0.9', '2.25', '0.7', '"超预算, 隐私"', '"含""引号"""',
    ].join(','),
    'commas and quotes are RFC 4180 escaped',
  );
  assert.equal(JSON.stringify(data), before, 'input report is not mutated');
});
