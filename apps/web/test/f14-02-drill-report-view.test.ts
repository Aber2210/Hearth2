// F14-02 drill evaluation report Web helpers (WU-162): Chinese outcome/metrics/alert wording and JSON export.
import assert from 'node:assert/strict';
import test from 'node:test';
import { DrillReportResponseSchema } from '@hearth/protocol';
import {
  describeDrillReportAlert, describeDrillReportFalsePositives, describeDrillReportMetrics, describeDrillReportOutcome,
  drillReportFileName, serializeDrillReport,
} from '../src/lib/drillReport.ts';

const FALL = DrillReportResponseSchema.parse({
  at: '2026-12-22T01:00:41.000Z',
  report: {
    drillId: 'fall-living-room', name: '客厅跌倒', mode: 'care', expectAlert: 'fall',
    startedAt: '2026-12-22T01:00:00.000Z', endedAt: '2026-12-22T01:00:40.000Z', reason: '演练结束',
    durationS: 130, elapsedS: 40.5, expectedRaises: 2, falsePositives: 0, falsePositiveTypes: [],
    recall: 1, latencyS: 15.25, pass: true,
    alerts: [{ type: 'fall', count: 2, firstAtS: 15.25, severity: 'critical' }],
  },
});
const NEGATIVE = DrillReportResponseSchema.parse({
  at: '2026-12-22T01:02:01.000Z',
  report: {
    drillId: 'two-people-crossing', name: '两人交错', mode: 'care', expectAlert: 'none',
    startedAt: '2026-12-22T01:01:00.000Z', endedAt: '2026-12-22T01:02:00.000Z', reason: '演练结束',
    durationS: 60, elapsedS: 60, expectedRaises: 0, falsePositives: 2, falsePositiveTypes: ['fall', 'intrusion'],
    recall: null, latencyS: null, pass: false,
    alerts: [
      { type: 'fall', count: 1, firstAtS: 12, severity: 'severe' },
      { type: 'intrusion', count: 1, firstAtS: 30, severity: 'warning' },
    ],
  },
});
const MISSED = DrillReportResponseSchema.parse({
  at: '2026-12-22T01:02:01.000Z',
  report: {
    drillId: 'apnea-in-bed', name: '睡眠呼吸暂停', mode: 'night', expectAlert: 'apnea',
    startedAt: '2026-12-22T01:00:00.000Z', endedAt: '2026-12-22T01:00:20.000Z', reason: '演练结束',
    durationS: 120, elapsedS: 20, expectedRaises: 0, falsePositives: 0, falsePositiveTypes: [],
    recall: 0, latencyS: null, pass: false, alerts: [],
  },
});

test('F14-02 drill report helpers describe verdict, metrics, alerts and false positives (WU-162)', () => {
  const fall = FALL.report;
  const negative = NEGATIVE.report;
  const missed = MISSED.report;
  assert.ok(fall && negative && missed);
  assert.equal(describeDrillReportOutcome(fall), '客厅跌倒（fall-living-room）· 应报跌倒 · 通过 · 演练结束');
  assert.equal(
    describeDrillReportMetrics(fall),
    '用时 41 s / 130 s（00:40 / 02:10）；预期触发 2 次；无误报；召回 100%；延迟 15.25 s',
  );
  assert.equal(describeDrillReportFalsePositives(fall), '无误报');
  assert.equal(
    describeDrillReportAlert(fall.alerts[0]!),
    '跌倒（fall）· 紧急 · 首次 15.25 s · 共 2 次',
  );
  assert.equal(describeDrillReportOutcome(negative), '两人交错（two-people-crossing）· 不应误报 · 未通过 · 演练结束');
  assert.equal(
    describeDrillReportMetrics(negative),
    '用时 60 s / 60 s（01:00 / 01:00）；预期触发 0 次；误报 2 次（跌倒、入侵）；召回 阴性对照（不适用）；延迟 —',
  );
  assert.equal(describeDrillReportFalsePositives(negative), '误报 2 次（跌倒、入侵）');
  assert.equal(
    describeDrillReportAlert(negative.alerts[1]!),
    '入侵（intrusion）· 警告 · 首次 30 s · 共 1 次',
  );
  assert.equal(describeDrillReportOutcome(missed), '睡眠呼吸暂停（apnea-in-bed）· 应报呼吸暂停 · 未通过 · 演练结束');
  assert.equal(
    describeDrillReportMetrics(missed),
    '用时 20 s / 120 s（00:20 / 02:00）；预期触发 0 次；无误报；召回 0%；延迟 —',
  );
});

test('F14-02 drill report export is deterministic JSON and sanitizes download names (WU-162)', () => {
  const text = serializeDrillReport(FALL);
  assert.equal(text, serializeDrillReport(FALL));
  const parsed = JSON.parse(text) as { schemaVersion: number; exportedAt: string; report: unknown };
  assert.equal(parsed.schemaVersion, 1);
  assert.equal(parsed.exportedAt, '2026-12-22T01:00:41.000Z');
  assert.deepEqual(parsed.report, FALL.report);
  assert.ok(text.startsWith('{\n  "schemaVersion": 1,'));
  assert.ok(text.includes('\n  "report": {'), 'pretty-printed with the report object');

  const empty = JSON.parse(serializeDrillReport({ at: '2026-12-22T01:00:00.000Z', report: null })) as {
    schemaVersion: number; exportedAt: string; report: unknown;
  };
  assert.deepEqual(empty, { schemaVersion: 1, exportedAt: '2026-12-22T01:00:00.000Z', report: null });

  const report = FALL.report;
  assert.ok(report);
  assert.equal(drillReportFileName(report), 'drill-report-fall-living-room.json');
  assert.equal(drillReportFileName({ ...report, drillId: '测试 / round 1' }), 'drill-report-round_1.json');
  assert.equal(drillReportFileName({ ...report, drillId: '演练' }), 'drill-report-drill.json');
});
