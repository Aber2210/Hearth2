// F14-02 drill report history pagination (WU-194): page count, clamped 1-based page index, page range labels
// and page slices that leave the filtered list and exports untouched.
import assert from 'node:assert/strict';
import test from 'node:test';
import type { DrillReport } from '@hearth/protocol';
import {
  DRILL_REPORT_PAGE_SIZE, drillReportPageCount, drillReportPageIndex, drillReportPageRange,
  drillReportPageSlice, filterDrillReports, searchDrillReports, serializeDrillReportHistory,
  serializeDrillReportHistoryCsv,
} from '../src/lib/drillReport.ts';

function report(index: number): DrillReport {
  const drillId = index % 2 === 0 ? 'fall-living-room' : 'apnea-in-bed';
  const minute = 59 - index;
  return {
    drillId,
    name: drillId === 'fall-living-room' ? '客厅跌倒' : '卧室呼吸暂停',
    mode: 'care',
    expectAlert: drillId === 'fall-living-room' ? 'fall' : 'apnea',
    startedAt: `2026-12-22T10:${String(minute).padStart(2, '0')}:00.000Z`,
    endedAt: `2026-12-22T10:${String(minute).padStart(2, '0')}:30.000Z`,
    reason: 'manual',
    durationS: 60,
    elapsedS: 30,
    expectedRaises: 1,
    falsePositives: 0,
    falsePositiveTypes: [],
    recall: 1,
    latencyS: 4,
    pass: index % 2 === 0,
    alerts: [{ type: drillId === 'fall-living-room' ? 'fall' : 'apnea', count: 1, firstAtS: 4, severity: 'severe' }],
  };
}

test('F14-02 drill report pagination helpers clamp and slice with 10 rows per page (WU-194)', () => {
  assert.equal(DRILL_REPORT_PAGE_SIZE, 10);
  assert.equal(drillReportPageCount(0), 1);
  assert.equal(drillReportPageCount(-3), 1);
  assert.equal(drillReportPageCount(Number.NaN), 1);
  assert.equal(drillReportPageCount(1), 1);
  assert.equal(drillReportPageCount(10), 1);
  assert.equal(drillReportPageCount(11), 2);
  assert.equal(drillReportPageCount(20), 2);
  assert.equal(drillReportPageCount(21), 3);

  assert.equal(drillReportPageIndex(0, 1), 1);
  assert.equal(drillReportPageIndex(12, 0), 1);
  assert.equal(drillReportPageIndex(12, -2), 1);
  assert.equal(drillReportPageIndex(12, 1.5), 1);
  assert.equal(drillReportPageIndex(12, 1), 1);
  assert.equal(drillReportPageIndex(12, 2), 2);
  assert.equal(drillReportPageIndex(12, 99), 2);
  assert.equal(drillReportPageIndex(25, 4), 3);

  assert.deepEqual(drillReportPageRange(0, 3), { page: 1, pages: 1, start: 0, end: 0 });
  assert.deepEqual(drillReportPageRange(1, 1), { page: 1, pages: 1, start: 1, end: 1 });
  assert.deepEqual(drillReportPageRange(10, 1), { page: 1, pages: 1, start: 1, end: 10 });
  assert.deepEqual(drillReportPageRange(12, 1), { page: 1, pages: 2, start: 1, end: 10 });
  assert.deepEqual(drillReportPageRange(12, 2), { page: 2, pages: 2, start: 11, end: 12 });
  assert.deepEqual(drillReportPageRange(12, 99), { page: 2, pages: 2, start: 11, end: 12 });
  assert.deepEqual(drillReportPageRange(20, 2), { page: 2, pages: 2, start: 11, end: 20 });

  const items = Array.from({ length: 12 }, (_, index) => index);
  assert.deepEqual(drillReportPageSlice(items, 1), [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
  assert.deepEqual(drillReportPageSlice(items, 2), [10, 11]);
  assert.deepEqual(drillReportPageSlice(items, 0), [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
  assert.deepEqual(drillReportPageSlice(items, 99), [10, 11]);
  assert.deepEqual(drillReportPageSlice([], 1), []);
  assert.equal(items.length, 12, 'slice never mutates the source list');
  assert.notEqual(drillReportPageSlice(items, 1), items, 'returns a new array');
});

test('F14-02 filtered/search drill history pages coexist with full-result exports (WU-194)', () => {
  const reports = Array.from({ length: 12 }, (_, index) => report(index));
  const data = { at: '2026-12-22T11:00:00.000Z', reports };
  assert.equal(reports[0]?.pass, true);
  assert.equal(reports[11]?.pass, false);

  const pageOne = drillReportPageSlice(reports, 1);
  const pageTwo = drillReportPageSlice(reports, 2);
  assert.equal(pageOne.length, 10);
  assert.equal(pageTwo.length, 2);
  assert.equal(pageTwo[0]?.endedAt, reports[10]?.endedAt);
  assert.equal(pageTwo[1]?.endedAt, reports[11]?.endedAt);
  assert.deepEqual(drillReportPageRange(reports.length, 2), { page: 2, pages: 2, start: 11, end: 12 });

  const failed = filterDrillReports(reports, 'fail');
  assert.equal(failed.length, 6);
  assert.deepEqual(drillReportPageRange(failed.length, 2), { page: 1, pages: 1, start: 1, end: 6 });
  assert.equal(drillReportPageSlice(failed, 2).length, 6, 'clamps to page 1 when the filter shrinks below a full page');
  assert.ok(drillReportPageSlice(failed, 1).every((item) => !item.pass));

  const apnea = searchDrillReports(reports, 'apnea');
  assert.equal(apnea.length, 6);
  assert.ok(drillReportPageSlice(apnea, 1).every((item) => item.drillId === 'apnea-in-bed'));
  const none = searchDrillReports(reports, 'no-such-report');
  assert.deepEqual(drillReportPageSlice(none, 1), []);
  assert.deepEqual(drillReportPageRange(none.length, 2), { page: 1, pages: 1, start: 0, end: 0 });

  const exported = JSON.parse(serializeDrillReportHistory(data)) as { count: number; reports: unknown[] };
  assert.equal(exported.count, 12, 'JSON export still contains every filtered report, not just one page');
  assert.equal(exported.reports.length, 12);
  const failedExport = JSON.parse(serializeDrillReportHistory(data, 'fail')) as { count: number; reports: unknown[] };
  assert.equal(failedExport.count, 6);
  assert.equal(failedExport.reports.length, 6);
  const csvLines = serializeDrillReportHistoryCsv(data).split('\r\n');
  assert.equal(csvLines.length, 14, 'CSV export keeps the header, all 12 rows and the trailing CRLF');
  assert.ok(csvLines[12]?.startsWith('apnea-in-bed,卧室呼吸暂停,'));
  assert.equal(reports.length, 12);
});
