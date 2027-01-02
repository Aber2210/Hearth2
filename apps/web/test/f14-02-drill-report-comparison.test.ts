// F14-02 drill report round comparison (WU-178): compare the latest round against a chosen baseline round,
// pick a valid non-latest baseline index, describe Chinese deltas and export deterministic JSON.
import assert from 'node:assert/strict';
import test from 'node:test';
import type { DrillReport } from '@hearth/protocol';
import {
  DRILL_REPORT_COMPARISON_FILE, compareDrillReports, describeDrillReportComparison, drillReportBaselineIndex,
  drillReportComparisonBaseline, serializeDrillReportComparison, summarizeDrillReport,
} from '../src/lib/drillReport.ts';

function report(drillId: string, name: string, pass: boolean, endedAt: string, patch: Partial<DrillReport> = {}): DrillReport {
  return {
    drillId, name, mode: 'care', expectAlert: 'fall', startedAt: '2026-12-22T06:00:00.000Z', endedAt,
    reason: '演练结束', durationS: 130, elapsedS: 40, expectedRaises: pass ? 1 : 0, falsePositives: 0,
    falsePositiveTypes: [], recall: pass ? 1 : 0, latencyS: pass ? 12 : null, pass,
    alerts: pass ? [{ type: 'fall', count: 1, firstAtS: 12, severity: 'critical' }] : [],
    ...patch,
  };
}
const BASELINE = report('fall-living-room', '客厅跌倒', false, '2026-12-22T06:00:40.000Z', {
  recall: 0, latencyS: null, expectedRaises: 0, falsePositives: 2, falsePositiveTypes: ['intrusion', 'stranger'], elapsedS: 30.5, durationS: 130,
});
const CANDIDATE = report('fall-living-room', '客厅跌倒', true, '2026-12-22T06:01:40.000Z', {
  recall: 0.8, latencyS: 12, expectedRaises: 1, falsePositives: 0, elapsedS: 45.25, durationS: 135,
});

test('F14-02 drill report comparison computes deltas and pass direction (WU-178)', () => {
  assert.deepEqual(summarizeDrillReport(CANDIDATE), {
    drillId: 'fall-living-room', name: '客厅跌倒', endedAt: '2026-12-22T06:01:40.000Z', pass: true,
    recall: 0.8, latencyS: 12, expectedRaises: 1, falsePositives: 0, elapsedS: 45.25, durationS: 135,
  });
  const improved = compareDrillReports(BASELINE, CANDIDATE);
  assert.equal(improved.schemaVersion, 1);
  assert.equal(improved.baseline.endedAt, BASELINE.endedAt);
  assert.equal(improved.candidate.endedAt, CANDIDATE.endedAt);
  assert.deepEqual(improved.delta, {
    pass: 'improved', recall: 0.8, latencyS: null, expectedRaises: 1, falsePositives: -2, elapsedS: 14.75, durationS: 5,
  });
  const regressed = compareDrillReports(CANDIDATE, BASELINE);
  assert.equal(regressed.delta.pass, 'regressed');
  assert.equal(regressed.delta.recall, -0.8);
  assert.equal(regressed.delta.latencyS, null);
  assert.equal(regressed.delta.falsePositives, 2);
  const same = compareDrillReports(CANDIDATE, { ...CANDIDATE, recall: 0.6, latencyS: 15 });
  assert.equal(same.delta.pass, 'same');
  assert.equal(same.delta.recall, -0.2);
  assert.equal(same.delta.latencyS, 3);
  assert.equal(compareDrillReports(BASELINE, { ...BASELINE }).delta.pass, 'same');
  const negative = compareDrillReports(
    report('apnea-in-bed', '睡眠呼吸暂停', true, 'a', { recall: null, latencyS: null }),
    report('apnea-in-bed', '睡眠呼吸暂停', true, 'b', { recall: null, latencyS: null }),
  );
  assert.equal(negative.delta.pass, 'same');
  assert.equal(negative.delta.recall, null);
  assert.equal(negative.delta.latencyS, null);
});

test('F14-02 comparison baseline selection, Chinese description and JSON export are deterministic (WU-178)', () => {
  assert.equal(DRILL_REPORT_COMPARISON_FILE, 'drill-report-comparison.json');
  assert.equal(drillReportBaselineIndex(0), null);
  assert.equal(drillReportBaselineIndex(1, 1), null);
  assert.equal(drillReportBaselineIndex(2), 1);
  assert.equal(drillReportBaselineIndex(3, 2), 2);
  assert.equal(drillReportBaselineIndex(3, 0), 1);
  assert.equal(drillReportBaselineIndex(3, 3), 1);
  assert.equal(drillReportBaselineIndex(3, 1.5), 1);
  assert.equal(drillReportBaselineIndex(3, 1), 1);
  const reports = [CANDIDATE, report('apnea-in-bed', '睡眠呼吸暂停', true, '2026-12-22T06:00:00.000Z'), BASELINE];
  assert.equal(drillReportComparisonBaseline(reports), reports[1]);
  assert.equal(drillReportComparisonBaseline(reports, 2), reports[2]);
  assert.equal(drillReportComparisonBaseline([CANDIDATE]), null);
  assert.equal(drillReportComparisonBaseline([], 1), null);

  const comparison = compareDrillReports(BASELINE, CANDIDATE);
  assert.deepEqual(describeDrillReportComparison(comparison), [
    '基准：客厅跌倒（fall-living-room，2026-12-22T06:00:40.000Z）→ 对比：客厅跌倒（fall-living-room，2026-12-22T06:01:40.000Z）',
    '通过情况：未通过 → 通过；召回变化：+80%；延迟变化：不适用',
    '预期触发 0 → 1（+1）；误报 2 → 0（-2）',
    '用时 31 s → 45 s（+15 s）；脚本时长 130 s → 135 s（+5 s）',
  ]);
  const regressed = describeDrillReportComparison(compareDrillReports(CANDIDATE, BASELINE));
  assert.equal(regressed[1], '通过情况：通过 → 未通过；召回变化：-80%；延迟变化：不适用');
  const same = describeDrillReportComparison(compareDrillReports(CANDIDATE, { ...CANDIDATE, recall: 0.6, latencyS: 15 }));
  assert.ok(same[1]?.includes('保持通过；召回变化：-20%；延迟变化：+3 s'));
  const neutral = describeDrillReportComparison(compareDrillReports(BASELINE, BASELINE));
  assert.ok(neutral[1]?.includes('保持未通过；召回变化：0%；延迟变化：不适用'));

  const json = serializeDrillReportComparison(comparison);
  assert.equal(json, serializeDrillReportComparison(comparison));
  assert.deepEqual(JSON.parse(json), comparison);
  assert.ok(json.includes('\n  "delta": {'));
});
