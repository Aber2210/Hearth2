// Plan BOM CSV export (F2-02 / F2-04 / F3-09 / WU-226): equipment lines with quantities, unit costs,
// area-priced totals and per-line total matching PlanReport.
import type { Plan } from '@hearth/spec';

/** Fixed download name for the plan BOM CSV (WU-226). */
export const PLAN_BOM_CSV_FILE = 'plan-bom.csv';

/** Columns of the plan BOM CSV (WU-226). */
export const PLAN_BOM_CSV_HEADER = [
  'tech_id', 'tech_name', 'qty', 'area_m2', 'unit_cost_cny', 'install_cny', 'line_total_cny',
] as const;

const csvCell = (value: string | number): string => {
  const text = String(value);
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
};

/** Per-line total: unit cost × (area for per-m² lines, else quantity) + the line's installation total. The
 * planner already sums `installCny` over the line's devices, so it is never multiplied by the quantity (WU-276). */
export function planBomLineTotal(
  line: Pick<Plan['bom'][number], 'qty' | 'unitCostCny' | 'installCny' | 'areaM2'>,
): number {
  return line.unitCostCny * (line.areaM2 ?? line.qty) + line.installCny;
}

/** CSV of the BOM in plan order (WU-226): missing area_m2 becomes empty; CRLF rows plus a trailing CRLF. */
export function serializePlanBomCsv(
  plan: Pick<Plan, 'bom'>,
  techName: (techId: string) => string = (techId) => techId,
): string {
  const rows: string[] = [PLAN_BOM_CSV_HEADER.join(',')];
  for (const line of plan.bom) {
    rows.push([
      line.techId, techName(line.techId), line.qty, line.areaM2 ?? '', line.unitCostCny, line.installCny, planBomLineTotal(line),
    ].map((value) => csvCell(value)).join(','));
  }
  return `${rows.join('\r\n')}\r\n`;
}
