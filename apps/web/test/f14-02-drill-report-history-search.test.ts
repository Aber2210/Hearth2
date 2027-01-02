// F14-02 drill report history keyword search (WU-183): whitespace-separated terms AND-match id/name/reason/
// expectation/mode/false-positive and alert types, and JSON/CSV exports and file names stay in sync.
import assert from 'node:assert/strict';
import test from 'node:test';
import type { DrillReport } from '@hearth/protocol';
import {
  drillReportHistoryCsvFileName, drillReportHistoryFileName, drillReportSearchToken, searchDrillReports,
  serializeDrillReportHistory, serializeDrillReportHistoryCsv,
} from '../src/lib/drillReport.ts';

function report(patch: Partial<DrillReport> & { drillId: string; name: string; endedAt: string }): DrillReport {
  return {
    mode: 'care', expectAlert: 'fall', startedAt: '2026-12-22T06:00:00.000Z', reason: '演练结束', durationS: 130,
    elapsedS: 40, expectedRaises: 1, falsePositives: 0, falsePositiveTypes: [], recall: 1, latencyS: 12, pass: true,
    alerts: [{ type: 'fall', count: 1, firstAtS: 12, severity: 'critical' }],
    ...patch,
  };
}
const FALL_PASS = report({ drillId: 'fall-living-room', name: '客厅跌倒', endedAt: '2026-12-22T11:30:00.000Z' });
const FALL_FAIL = report({
  drillId: 'fall-living-room', name: '客厅跌倒', endedAt: '2026-12-22T10:00:00.000Z', pass: false, recall: 0, latencyS: null,
  reason: '用户停止', falsePositives: 1, falsePositiveTypes: ['intrusion'],
  alerts: [{ type: 'intrusion', count: 1, firstAtS: 5, severity: 'warning' }],
});
const APNEA = report({
  drillId: 'apnea-in-bed', name: '睡眠呼吸暂停', expectedRaises: 1, expectAlert: 'apnea', mode: 'night',
  endedAt: '2026-12-22T09:00:00.000Z', alerts: [{ type: 'apnea', count: 1, firstAtS: 30, severity: 'critical' }],
} as Partial<DrillReport> & { drillId: string; name: string; endedAt: string });
const CROSSING = report({
  drillId: 'two-people-crossing', name: '两人交错', endedAt: '2026-12-22T08:00:00.000Z', expectAlert: 'none', pass: false,
  falsePositives: 1, falsePositiveTypes: ['stranger'], alerts: [{ type: 'stranger', count: 2, firstAtS: 9, severity: 'warning' }],
});
const RESPONSE = { at: '2026-12-22T12:00:00.000Z', reports: [FALL_PASS, FALL_FAIL, APNEA, CROSSING] };
const ids = (reports: DrillReport[]): string[] => reports.map((entry) => entry.endedAt);

test('F14-02 drill report search matches id/name/reason/types with AND terms and fresh copies (WU-183)', () => {
  const all = searchDrillReports(RESPONSE.reports, '  ');
  assert.equal(all.length, 4);
  assert.notEqual(all[0], FALL_PASS);
  assert.deepEqual(ids(searchDrillReports(RESPONSE.reports, 'FALL')), [FALL_PASS.endedAt, FALL_FAIL.endedAt]);
  assert.deepEqual(ids(searchDrillReports(RESPONSE.reports, 'fall 客厅')), [FALL_PASS.endedAt, FALL_FAIL.endedAt]);
  assert.deepEqual(ids(searchDrillReports(RESPONSE.reports, '客厅')), [FALL_PASS.endedAt, FALL_FAIL.endedAt]);
  assert.deepEqual(ids(searchDrillReports(RESPONSE.reports, '用户')), [FALL_FAIL.endedAt]);
  assert.deepEqual(ids(searchDrillReports(RESPONSE.reports, 'intrusion')), [FALL_FAIL.endedAt]);
  assert.deepEqual(ids(searchDrillReports(RESPONSE.reports, 'stranger')), [CROSSING.endedAt]);
  assert.deepEqual(ids(searchDrillReports(RESPONSE.reports, 'apnea')), [APNEA.endedAt]);
  assert.deepEqual(ids(searchDrillReports(RESPONSE.reports, 'night')), [APNEA.endedAt]);
  assert.deepEqual(ids(searchDrillReports(RESPONSE.reports, 'none')), [CROSSING.endedAt]);
  assert.deepEqual(searchDrillReports(RESPONSE.reports, 'fall 睡眠'), []);
  assert.deepEqual(searchDrillReports(RESPONSE.reports, '不存在'), []);
  const hits = searchDrillReports(RESPONSE.reports, 'fall');
  hits[0]!.alerts[0]!.count = 99;
  assert.equal(FALL_PASS.alerts[0]?.count, 1);
  assert.equal(searchDrillReports(RESPONSE.reports, 'fall')[0]?.alerts[0]?.count, 1);
});

test('F14-02 history exports and file names carry the selected search (WU-183)', () => {
  assert.equal(drillReportSearchToken('Fall Living'), 'fall-living');
  assert.equal(drillReportSearchToken('  FALL/fail!!  '), 'fall-fail');
  assert.equal(drillReportSearchToken('客厅'), 'q');
  assert.equal(drillReportSearchToken('a'.repeat(40)).length, 24);

  const base = JSON.parse(serializeDrillReportHistory(RESPONSE)) as Record<string, unknown>;
  assert.equal('search' in base, false);
  const fall = JSON.parse(serializeDrillReportHistory(RESPONSE, 'all', null, 'all', 'fall')) as {
    search?: string; count: number; reports: DrillReport[];
  };
  assert.equal(fall.search, 'fall');
  assert.equal(fall.count, 2);
  assert.deepEqual(ids(fall.reports), [FALL_PASS.endedAt, FALL_FAIL.endedAt]);
  const combined = JSON.parse(serializeDrillReportHistory(RESPONSE, 'fail', null, '24h', 'intrusion')) as {
    filter?: string; window?: string; search?: string; count: number; reports: DrillReport[];
  };
  assert.equal(combined.filter, 'fail');
  assert.equal(combined.window, '24h');
  assert.equal(combined.search, 'intrusion');
  assert.equal(combined.count, 1);
  assert.deepEqual(ids(combined.reports), [FALL_FAIL.endedAt]);
  assert.equal(serializeDrillReportHistory(RESPONSE, 'all', null, 'all', '  '), serializeDrillReportHistory(RESPONSE));

  const csv = serializeDrillReportHistoryCsv(RESPONSE, 'all', null, 'all', 'fall');
  assert.equal(csv.split('\r\n').length, 4, 'header + 2 matching rows + trailing empty');
  assert.equal(serializeDrillReportHistoryCsv(RESPONSE, 'all', null, 'all', '  '), serializeDrillReportHistoryCsv(RESPONSE));

  assert.equal(drillReportHistoryFileName(), 'drill-report-history.json');
  assert.equal(drillReportHistoryFileName('all', null, 'all', 'Fall Living'), 'drill-report-history-search-fall-living.json');
  assert.equal(
    drillReportHistoryFileName('fail', 'fall-living-room', '24h', '用户'),
    'drill-report-history-fail-fall-living-room-24h-search-q.json',
  );
  assert.equal(drillReportHistoryFileName('pass', null, 'all', '  '), 'drill-report-history-pass.json');
  assert.equal(drillReportHistoryCsvFileName('all', null, 'all', 'Fall Living'), 'drill-report-history-search-fall-living.csv');
  assert.equal(drillReportHistoryCsvFileName('fail', 'fall-living-room', '7d', 'x'), 'drill-report-history-fail-fall-living-room-7d-search-x.csv');
});
