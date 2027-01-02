// F3-07 runtime adaptation presentation helpers (WU-133): Chinese zone/advisory/suggestion summaries and counts.
import assert from 'node:assert/strict';
import test from 'node:test';
import { RuntimeAdaptationResponseSchema } from '@hearth/protocol';
import {
  RUNTIME_KIND_LABEL, RUNTIME_STATUS_LABEL, describeRuntimeAdvisory, describeRuntimeHistory,
  describeRuntimeSuggestion, describeRuntimeZone, summarizeRuntime,
} from '../src/lib/runtime.ts';

test('F3-07 runtime helpers describe zone views, advisories and suggestions in Chinese (WU-133)', () => {
  assert.deepEqual(RUNTIME_STATUS_LABEL, { learning: '学习中', ok: '正常', degraded: '退化', insufficient: '样本不足' });
  assert.deepEqual(RUNTIME_KIND_LABEL, { relocate: '移位', retune: '调向', add: '增点' });
  const payload = RuntimeAdaptationResponseSchema.parse({
    at: '2026-12-17T03:00:00.000Z',
    zones: [
      {
        zoneId: 'living', zoneName: '客厅', status: 'degraded', baseline: 0.8, quality: 0.4, dropRatio: 0.5,
        reports: 6, baselineProgress: 3, degradedWindows: 2,
      },
      { zoneId: 'bedroom', zoneName: '卧室', status: 'ok', baseline: 0.7, quality: 0.68, dropRatio: 0.03, reports: 12, baselineProgress: 6, degradedWindows: 0 },
      { zoneId: 'study', zoneName: '书房', status: 'learning', reports: 0, baselineProgress: 0, degradedWindows: 0 },
      { zoneId: 'hall', zoneName: '走廊', status: 'insufficient', baseline: 0.75, quality: 0.2, reports: 2, baselineProgress: 6, degradedWindows: 0 },
    ],
    advisories: [
      {
        id: 'zone-degraded:living', type: 'zone-degraded', phase: 'raised', t: 510, zoneId: 'living', zoneName: '客厅',
        baseline: 0.8, quality: 0.4, dropRatio: 0.5, reports: 6,
        suggestions: [
          {
            kind: 'relocate', zoneId: 'living', zoneName: '客厅', techId: 'mmwave-fmcw', mount: 'ceiling',
            pos: [2, 3.5], heightM: 2.55, fromQ: 0.4, toQ: 0.7, reason: '客厅平均上报置信度较基线下降 50%，候选位点平均链路质量更高',
          },
          { kind: 'retune', zoneId: 'living', zoneName: '客厅', placementId: 'mmwave-fmcw-17', parameter: 'review', fromQ: 0.4, toQ: 0.4, reason: '客厅无可自动改善的朝向，建议现场复核' },
        ],
      },
      {
        id: 'zone-degraded:hall', type: 'zone-degraded', phase: 'cleared', t: 700, zoneId: 'hall', zoneName: '走廊',
        baseline: 0.75, quality: 0.74, dropRatio: 0.01, reports: 21, suggestions: [],
      },
    ],
    history: [
      {
        id: 'zone-degraded:living', type: 'zone-degraded', zoneId: 'living', zoneName: '客厅',
        raisedAt: 510, clearedAt: 910, baseline: 0.8, quality: 0.4, dropRatio: 0.5, reports: 6, clearedQuality: 0.8,
        suggestions: [
          {
            kind: 'relocate', zoneId: 'living', zoneName: '客厅', techId: 'mmwave-fmcw', mount: 'ceiling',
            pos: [2, 3.5], heightM: 2.55, fromQ: 0.4, toQ: 0.7, reason: '候选位点平均链路质量更高',
          },
        ],
      },
      {
        id: 'zone-degraded:bedroom', type: 'zone-degraded', zoneId: 'bedroom', zoneName: '卧室',
        raisedAt: 620, baseline: 0.7, quality: 0.5, dropRatio: 0.29, reports: 12, suggestions: [],
      },
    ],
  });
  const [living, bedroom, study, hall] = payload.zones;
  assert.ok(living && bedroom && study && hall);
  assert.equal(
    describeRuntimeZone(living),
    '客厅（退化），基线 0.80，当前 0.40，降幅 50%，基线进度 3 窗，连续退化 2 窗，上窗报告 6',
  );
  assert.equal(
    describeRuntimeZone(bedroom),
    '卧室（正常），基线 0.70，当前 0.68，降幅 3%，基线进度 6 窗，上窗报告 12',
  );
  assert.equal(describeRuntimeZone(study), '书房（学习中），基线进度 0 窗');
  assert.equal(
    describeRuntimeZone(hall),
    '走廊（样本不足），基线 0.75，当前 0.20，基线进度 6 窗，上窗报告 2',
  );
  const relocate = payload.advisories[0]?.suggestions[0];
  const retune = payload.advisories[0]?.suggestions[1];
  assert.ok(relocate && retune);
  assert.equal(
    describeRuntimeSuggestion(relocate),
    '移位 mmwave-fmcw @ (2.0, 3.5)：0.40 → 0.70（客厅平均上报置信度较基线下降 50%，候选位点平均链路质量更高）',
  );
  assert.equal(
    describeRuntimeSuggestion(retune),
    '调向 [review]：0.40 → 0.40（客厅无可自动改善的朝向，建议现场复核）',
  );
  const raised = payload.advisories[0];
  const cleared = payload.advisories[1];
  assert.ok(raised && cleared);
  assert.equal(describeRuntimeAdvisory(raised), '触发 客厅：基线 0.80 → 0.40（降幅 50%，6 条报告，t=510.0 s）');
  assert.equal(describeRuntimeAdvisory(cleared), '清除 走廊：基线 0.75 → 0.74（降幅 1%，21 条报告，t=700.0 s）');
  assert.deepEqual(summarizeRuntime(payload), { total: 4, degraded: 1, open: 2 });
  const [clearedHistory, openHistory] = payload.history ?? [];
  assert.ok(clearedHistory && openHistory);
  assert.equal(
    describeRuntimeHistory(clearedHistory),
    '客厅：t=510.0 s 触发，基线 0.80 → 0.40（降幅 50%），t=910.0 s 清除（持续 400.0 s，恢复 0.80），建议 1 条',
  );
  assert.equal(
    describeRuntimeHistory(openHistory),
    '卧室：t=620.0 s 触发，基线 0.70 → 0.50（降幅 29%），尚未清除，建议 0 条',
  );
  assert.equal(
    RuntimeAdaptationResponseSchema.safeParse({ ...payload, history: [{ id: 'bad' }] }).success,
    false,
    'malformed history entries are rejected',
  );
  const { history: _omitted, ...legacy } = payload;
  assert.equal(RuntimeAdaptationResponseSchema.safeParse(legacy).success, true, 'responses before WU-150 still parse');
});
