// F14-02 drill report history result/drill filters and filtered export (WU-172): pure helpers keep the
// default WU-166 export shape and expose matching download names.
import assert from 'node:assert/strict';
import test from 'node:test';
import type { DrillReport } from '@hearth/protocol';
import {
  DRILL_REPORT_FILTER_LABEL, DRILL_REPORT_HISTORY_FILE, drillReportHistoryDrills, drillReportHistoryFileName,
  filterDrillReports, serializeDrillReportHistory,
} from '../src/lib/drillReport.ts';

function report(drillId: string, name: string, pass: boolean, endedAt: string): DrillReport {
  return {
    drillId, name, mode: 'care', expectAlert: 'fall', startedAt: '2026-12-22T06:00:00.000Z', endedAt,
    reason: '演练结束', durationS: 130, elapsedS: 40, expectedRaises: pass ? 1 : 0, falsePositives: 0,
    falsePositiveTypes: [], recall: pass ? 1 : 0, latencyS: pass ? 12 : null, pass,
    alerts: pass ? [{ type: 'fall', count: 1, firstAtS: 12, severity: 'critical' }] : [],
  };
}
const FALL_PASS = report('fall-living-room', '客厅跌倒', true, '2026-12-22T06:00:40.000Z');
const FALL_FAIL = report('fall-living-room', '客厅跌倒', false, '2026-12-22T06:00:10.000Z');
const APNEA_PASS = report('apnea-in-bed', '睡眠呼吸暂停', true, '2026-12-22T06:01:30.000Z');
const REPORTS = [APNEA_PASS, FALL_FAIL, FALL_PASS];
const RESPONSE = { at: '2026-12-22T06:02:00.000Z', reports: REPORTS };

test('F14-02 drill report history filters by pass/fail and drill id with zone-like counts (WU-172)', () => {
  assert.deepEqual(DRILL_REPORT_FILTER_LABEL, { all: '全部', pass: '通过', fail: '未通过' });
  assert.deepEqual(drillReportHistoryDrills(REPORTS), [
    { drillId: 'apnea-in-bed', name: '睡眠呼吸暂停', count: 1 },
    { drillId: 'fall-living-room', name: '客厅跌倒', count: 2 },
  ]);
  assert.deepEqual(drillReportHistoryDrills([]), []);
  assert.deepEqual(filterDrillReports(REPORTS).map((entry) => entry.endedAt), REPORTS.map((entry) => entry.endedAt));
  assert.notEqual(filterDrillReports(REPORTS)[0], APNEA_PASS, 'returns fresh copies');
  const pass = filterDrillReports(REPORTS, 'pass');
  assert.deepEqual(pass.map((entry) => entry.endedAt), [APNEA_PASS.endedAt, FALL_PASS.endedAt]);
  pass[0]!.alerts[0]!.count = 99;
  assert.equal(APNEA_PASS.alerts[0]?.count, 1, 'mutating filtered alerts leaves the source intact');
  assert.deepEqual(filterDrillReports(REPORTS, 'fail').map((entry) => entry.endedAt), [FALL_FAIL.endedAt]);
  assert.deepEqual(filterDrillReports(REPORTS, 'all', 'fall-living-room').map((entry) => entry.endedAt), [FALL_FAIL.endedAt, FALL_PASS.endedAt]);
  assert.deepEqual(filterDrillReports(REPORTS, 'pass', 'fall-living-room').map((entry) => entry.endedAt), [FALL_PASS.endedAt]);
  assert.deepEqual(filterDrillReports(REPORTS, 'fail', 'apnea-in-bed'), []);
  assert.deepEqual(filterDrillReports(REPORTS, 'all', 'missing'), []);
  assert.deepEqual(filterDrillReports(REPORTS, 'all', ''), filterDrillReports(REPORTS, 'all', null));
  assert.deepEqual(filterDrillReports([], 'pass'), []);
});

test('F14-02 filtered drill report history export keeps default shape and sanitizes file names (WU-172)', () => {
  assert.equal(DRILL_REPORT_HISTORY_FILE, 'drill-report-history.json');
  const base = serializeDrillReportHistory(RESPONSE);
  assert.equal(base, serializeDrillReportHistory(RESPONSE, 'all', null));
  const baseRaw = JSON.parse(base) as Record<string, unknown>;
  assert.equal('filter' in baseRaw, false);
  assert.equal('drillId' in baseRaw, false);
  assert.equal(baseRaw.count, 3);
  assert.deepEqual(baseRaw.reports, REPORTS);

  const failed = JSON.parse(serializeDrillReportHistory(RESPONSE, 'fail')) as {
    filter?: string; drillId?: string; count: number; reports: DrillReport[];
  };
  assert.equal(failed.filter, 'fail');
  assert.equal('drillId' in failed, false);
  assert.equal(failed.count, 1);
  assert.deepEqual(failed.reports, [FALL_FAIL]);

  const fallPass = JSON.parse(serializeDrillReportHistory(RESPONSE, 'pass', 'fall-living-room')) as {
    filter?: string; drillId?: string; count: number; reports: DrillReport[];
  };
  assert.equal(fallPass.filter, 'pass');
  assert.equal(fallPass.drillId, 'fall-living-room');
  assert.equal(fallPass.count, 1);
  assert.deepEqual(fallPass.reports, [FALL_PASS]);

  const empty = JSON.parse(serializeDrillReportHistory(RESPONSE, 'fail', 'apnea-in-bed')) as {
    filter?: string; drillId?: string; count: number; reports: DrillReport[];
  };
  assert.equal(empty.count, 0);
  assert.deepEqual(empty.reports, []);
  assert.equal(serializeDrillReportHistory(RESPONSE, 'pass'), serializeDrillReportHistory(RESPONSE, 'pass'));

  assert.equal(drillReportHistoryFileName(), 'drill-report-history.json');
  assert.equal(drillReportHistoryFileName('all', null), 'drill-report-history.json');
  assert.equal(drillReportHistoryFileName('pass'), 'drill-report-history-pass.json');
  assert.equal(drillReportHistoryFileName('fail', 'fall-living-room'), 'drill-report-history-fail-fall-living-room.json');
  assert.equal(drillReportHistoryFileName('all', '测试 / 户型'), 'drill-report-history-drill.json');
  assert.equal(drillReportHistoryFileName('all', ''), 'drill-report-history.json');
});
