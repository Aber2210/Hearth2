// Solution-family six-dimension comparison CSV export (F16-05 / WU-218): one row per family plan,
// plus a placeholder row for skipped/empty families; RFC 4180 quoting with CRLF rows.
import type { ArgumentReport, FamilyComparison, PlanArgument } from '@hearth/planner';

/** Fixed download name for the family comparison CSV (WU-218). */
export const FAMILY_COMPARISON_CSV_FILE = 'family-comparison.csv';

/** Columns of the family comparison table (WU-218). */
export const FAMILY_COMPARISON_CSV_HEADER = [
  'family', 'family_label', 'status', 'reason', 'plan_id', 'variant', 'recommended', 'pareto', 'feasible',
  'comparison_score', 'satisfaction', 'coverage', 'cost_cny', 'privacy', 'install_complexity', 'confidence',
  'vetoes', 'concerns',
] as const;

const EMPTY_PLAN_CELLS: Array<string | number> = Array.from(
  { length: FAMILY_COMPARISON_CSV_HEADER.length - 4 },
  () => '',
);

const csvCell = (value: string | number): string => {
  const text = String(value);
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
};

const flag = (value: boolean): string => (value ? 'yes' : 'no');

const planCells = (plan: PlanArgument): Array<string | number> => [
  plan.id, plan.variant, flag(plan.recommended), flag(plan.pareto), flag(plan.vetoes.length === 0),
  plan.recommendationScore, plan.sixDim.satisfaction, plan.sixDim.coverage, plan.sixDim.costCny,
  plan.sixDim.privacy, plan.sixDim.installComplexity, plan.sixDim.confidence,
  plan.vetoes.join('；'), plan.concerns.join('；'),
];

const familyCells = (family: FamilyComparison): Array<string | number> => [
  family.family, family.label, family.status, family.reason ?? '',
];

/**
 * CSV of every family's plans in report order (WU-218): skipped/empty families keep one row with
 * family/label/status/reason and empty plan cells; CRLF rows plus a trailing CRLF, no input mutation.
 */
export function serializeFamilyComparisonCsv(report: Pick<ArgumentReport, 'families'>): string {
  const rows: string[] = [FAMILY_COMPARISON_CSV_HEADER.join(',')];
  for (const family of report.families) {
    const base = familyCells(family);
    if (family.plans.length === 0) {
      rows.push([...base, ...EMPTY_PLAN_CELLS].map((value) => csvCell(value)).join(','));
      continue;
    }
    for (const plan of family.plans) {
      rows.push([...base, ...planCells(plan)].map((value) => csvCell(value)).join(','));
    }
  }
  return `${rows.join('\r\n')}\r\n`;
}
