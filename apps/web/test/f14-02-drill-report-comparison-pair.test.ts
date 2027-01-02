// F14-02 drill report comparison pair (WU-184): compare any two distinct history rounds (not only the latest)
// with safe candidate/baseline fallbacks, honest "对比" wording and deterministic JSON exports.
import assert from 'node:assert/strict';
import test from 'node:test';
import type { DrillReport } from '@hearth/protocol';
import {
  compareDrillReports, describeDrillReportComparison, drillReportComparisonBaselineIndex,
  drillReportComparisonCandidateIndex, drillReportComparisonPair, serializeDrillReportComparison,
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
const R0 = report('fall-living-room', '客厅跌倒', true, '2026-12-22T06:03:00.000Z');
const R1 = report('fall-living-room', '客厅跌倒', false, '2026-12-22T06:02:00.000Z', {
  expectedRaises: 0, falsePositives: 1, falsePositiveTypes: ['intrusion'], recall: 0, latencyS: null,
});
const R2 = report('apnea-in-bed', '睡眠呼吸暂停', false, '2026-12-22T06:01:00.000Z', { recall: 0, latencyS: null });
const REPORTS = [R0, R1, R2];

test('F14-02 comparison pair selects any two distinct rounds with safe fallbacks (WU-184)', () => {
  assert.equal(drillReportComparisonCandidateIndex(0, 0), null);
  assert.equal(drillReportComparisonCandidateIndex(1, 0), null);
  assert.equal(drillReportComparisonCandidateIndex(3), 0);
  assert.equal(drillReportComparisonCandidateIndex(3, 2), 2);
  assert.equal(drillReportComparisonCandidateIndex(3, 3), 0);
  assert.equal(drillReportComparisonCandidateIndex(3, -1), 0);
  assert.equal(drillReportComparisonCandidateIndex(3, 1.5), 0);
  assert.equal(drillReportComparisonBaselineIndex(1, 0), null);
  assert.equal(drillReportComparisonBaselineIndex(3, 0), 1);
  assert.equal(drillReportComparisonBaselineIndex(3, 2), 0);
  assert.equal(drillReportComparisonBaselineIndex(3, 2, 1), 1);
  assert.equal(drillReportComparisonBaselineIndex(3, 2, 2), 0);
  assert.equal(drillReportComparisonBaselineIndex(3, 2, 3), 0);
  assert.equal(drillReportComparisonBaselineIndex(3, 3, 1), null);

  const defaultPair = drillReportComparisonPair(REPORTS);
  assert.deepEqual([defaultPair?.candidateIndex, defaultPair?.baselineIndex], [0, 1]);
  assert.equal(defaultPair?.candidate, R0);
  assert.equal(defaultPair?.baseline, R1);
  const custom = drillReportComparisonPair(REPORTS, 2, 1);
  assert.deepEqual([custom?.candidateIndex, custom?.baselineIndex], [2, 1]);
  assert.equal(custom?.candidate, R2);
  assert.equal(custom?.baseline, R1);
  const conflict = drillReportComparisonPair(REPORTS, 1, 1);
  assert.deepEqual([conflict?.candidateIndex, conflict?.baselineIndex], [1, 0]);
  const badCandidate = drillReportComparisonPair(REPORTS, 9, 2);
  assert.deepEqual([badCandidate?.candidateIndex, badCandidate?.baselineIndex], [0, 2]);
  const badBaseline = drillReportComparisonPair(REPORTS, 2, 9);
  assert.deepEqual([badBaseline?.candidateIndex, badBaseline?.baselineIndex], [2, 0]);
  assert.equal(drillReportComparisonPair([R0]), null);
  assert.equal(drillReportComparisonPair([], 0, 1), null);
});

test('F14-02 non-latest candidate comparison keeps deltas and description honest (WU-184)', () => {
  const pair = drillReportComparisonPair(REPORTS, 1, 0);
  assert.ok(pair);
  const comparison = compareDrillReports(pair.baseline, pair.candidate);
  assert.equal(comparison.delta.pass, 'regressed');
  assert.equal(comparison.delta.falsePositives, 1);
  assert.equal(comparison.delta.recall, -1);
  const lines = describeDrillReportComparison(comparison);
  assert.equal(lines[0], '基准：客厅跌倒（fall-living-room，2026-12-22T06:03:00.000Z）→ 对比：客厅跌倒（fall-living-room，2026-12-22T06:02:00.000Z）');
  assert.equal(lines[1], '通过情况：通过 → 未通过；召回变化：-100%；延迟变化：不适用');

  const older = drillReportComparisonPair(REPORTS, 2, 1);
  assert.ok(older);
  const olderCmp = compareDrillReports(older.baseline, older.candidate);
  assert.equal(olderCmp.delta.pass, 'same');
  assert.equal(olderCmp.delta.recall, 0);
  const json = serializeDrillReportComparison(olderCmp);
  assert.equal(json, serializeDrillReportComparison(olderCmp));
  assert.deepEqual(JSON.parse(json), olderCmp);
  assert.ok(describeDrillReportComparison(olderCmp)[0]?.includes('基准：客厅跌倒（fall-living-room，2026-12-22T06:02:00.000Z）→ 对比：睡眠呼吸暂停（apnea-in-bed，2026-12-22T06:01:00.000Z）'));
  assert.deepEqual(REPORTS, [R0, R1, R2]);
});
