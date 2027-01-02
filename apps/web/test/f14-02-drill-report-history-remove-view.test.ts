// F14-02 drill report history single-entry delete view helpers (WU-190): removal notice text, delete input/
// response schemas and mapping filtered history copies back to their source index.
import assert from 'node:assert/strict';
import test from 'node:test';
import { DrillReportDeleteInputSchema, DrillReportDeleteResponseSchema, type DrillReport } from '@hearth/protocol';
import { describeDrillReportRemoved, originalDrillReportIndex } from '../src/lib/drillReport.ts';

function report(patch: Partial<DrillReport> & { endedAt: string }): DrillReport {
  return {
    drillId: 'fall-living-room', name: '客厅跌倒', mode: 'care', expectAlert: 'fall',
    startedAt: '2026-12-22T06:00:00.000Z', reason: '演练结束', durationS: 130, elapsedS: 40,
    expectedRaises: 1, falsePositives: 0, falsePositiveTypes: [], recall: 1, latencyS: 12, pass: true,
    alerts: [{ type: 'fall', count: 1, firstAtS: 12, severity: 'critical' }],
    ...patch,
  };
}
const REMOVED = report({ drillId: 'apnea-in-bed', name: '睡眠呼吸暂停', endedAt: '2026-12-22T06:02:00.000Z' });
const OTHER = report({ endedAt: '2026-12-22T06:00:40.000Z' });

test('F14-02 drill report removal message names the removed round and remaining count (WU-190)', () => {
  assert.equal(
    describeDrillReportRemoved(REMOVED, 1),
    '已删除演练评测报告历史「睡眠呼吸暂停」（apnea-in-bed，2026-12-22T06:02:00.000Z）；剩余 1 条，进行中轮次不受影响。',
  );
  assert.equal(
    describeDrillReportRemoved(OTHER, 0),
    '已删除演练评测报告历史「客厅跌倒」（fall-living-room，2026-12-22T06:00:40.000Z）；剩余 0 条，进行中轮次不受影响。',
  );
  assert.notEqual(describeDrillReportRemoved(REMOVED, 1), describeDrillReportRemoved(REMOVED, 0));
});

test('F14-02 delete input/response schemas validate and filtered copies map back to source indices (WU-190)', () => {
  assert.equal(DrillReportDeleteInputSchema.safeParse({ index: 0 }).success, true);
  assert.equal(DrillReportDeleteInputSchema.safeParse({ index: 2 }).success, true);
  assert.equal(DrillReportDeleteInputSchema.safeParse({ index: -1 }).success, false);
  assert.equal(DrillReportDeleteInputSchema.safeParse({ index: 1.5 }).success, false);
  assert.equal(DrillReportDeleteInputSchema.safeParse({ index: '0' }).success, false);
  assert.equal(DrillReportDeleteInputSchema.safeParse({}).success, false);
  const ok = DrillReportDeleteResponseSchema.parse({ ok: true, removed: REMOVED, remaining: 1, at: '2026-12-22T06:03:00.000Z' });
  assert.equal(ok.removed.drillId, 'apnea-in-bed');
  assert.equal(ok.remaining, 1);
  assert.equal(DrillReportDeleteResponseSchema.safeParse({ ok: false, removed: REMOVED, remaining: 1, at: 'x' }).success, false);
  assert.equal(DrillReportDeleteResponseSchema.safeParse({ ok: true, removed: REMOVED, remaining: -1, at: 'x' }).success, false);
  assert.equal(DrillReportDeleteResponseSchema.safeParse({ ok: true, removed: { id: 'x' }, remaining: 0, at: 'x' }).success, false);

  const reports = [REMOVED, { ...OTHER }, { ...OTHER, endedAt: '2026-12-22T05:00:00.000Z' }];
  const copy = { ...reports[2]!, alerts: reports[2]!.alerts.map((alert) => ({ ...alert })) };
  assert.equal(originalDrillReportIndex(reports, copy), 2);
  assert.equal(originalDrillReportIndex(reports, { ...REMOVED }), 0);
  assert.equal(originalDrillReportIndex(reports, { ...OTHER, reason: '用户停止' }), -1);
  assert.equal(originalDrillReportIndex([], REMOVED), -1);
});
