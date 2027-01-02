// F14-02 drill report history time windows (WU-182): filter history by endedAt relative to the response time
// (all / last 24 h / last 7 days, inclusive edges), and keep JSON/CSV exports and file names in sync.
import assert from 'node:assert/strict';
import test from 'node:test';
import type { DrillReport } from '@hearth/protocol';
import {
  DRILL_REPORT_WINDOW_LABEL, DRILL_REPORT_WINDOW_MS, drillReportHistoryCsvFileName, drillReportHistoryFileName,
  filterDrillReports, serializeDrillReportHistory, serializeDrillReportHistoryCsv,
} from '../src/lib/drillReport.ts';

const AT = '2026-12-22T12:00:00.000Z';
function report(drillId: string, name: string, pass: boolean, endedAt: string): DrillReport {
  return {
    drillId, name, mode: 'care', expectAlert: 'fall', startedAt: '2026-12-22T06:00:00.000Z', endedAt,
    reason: '演练结束', durationS: 130, elapsedS: 40, expectedRaises: pass ? 1 : 0, falsePositives: 0,
    falsePositiveTypes: [], recall: pass ? 1 : 0, latencyS: pass ? 12 : null, pass,
    alerts: pass ? [{ type: 'fall', count: 1, firstAtS: 12, severity: 'critical' }] : [],
  };
}
const RECENT = report('fall-living-room', '客厅跌倒', true, '2026-12-22T11:30:00.000Z');
const EDGE_24H = report('fall-living-room', '客厅跌倒', false, '2026-12-21T12:00:00.000Z');
const EDGE_7D = report('apnea-in-bed', '睡眠呼吸暂停', true, '2026-12-15T12:00:00.000Z');
const OLD = report('fall-living-room', '客厅跌倒', true, '2026-12-15T11:59:59.999Z');
const BAD = report('fall-living-room', '客厅跌倒', true, 'not-a-date');
const RESPONSE = { at: AT, reports: [RECENT, EDGE_24H, EDGE_7D, OLD, BAD] };

test('F14-02 drill report time windows filter by endedAt relative to the response time (WU-182)', () => {
  assert.deepEqual(DRILL_REPORT_WINDOW_LABEL, { all: '全部时间', '24h': '近 24 小时', '7d': '近 7 天' });
  assert.deepEqual(DRILL_REPORT_WINDOW_MS, { '24h': 86_400_000, '7d': 604_800_000 });
  assert.deepEqual(filterDrillReports(RESPONSE.reports).map((entry) => entry.endedAt), RESPONSE.reports.map((entry) => entry.endedAt));
  const day = filterDrillReports(RESPONSE.reports, 'all', null, '24h', AT);
  assert.deepEqual(day.map((entry) => entry.endedAt), [RECENT.endedAt, EDGE_24H.endedAt]);
  assert.notEqual(day[0], RECENT, 'returns fresh copies');
  const week = filterDrillReports(RESPONSE.reports, 'all', null, '7d', AT);
  assert.deepEqual(week.map((entry) => entry.endedAt), [RECENT.endedAt, EDGE_24H.endedAt, EDGE_7D.endedAt]);
  assert.equal(filterDrillReports(RESPONSE.reports, 'all', null, 'all', 'not-a-date').length, 5);
  assert.deepEqual(filterDrillReports(RESPONSE.reports, 'all', null, '24h'), []);
  assert.deepEqual(filterDrillReports(RESPONSE.reports, 'all', null, '24h', 'bad'), []);
  assert.deepEqual(filterDrillReports(RESPONSE.reports, 'fail', null, '24h', AT).map((entry) => entry.endedAt), [EDGE_24H.endedAt]);
  assert.deepEqual(filterDrillReports(RESPONSE.reports, 'pass', 'apnea-in-bed', '7d', AT).map((entry) => entry.endedAt), [EDGE_7D.endedAt]);
  assert.deepEqual(filterDrillReports(RESPONSE.reports, 'pass', 'fall-living-room', '7d', AT).map((entry) => entry.endedAt), [RECENT.endedAt]);
});

test('F14-02 history exports and file names carry the selected time window (WU-182)', () => {
  const base = JSON.parse(serializeDrillReportHistory(RESPONSE)) as Record<string, unknown>;
  assert.equal('window' in base, false);
  const dayJson = JSON.parse(serializeDrillReportHistory(RESPONSE, 'all', null, '24h')) as {
    window?: string; count: number; reports: DrillReport[];
  };
  assert.equal(dayJson.window, '24h');
  assert.equal(dayJson.count, 2);
  assert.deepEqual(dayJson.reports.map((entry) => entry.endedAt), [RECENT.endedAt, EDGE_24H.endedAt]);
  const weekPass = JSON.parse(serializeDrillReportHistory(RESPONSE, 'pass', 'fall-living-room', '7d')) as {
    window?: string; filter?: string; drillId?: string; count: number;
  };
  assert.equal(weekPass.window, '7d');
  assert.equal(weekPass.filter, 'pass');
  assert.equal(weekPass.drillId, 'fall-living-room');
  assert.equal(weekPass.count, 1);

  const csv24 = serializeDrillReportHistoryCsv(RESPONSE, 'all', null, '24h');
  assert.equal(csv24.split('\r\n').length, 4, 'header + 2 rows + trailing empty');
  assert.ok(csv24.split('\r\n')[1]?.startsWith('fall-living-room,'));
  assert.equal(csv24, serializeDrillReportHistoryCsv({ at: AT, reports: [RECENT, EDGE_24H] }, 'all', null, '24h'));
  assert.equal(csv24, serializeDrillReportHistoryCsv(RESPONSE, 'all', null, '24h'));

  assert.equal(drillReportHistoryFileName(), 'drill-report-history.json');
  assert.equal(drillReportHistoryFileName('all', null, '24h'), 'drill-report-history-24h.json');
  assert.equal(drillReportHistoryFileName('fail', null, '7d'), 'drill-report-history-fail-7d.json');
  assert.equal(drillReportHistoryFileName('pass', 'fall-living-room', '24h'), 'drill-report-history-pass-fall-living-room-24h.json');
  assert.equal(drillReportHistoryCsvFileName('all', null, '24h'), 'drill-report-history-24h.csv');
  assert.equal(drillReportHistoryCsvFileName('pass', 'fall-living-room', '7d'), 'drill-report-history-pass-fall-living-room-7d.csv');
});
