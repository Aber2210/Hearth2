// F14-02 drill report history Web helpers (WU-166): pick the newest report from the list response and
// export the bounded history as deterministic JSON for offline review.
import assert from 'node:assert/strict';
import test from 'node:test';
import { DrillReportListResponseSchema } from '@hearth/protocol';
import {
  DRILL_REPORT_HISTORY_FILE, latestDrillReport, serializeDrillReportHistory,
} from '../src/lib/drillReport.ts';

const newer = {
  drillId: 'apnea-in-bed', name: '睡眠呼吸暂停', mode: 'night' as const, expectAlert: 'apnea' as const,
  startedAt: '2026-12-22T06:01:00.000Z', endedAt: '2026-12-22T06:01:30.000Z', reason: '演练结束',
  durationS: 120, elapsedS: 30, expectedRaises: 1, falsePositives: 0, falsePositiveTypes: [],
  recall: 1, latencyS: 15, pass: true,
  alerts: [{ type: 'apnea' as const, count: 1, firstAtS: 15, severity: 'warning' as const }],
};
const older = {
  drillId: 'fall-living-room', name: '客厅跌倒', mode: 'care' as const, expectAlert: 'fall' as const,
  startedAt: '2026-12-22T06:00:00.000Z', endedAt: '2026-12-22T06:00:40.000Z', reason: '演练结束',
  durationS: 130, elapsedS: 40, expectedRaises: 1, falsePositives: 0, falsePositiveTypes: [],
  recall: 1, latencyS: 12, pass: true,
  alerts: [{ type: 'fall' as const, count: 1, firstAtS: 12, severity: 'critical' as const }],
};
const HISTORY = DrillReportListResponseSchema.parse({ at: '2026-12-22T06:02:00.000Z', reports: [newer, older] });
const EMPTY = DrillReportListResponseSchema.parse({ at: '2026-12-22T06:03:00.000Z', reports: [] });

test('F14-02 history response selects the newest report and handles an empty list (WU-166)', () => {
  assert.equal(DRILL_REPORT_HISTORY_FILE, 'drill-report-history.json');
  assert.deepEqual(latestDrillReport(HISTORY), newer);
  assert.equal(latestDrillReport(EMPTY), null);
  assert.equal(HISTORY.reports.length, 2);
  assert.deepEqual(HISTORY.reports.map((report) => report.drillId), ['apnea-in-bed', 'fall-living-room']);
});

test('F14-02 drill report history export is deterministic pretty JSON with a bounded count (WU-166)', () => {
  const text = serializeDrillReportHistory(HISTORY);
  assert.equal(text, serializeDrillReportHistory(HISTORY));
  assert.ok(text.startsWith('{\n  "schemaVersion": 1,'));
  const parsed = JSON.parse(text) as { schemaVersion: number; exportedAt: string; count: number; reports: unknown[] };
  assert.equal(parsed.schemaVersion, 1);
  assert.equal(parsed.exportedAt, '2026-12-22T06:02:00.000Z');
  assert.equal(parsed.count, 2);
  assert.deepEqual(parsed.reports, HISTORY.reports);
  assert.deepEqual(DrillReportListResponseSchema.parse({ at: HISTORY.at, reports: parsed.reports }), HISTORY);
  assert.ok(text.includes('"count": 2'));

  const empty = JSON.parse(serializeDrillReportHistory(EMPTY)) as {
    exportedAt: string; count: number; reports: unknown[];
  };
  assert.equal(empty.exportedAt, '2026-12-22T06:03:00.000Z');
  assert.equal(empty.count, 0);
  assert.deepEqual(empty.reports, []);
});
