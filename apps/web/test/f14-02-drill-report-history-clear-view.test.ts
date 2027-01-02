// F14-02 drill report history clear view helpers (WU-175): owner clear confirmation message, clear response
// contract and empty-history export after clearing.
import assert from 'node:assert/strict';
import test from 'node:test';
import { DrillReportClearResponseSchema } from '@hearth/protocol';
import { describeDrillReportsCleared, serializeDrillReportHistory } from '../src/lib/drillReport.ts';

test('F14-02 drill report history clear message reports the removed count (WU-175)', () => {
  assert.equal(describeDrillReportsCleared(0), '报告历史已为空，无需清除。');
  assert.equal(describeDrillReportsCleared(3), '已清除 3 条演练评测报告历史；进行中轮次不受影响。');
  assert.notEqual(describeDrillReportsCleared(1), describeDrillReportsCleared(0));
});

test('F14-02 clear response schema validates hub replies and cleared history exports as empty (WU-175)', () => {
  const ok = DrillReportClearResponseSchema.parse({ ok: true, cleared: 2, at: '2026-12-22T07:00:00.000Z' });
  assert.deepEqual(ok, { ok: true, cleared: 2, at: '2026-12-22T07:00:00.000Z' });
  assert.equal(DrillReportClearResponseSchema.safeParse({ ok: true, cleared: 0, at: 'x' }).success, true);
  assert.equal(DrillReportClearResponseSchema.safeParse({ ok: false, cleared: 0, at: 'x' }).success, false);
  assert.equal(DrillReportClearResponseSchema.safeParse({ ok: true, cleared: -1, at: 'x' }).success, false);
  assert.equal(DrillReportClearResponseSchema.safeParse({ ok: true, cleared: 1.5, at: 'x' }).success, false);
  assert.equal(DrillReportClearResponseSchema.safeParse({ ok: true, cleared: 1 }).success, false);

  const exported = JSON.parse(serializeDrillReportHistory({ at: '2026-12-22T07:00:00.000Z', reports: [] })) as {
    schemaVersion: number; exportedAt: string; count: number; reports: unknown[];
  };
  assert.equal(exported.schemaVersion, 1);
  assert.equal(exported.exportedAt, '2026-12-22T07:00:00.000Z');
  assert.equal(exported.count, 0);
  assert.deepEqual(exported.reports, []);
});
