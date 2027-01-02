// F14-02 drill report history CSV export (WU-180): filtered rows with RFC 4180 quoting, CRLF line endings,
// empty cells for null recall/latency and CSV file names following the JSON history naming rules.
import assert from 'node:assert/strict';
import test from 'node:test';
import type { DrillReport } from '@hearth/protocol';
import {
  DRILL_REPORT_CSV_HEADER, drillReportHistoryCsvFileName, serializeDrillReportHistoryCsv,
} from '../src/lib/drillReport.ts';

function report(patch: Partial<DrillReport> & { endedAt: string }): DrillReport {
  return {
    drillId: 'fall-living-room', name: '客厅跌倒', mode: 'care', expectAlert: 'fall',
    startedAt: '2026-12-22T06:00:00.000Z', reason: '演练结束', durationS: 130, elapsedS: 40,
    expectedRaises: 1, falsePositives: 0, falsePositiveTypes: [], recall: 1, latencyS: 12, pass: true,
    alerts: [{ type: 'fall', count: 1, firstAtS: 12, severity: 'critical' }],
    ...patch,
  };
}
const PASS = report({ endedAt: '2026-12-22T06:00:40.000Z' });
const FAIL = report({
  endedAt: '2026-12-22T06:01:10.000Z', name: '跌倒, "主卧"', pass: false, recall: 0, latencyS: null,
  expectedRaises: 0, falsePositives: 2, falsePositiveTypes: ['intrusion', 'stranger'], reason: '用户停止',
  alerts: [
    { type: 'intrusion', count: 1, firstAtS: 5, severity: 'warning' },
    { type: 'stranger', count: 2, firstAtS: 8, severity: 'warning' },
  ],
});
const NEGATIVE = report({
  drillId: 'two-people-crossing', name: '两人交错', expectAlert: 'none', endedAt: '2026-12-22T06:02:00.000Z',
  pass: false, recall: null, latencyS: null, expectedRaises: 0, falsePositives: 1, falsePositiveTypes: ['fall'], alerts: [],
});
const RESPONSE = { at: '2026-12-22T06:03:00.000Z', reports: [NEGATIVE, FAIL, PASS] };

test('F14-02 drill report history CSV exports filtered rows with RFC 4180 escaping (WU-180)', () => {
  const csv = serializeDrillReportHistoryCsv(RESPONSE);
  assert.equal(csv, serializeDrillReportHistoryCsv(RESPONSE, 'all', null));
  assert.equal(DRILL_REPORT_CSV_HEADER.length, 16);
  const lines = csv.split('\r\n');
  assert.equal(lines[0], DRILL_REPORT_CSV_HEADER.join(','));
  assert.equal(lines.length, 5, 'header + 3 rows + trailing empty after final CRLF');
  assert.equal(lines[4], '');
  assert.equal(lines[1], 'two-people-crossing,两人交错,care,none,2026-12-22T06:00:00.000Z,2026-12-22T06:02:00.000Z,演练结束,130,40,0,1,fall,,,false,');
  assert.equal(lines[2], 'fall-living-room,"跌倒, ""主卧""",care,fall,2026-12-22T06:00:00.000Z,2026-12-22T06:01:10.000Z,用户停止,130,40,0,2,intrusion;stranger,0,,false,intrusion:1@5;stranger:2@8');
  assert.equal(lines[3], 'fall-living-room,客厅跌倒,care,fall,2026-12-22T06:00:00.000Z,2026-12-22T06:00:40.000Z,演练结束,130,40,1,0,,1,12,true,fall:1@12');
  const failed = serializeDrillReportHistoryCsv(RESPONSE, 'fail').split('\r\n');
  assert.equal(failed.length, 4);
  assert.ok(failed[1]?.startsWith('two-people-crossing,'));
  assert.ok(failed[2]?.startsWith('fall-living-room,"跌倒, '));
  const fallPass = serializeDrillReportHistoryCsv(RESPONSE, 'pass', 'fall-living-room').split('\r\n');
  assert.equal(fallPass.length, 3);
  assert.ok(fallPass[1]?.endsWith(',true,fall:1@12'));
  assert.equal(serializeDrillReportHistoryCsv({ at: 'x', reports: [] }, 'fail'), `${DRILL_REPORT_CSV_HEADER.join(',')}\r\n`);
});

test('F14-02 CSV cell quoting handles commas, quotes and newlines; file names follow JSON rules (WU-180)', () => {
  const tricky = report({
    endedAt: '2026-12-22T06:04:00.000Z', drillId: 'odd id', name: 'a,b', reason: 'line1\nline2', falsePositiveTypes: ['fall'],
  });
  const row = serializeDrillReportHistoryCsv({ at: 'x', reports: [tricky] }).split('\r\n')[1];
  assert.ok(row?.includes('odd id,"a,b",care,fall,'));
  assert.ok(row?.includes('"line1\nline2"'));
  assert.equal(drillReportHistoryCsvFileName(), 'drill-report-history.csv');
  assert.equal(drillReportHistoryCsvFileName('all', null), 'drill-report-history.csv');
  assert.equal(drillReportHistoryCsvFileName('fail'), 'drill-report-history-fail.csv');
  assert.equal(drillReportHistoryCsvFileName('pass', 'fall-living-room'), 'drill-report-history-pass-fall-living-room.csv');
  assert.equal(drillReportHistoryCsvFileName('all', '测试 / 户型'), 'drill-report-history-drill.csv');
  assert.equal(drillReportHistoryCsvFileName('all', ''), 'drill-report-history.csv');
});
