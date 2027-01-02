// F14-02 drill evaluation report presentation (WU-162): Chinese outcome, metric, alert and export helpers
// for the latest ended drill round shown on the live page. Pure functions; no DOM or gateway calls.

import type { DrillReport, DrillReportAlert, DrillReportListResponse, DrillReportResponse } from '@hearth/protocol';
import { ALERT_LABEL, EXPECT_LABEL, SEVERITY_LABEL, clock, pct } from './text.ts';

/** One-line verdict: drill name/id, expected alert, pass/fail and why the round ended. */
export function describeDrillReportOutcome(report: DrillReport): string {
  return `${report.name}（${report.drillId}）· ${EXPECT_LABEL[report.expectAlert]} · ${report.pass ? '通过' : '未通过'} · ${report.reason}`;
}

/** False-positive count plus Chinese names of the unexpected alert types (or 无误报). */
export function describeDrillReportFalsePositives(report: DrillReport): string {
  if (report.falsePositives === 0) return '无误报';
  const types = report.falsePositiveTypes.map((type) => ALERT_LABEL[type]).join('、');
  return `误报 ${report.falsePositives} 次（${types === '' ? '未提供类型' : types}）`;
}

/** Elapsed/script seconds, expected raises, false positives, recall and simulated latency. */
export function describeDrillReportMetrics(report: DrillReport): string {
  const recall = report.recall === null ? '阴性对照（不适用）' : pct(report.recall);
  const latency = report.latencyS === null ? '—' : `${report.latencyS} s`;
  return `用时 ${Math.round(report.elapsedS)} s / ${Math.round(report.durationS)} s（${clock(report.elapsedS)} / ${clock(report.durationS)}）；预期触发 ${report.expectedRaises} 次；${describeDrillReportFalsePositives(report)}；召回 ${recall}；延迟 ${latency}`;
}

/** One aggregated alert type: Chinese label, severity, first simulated raise time and total count. */
export function describeDrillReportAlert(alert: DrillReportAlert): string {
  return `${ALERT_LABEL[alert.type]}（${alert.type}）· ${SEVERITY_LABEL[alert.severity]} · 首次 ${alert.firstAtS} s · 共 ${alert.count} 次`;
}

/** Pretty JSON snapshot of the latest report response (schema version, response time and report or null). */
export function serializeDrillReport(response: DrillReportResponse): string {
  return JSON.stringify({ schemaVersion: 1, exportedAt: response.at, report: response.report }, null, 2);
}

/** Newest report in a history response, or null when no round has ended yet (WU-166). */
export function latestDrillReport(response: DrillReportListResponse): DrillReport | null {
  return response.reports[0] ?? null;
}

export const DRILL_REPORT_HISTORY_FILE = 'drill-report-history.json';

/** Message shown after an owner clears the persisted report history (WU-175). */
export function describeDrillReportsCleared(cleared: number): string {
  return cleared === 0 ? '报告历史已为空，无需清除。' : `已清除 ${cleared} 条演练评测报告历史；进行中轮次不受影响。`;
}

/** Message shown after an owner deletes one persisted report history entry (WU-190). */
export function describeDrillReportRemoved(removed: DrillReport, remaining: number): string {
  return `已删除演练评测报告历史「${removed.name}」（${removed.drillId}，${removed.endedAt}）；剩余 ${remaining} 条，进行中轮次不受影响。`;
}

/** Index of the first source report matching a filtered copy's identity (WU-190). */
export function originalDrillReportIndex(reports: readonly DrillReport[], report: DrillReport): number {
  return reports.findIndex((entry) => entry.drillId === report.drillId && entry.endedAt === report.endedAt
    && entry.startedAt === report.startedAt && entry.reason === report.reason);
}

export type DrillReportHistoryFilter = 'all' | 'pass' | 'fail';

export const DRILL_REPORT_FILTER_LABEL: Record<DrillReportHistoryFilter, string> = {
  all: '全部', pass: '通过', fail: '未通过',
};

export type DrillReportTimeWindow = 'all' | '24h' | '7d';

export const DRILL_REPORT_WINDOW_LABEL: Record<DrillReportTimeWindow, string> = {
  all: '全部时间', '24h': '近 24 小时', '7d': '近 7 天',
};

export const DRILL_REPORT_WINDOW_MS: Record<Exclude<DrillReportTimeWindow, 'all'>, number> = {
  '24h': 24 * 60 * 60 * 1000, '7d': 7 * 24 * 60 * 60 * 1000,
};

const inTimeWindow = (endedAt: string, window: DrillReportTimeWindow, referenceIso: string | undefined): boolean => {
  if (window === 'all') return true;
  if (referenceIso === undefined) return false;
  const ended = Date.parse(endedAt);
  const reference = Date.parse(referenceIso);
  if (!Number.isFinite(ended) || !Number.isFinite(reference)) return false;
  return reference - ended <= DRILL_REPORT_WINDOW_MS[window];
};

export interface DrillReportHistoryDrill {
  drillId: string;
  name: string;
  count: number;
}

/** Drill rounds present in the history with counts, sorted by drill id (WU-172). */
export function drillReportHistoryDrills(reports: readonly DrillReport[]): DrillReportHistoryDrill[] {
  const drills = new Map<string, DrillReportHistoryDrill>();
  for (const report of reports) {
    const current = drills.get(report.drillId);
    if (current) current.count += 1;
    else drills.set(report.drillId, { drillId: report.drillId, name: report.name, count: 1 });
  }
  return [...drills.values()].sort((a, b) => a.drillId.localeCompare(b.drillId));
}

const copyReport = (report: DrillReport): DrillReport => ({
  ...report,
  falsePositiveTypes: [...report.falsePositiveTypes],
  alerts: report.alerts.map((alert) => ({ ...alert })),
});

/** Copy reports matching a pass/fail result, optional drill id and optional time window (WU-172/182). */
export function filterDrillReports(
  reports: readonly DrillReport[],
  filter: DrillReportHistoryFilter = 'all',
  drillId: string | null = null,
  window: DrillReportTimeWindow = 'all',
  referenceIso?: string,
): DrillReport[] {
  const drill = drillId === null || drillId === '' ? null : drillId;
  return reports
    .filter((report) => (drill === null || report.drillId === drill)
      && (filter === 'all' || (filter === 'pass' ? report.pass : !report.pass))
      && inTimeWindow(report.endedAt, window, referenceIso))
    .map(copyReport);
}

const normalizeQuery = (query: string): string => query.trim();

/** Keyword search over drillId/name/reason/expectAlert/mode/falsePositiveTypes/alert types; terms AND (WU-183). */
export function searchDrillReports(reports: readonly DrillReport[], query: string): DrillReport[] {
  const terms = normalizeQuery(query).toLowerCase().split(/\s+/).filter((term) => term !== '');
  if (terms.length === 0) return reports.map(copyReport);
  return reports.filter((report) => {
    const haystack = [
      report.drillId, report.name, report.reason, report.expectAlert, report.mode,
      ...report.falsePositiveTypes, ...report.alerts.map((alert) => alert.type),
    ].join(' ').toLowerCase();
    return terms.every((term) => haystack.includes(term));
  }).map(copyReport);
}

/** Sanitized ASCII file-name token for a non-empty search query (fallback `q`; WU-183). */
export function drillReportSearchToken(query: string): string {
  const safe = normalizeQuery(query).toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 24);
  return safe === '' ? 'q' : safe;
}

/** Pretty JSON export of the report history (newest first; optional result/drill/time/search filters; WU-166/172/182/183). */
export function serializeDrillReportHistory(
  response: DrillReportListResponse,
  filter: DrillReportHistoryFilter = 'all',
  drillId: string | null = null,
  window: DrillReportTimeWindow = 'all',
  query = '',
): string {
  const drill = drillId === null || drillId === '' ? null : drillId;
  const search = normalizeQuery(query);
  const reports = searchDrillReports(filterDrillReports(response.reports, filter, drill, window, response.at), search);
  return JSON.stringify({
    schemaVersion: 1,
    exportedAt: response.at,
    ...(filter === 'all' ? {} : { filter }),
    ...(drill === null ? {} : { drillId: drill }),
    ...(window === 'all' ? {} : { window }),
    ...(search === '' ? {} : { search }),
    count: reports.length,
    reports,
  }, null, 2);
}

/** Download name for filtered history exports; drill ids are sanitized to ASCII (WU-172/182/183). */
export function drillReportHistoryFileName(
  filter: DrillReportHistoryFilter = 'all',
  drillId: string | null = null,
  window: DrillReportTimeWindow = 'all',
  query = '',
): string {
  const drill = drillId === null || drillId === '' ? null : drillId;
  const search = normalizeQuery(query);
  const parts: string[] = [];
  if (filter !== 'all') parts.push(filter);
  if (drill !== null) {
    const safe = drill.replace(/[^A-Za-z0-9_-]+/g, '_').replace(/^_+|_+$/g, '');
    parts.push(safe === '' ? 'drill' : safe);
  }
  if (window !== 'all') parts.push(window);
  if (search !== '') parts.push(`search-${drillReportSearchToken(search)}`);
  return parts.length === 0 ? DRILL_REPORT_HISTORY_FILE : `drill-report-history-${parts.join('-')}.json`;
}

/** Stable ASCII download filename derived from the drill id; non-ASCII/unsafe runs collapse to underscores. */
export function drillReportFileName(report: DrillReport): string {
  const safe = report.drillId.replace(/[^A-Za-z0-9_-]+/g, '_').replace(/^_+|_+$/g, '') || 'drill';
  return `drill-report-${safe}.json`;
}

export interface DrillReportSummary {
  drillId: string;
  name: string;
  endedAt: string;
  pass: boolean;
  recall: number | null;
  latencyS: number | null;
  expectedRaises: number;
  falsePositives: number;
  elapsedS: number;
  durationS: number;
}

export interface DrillReportComparison {
  schemaVersion: 1;
  baseline: DrillReportSummary;
  candidate: DrillReportSummary;
  /** Deltas are candidate − baseline; recall/latency are null when either side lacks the value (WU-178). */
  delta: {
    pass: 'improved' | 'regressed' | 'same';
    recall: number | null;
    latencyS: number | null;
    expectedRaises: number;
    falsePositives: number;
    elapsedS: number;
    durationS: number;
  };
}

export const DRILL_REPORT_COMPARISON_FILE = 'drill-report-comparison.json';

export function summarizeDrillReport(report: DrillReport): DrillReportSummary {
  return {
    drillId: report.drillId, name: report.name, endedAt: report.endedAt, pass: report.pass,
    recall: report.recall, latencyS: report.latencyS, expectedRaises: report.expectedRaises,
    falsePositives: report.falsePositives, elapsedS: report.elapsedS, durationS: report.durationS,
  };
}

const round3 = (value: number): number => Math.round(value * 1000) / 1000;

/** Compare a newer round against a baseline round; deltas are candidate − baseline (WU-178). */
export function compareDrillReports(baseline: DrillReport, candidate: DrillReport): DrillReportComparison {
  const pass = !baseline.pass && candidate.pass ? 'improved' : baseline.pass && !candidate.pass ? 'regressed' : 'same';
  return {
    schemaVersion: 1,
    baseline: summarizeDrillReport(baseline),
    candidate: summarizeDrillReport(candidate),
    delta: {
      pass,
      recall: baseline.recall === null || candidate.recall === null ? null : round3(candidate.recall - baseline.recall),
      latencyS: baseline.latencyS === null || candidate.latencyS === null ? null : round3(candidate.latencyS - baseline.latencyS),
      expectedRaises: candidate.expectedRaises - baseline.expectedRaises,
      falsePositives: candidate.falsePositives - baseline.falsePositives,
      elapsedS: round3(candidate.elapsedS - baseline.elapsedS),
      durationS: round3(candidate.durationS - baseline.durationS),
    },
  };
}

/** Baseline index for comparing the latest round: a valid non-latest selection, else the second-newest (WU-178). */
export function drillReportBaselineIndex(reportCount: number, selectedIndex: number | null = null): number | null {
  if (!Number.isInteger(reportCount) || reportCount < 2) return null;
  return selectedIndex !== null && Number.isInteger(selectedIndex) && selectedIndex >= 1 && selectedIndex < reportCount
    ? selectedIndex
    : 1;
}

/** Baseline report for comparing the latest round, or null when fewer than two rounds exist (WU-178). */
export function drillReportComparisonBaseline(
  reports: readonly DrillReport[],
  selectedIndex: number | null = null,
): DrillReport | null {
  const index = drillReportBaselineIndex(reports.length, selectedIndex);
  return index === null ? null : reports[index] ?? null;
}

/** Selected comparison candidate index (valid 0..count-1), defaulting to the latest round 0 (WU-184). */
export function drillReportComparisonCandidateIndex(reportCount: number, selectedIndex: number | null = null): number | null {
  if (!Number.isInteger(reportCount) || reportCount < 2) return null;
  return selectedIndex !== null && Number.isInteger(selectedIndex) && selectedIndex >= 0 && selectedIndex < reportCount ? selectedIndex : 0;
}

/** Baseline index for a chosen candidate: valid non-candidate selection, else the next available round (WU-184). */
export function drillReportComparisonBaselineIndex(
  reportCount: number,
  candidateIndex: number,
  selectedIndex: number | null = null,
): number | null {
  if (!Number.isInteger(reportCount) || reportCount < 2 || !Number.isInteger(candidateIndex) || candidateIndex < 0 || candidateIndex >= reportCount) return null;
  if (selectedIndex !== null && Number.isInteger(selectedIndex) && selectedIndex >= 0 && selectedIndex < reportCount && selectedIndex !== candidateIndex) return selectedIndex;
  return candidateIndex === 0 ? 1 : 0;
}

export interface DrillReportComparisonPair {
  candidateIndex: number;
  baselineIndex: number;
  candidate: DrillReport;
  baseline: DrillReport;
}

/** Any two distinct rounds for comparison; null when fewer than two rounds exist (WU-184). */
export function drillReportComparisonPair(
  reports: readonly DrillReport[],
  candidateSelected: number | null = null,
  baselineSelected: number | null = null,
): DrillReportComparisonPair | null {
  const candidateIndex = drillReportComparisonCandidateIndex(reports.length, candidateSelected);
  if (candidateIndex === null) return null;
  const baselineIndex = drillReportComparisonBaselineIndex(reports.length, candidateIndex, baselineSelected);
  if (baselineIndex === null) return null;
  const candidate = reports[candidateIndex];
  const baseline = reports[baselineIndex];
  return candidate === undefined || baseline === undefined ? null : { candidateIndex, baselineIndex, candidate, baseline };
}

const signed = (value: number): string => `${value > 0 ? '+' : ''}${value}`;

/** Four Chinese comparison lines for the panel and export preview (WU-178/184). */
export function describeDrillReportComparison(comparison: DrillReportComparison): string[] {
  const { baseline, candidate, delta } = comparison;
  const pass = delta.pass === 'improved' ? '未通过 → 通过' : delta.pass === 'regressed' ? '通过 → 未通过' : candidate.pass ? '保持通过' : '保持未通过';
  const recall = delta.recall === null ? '不适用' : `${delta.recall > 0 ? '+' : ''}${Math.round(delta.recall * 100)}%`;
  const latency = delta.latencyS === null ? '不适用' : `${signed(delta.latencyS)} s`;
  return [
    `基准：${baseline.name}（${baseline.drillId}，${baseline.endedAt}）→ 对比：${candidate.name}（${candidate.drillId}，${candidate.endedAt}）`,
    `通过情况：${pass}；召回变化：${recall}；延迟变化：${latency}`,
    `预期触发 ${baseline.expectedRaises} → ${candidate.expectedRaises}（${signed(delta.expectedRaises)}）；误报 ${baseline.falsePositives} → ${candidate.falsePositives}（${signed(delta.falsePositives)}）`,
    `用时 ${Math.round(baseline.elapsedS)} s → ${Math.round(candidate.elapsedS)} s（${signed(Math.round(delta.elapsedS))} s）；脚本时长 ${Math.round(baseline.durationS)} s → ${Math.round(candidate.durationS)} s（${signed(Math.round(delta.durationS))} s）`,
  ];
}

/** Pretty deterministic JSON of a round comparison (WU-178). */
export function serializeDrillReportComparison(comparison: DrillReportComparison): string {
  return JSON.stringify(comparison, null, 2);
}

export const DRILL_REPORT_CSV_HEADER = [
  'drillId', 'name', 'mode', 'expectAlert', 'startedAt', 'endedAt', 'reason', 'durationS', 'elapsedS',
  'expectedRaises', 'falsePositives', 'falsePositiveTypes', 'recall', 'latencyS', 'pass', 'alerts',
] as const;

const csvCell = (value: string | number | boolean | null): string => {
  if (value === null) return '';
  const text = String(value);
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
};

/** CSV of filtered report history (WU-180/182/183): RFC 4180 quoting, CRLF rows, empty cells for null recall/latency. */
export function serializeDrillReportHistoryCsv(
  response: DrillReportListResponse,
  filter: DrillReportHistoryFilter = 'all',
  drillId: string | null = null,
  window: DrillReportTimeWindow = 'all',
  query = '',
): string {
  const reports = searchDrillReports(filterDrillReports(response.reports, filter, drillId, window, response.at), query);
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

/** CSV download name following the JSON history naming rules with a .csv suffix (WU-180/182/183). */
export function drillReportHistoryCsvFileName(
  filter: DrillReportHistoryFilter = 'all',
  drillId: string | null = null,
  window: DrillReportTimeWindow = 'all',
  query = '',
): string {
  return drillReportHistoryFileName(filter, drillId, window, query).replace(/\.json$/, '.csv');
}

/**
 * Query path for the hub's filtered drill report CSV export (F14-02 / WU-195), mirroring the panel's current
 * history filters (WU-207): empty drill and blank query keys are omitted; URLSearchParams encodes values.
 */
export function drillReportCsvExportPath(
  filter: DrillReportHistoryFilter,
  drill: string | null,
  window: DrillReportTimeWindow,
  query: string,
): string {
  const params = new URLSearchParams();
  params.set('result', filter);
  const drillId = drill === null ? '' : drill.trim();
  if (drillId !== '') params.set('drill', drillId);
  params.set('window', window);
  const search = query.trim();
  if (search !== '') params.set('q', search);
  return `/api/drills/reports.csv?${params.toString()}`;
}

export const DRILL_REPORT_PAGE_SIZE = 10;

/** Number of history pages for a filtered report count; always at least 1 (WU-194). */
export function drillReportPageCount(total: number): number {
  if (!Number.isFinite(total) || total <= 0) return 1;
  return Math.ceil(total / DRILL_REPORT_PAGE_SIZE);
}

/** Clamp a 1-based page request into [1, pages] (WU-194). */
export function drillReportPageIndex(total: number, page: number): number {
  const pages = drillReportPageCount(total);
  if (!Number.isInteger(page) || page < 1) return 1;
  return Math.min(page, pages);
}

/** Slice one 1-based history page (at most DRILL_REPORT_PAGE_SIZE entries); never mutates the source (WU-194). */
export function drillReportPageSlice<T>(reports: readonly T[], page: number): T[] {
  const safe = drillReportPageIndex(reports.length, page);
  const start = (safe - 1) * DRILL_REPORT_PAGE_SIZE;
  return reports.slice(start, start + DRILL_REPORT_PAGE_SIZE);
}

/** 1-based page range for labels, e.g. total 12 page 2 -> page 2, pages 2, start 11, end 12 (WU-194). */
export function drillReportPageRange(total: number, page: number): { page: number; pages: number; start: number; end: number } {
  const pages = drillReportPageCount(total);
  const current = drillReportPageIndex(total, page);
  const start = total <= 0 ? 0 : (current - 1) * DRILL_REPORT_PAGE_SIZE + 1;
  const end = Math.min(Math.max(0, total), current * DRILL_REPORT_PAGE_SIZE);
  return { page: current, pages, start, end };
}
