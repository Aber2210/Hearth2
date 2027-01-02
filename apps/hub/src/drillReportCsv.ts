// Server-side CSV export of ended drill evaluation reports (F14-02 / WU-193 / WU-195): same 16 columns as the
// Web panel export, RFC 4180 quoting and CRLF rows, with the same result/drill/time/search filters as the panel.
import type { DrillReport } from '@hearth/protocol';
import { DRILLS } from '@hearth/spec';

export const DRILL_REPORT_CSV_HEADER = [
  'drillId', 'name', 'mode', 'expectAlert', 'startedAt', 'endedAt', 'reason', 'durationS', 'elapsedS',
  'expectedRaises', 'falsePositives', 'falsePositiveTypes', 'recall', 'latencyS', 'pass', 'alerts',
] as const;

export type DrillReportCsvResult = 'all' | 'pass' | 'fail';
export type DrillReportCsvWindow = 'all' | '24h' | '7d';

export interface DrillReportCsvFilter {
  result: DrillReportCsvResult;
  drill: string | null;
  window: DrillReportCsvWindow;
  q: string;
}

const WINDOW_MS: Record<Exclude<DrillReportCsvWindow, 'all'>, number> = {
  '24h': 24 * 60 * 60 * 1000, '7d': 7 * 24 * 60 * 60 * 1000,
};

const csvCell = (value: string | number | boolean | null): string => {
  if (value === null) return '';
  const text = String(value);
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
};

/** Parse the optional export query: result=all|pass|fail, drill=<known id>, window=all|24h|7d, q=keywords. */
export function parseDrillReportCsvQuery(params: URLSearchParams): { ok: true; filter: DrillReportCsvFilter } | { ok: false; error: string } {
  const resultText = (params.get('result') ?? '').trim() || 'all';
  if (resultText !== 'all' && resultText !== 'pass' && resultText !== 'fail') {
    return { ok: false, error: 'result 只能是 all、pass 或 fail' };
  }
  const drillText = (params.get('drill') ?? '').trim();
  if (drillText !== '' && !DRILLS.some((entry) => entry.scenario.id === drillText)) {
    return { ok: false, error: `未知演练：${drillText}` };
  }
  const windowText = (params.get('window') ?? '').trim() || 'all';
  if (windowText !== 'all' && windowText !== '24h' && windowText !== '7d') {
    return { ok: false, error: 'window 只能是 all、24h 或 7d' };
  }
  return {
    ok: true,
    filter: {
      result: resultText,
      drill: drillText === '' ? null : drillText,
      window: windowText,
      q: (params.get('q') ?? '').trim(),
    },
  };
}

const inWindow = (endedAt: string, window: DrillReportCsvWindow, referenceIso: string): boolean => {
  if (window === 'all') return true;
  const ended = Date.parse(endedAt);
  const reference = Date.parse(referenceIso);
  if (!Number.isFinite(ended) || !Number.isFinite(reference)) return false;
  return reference - ended <= WINDOW_MS[window];
};

/** Filter finished reports with the same semantics as the Web history panel, preserving newest-first order. */
export function selectDrillReportsForCsv(
  reports: readonly DrillReport[],
  filter: DrillReportCsvFilter,
  referenceIso: string,
): DrillReport[] {
  const terms = filter.q.toLowerCase().split(/\s+/).filter((term) => term !== '');
  return reports.filter((report) => {
    if (filter.drill !== null && report.drillId !== filter.drill) return false;
    if (filter.result === 'pass' && !report.pass) return false;
    if (filter.result === 'fail' && report.pass) return false;
    if (!inWindow(report.endedAt, filter.window, referenceIso)) return false;
    if (terms.length === 0) return true;
    const haystack = [
      report.drillId, report.name, report.reason, report.expectAlert, report.mode,
      ...report.falsePositiveTypes, ...report.alerts.map((alert) => alert.type),
    ].join(' ').toLowerCase();
    return terms.every((term) => haystack.includes(term));
  });
}

/** CSV rows for the given reports in the supplied order (newest first from the tracker). */
export function serializeDrillReportsCsv(reports: readonly DrillReport[]): string {
  const rows: string[] = [DRILL_REPORT_CSV_HEADER.join(',')];
  for (const report of reports) {
    const alerts = report.alerts.map((alert) => `${alert.type}:${alert.count}@${alert.firstAtS}`).join(';');
    rows.push([
      report.drillId, report.name, report.mode, report.expectAlert, report.startedAt, report.endedAt, report.reason,
      report.durationS, report.elapsedS, report.expectedRaises, report.falsePositives,
      report.falsePositiveTypes.join(';'), report.recall, report.latencyS, report.pass, alerts,
    ].map((value) => csvCell(value)).join(','));
  }
  return `${rows.join('\r\n')}\r\n`;
}
