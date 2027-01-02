// F3-07 runtime apply draft (WU-179): a review-only JSON draft of the open degradation suggestions, with
// per-kind counts and deterministic serialization. Nothing is written back to a plan or sent to the hub.
import assert from 'node:assert/strict';
import test from 'node:test';
import type { RuntimeAdaptationResponse } from '@hearth/protocol';
import {
  RUNTIME_APPLY_DRAFT_FILE, buildRuntimeApplyDraft, describeRuntimeApplyDraft, serializeRuntimeApplyDraft,
} from '../src/lib/runtime.ts';

const DATA: Pick<RuntimeAdaptationResponse, 'at' | 'advisories'> = {
  at: '2026-12-22T08:00:00.000Z',
  advisories: [
    {
      id: 'amb-1', type: 'zone-degraded', phase: 'raised', t: 120, zoneId: 'living', zoneName: '客厅',
      baseline: 0.9, quality: 0.5, dropRatio: 0.44, reports: 12,
      suggestions: [
        { kind: 'relocate', zoneId: 'living', zoneName: '客厅', placementId: 'p1', techId: 'mmwave', mount: 'ceiling', pos: [2.5, 1.5], heightM: 2.7, yawDeg: 90, tiltDeg: 15, fromQ: 0.82, toQ: 0.9, reason: '遮挡' },
        { kind: 'retune', zoneId: 'living', zoneName: '客厅', placementId: 'p2', parameter: 'range', fromQ: 0.7, toQ: 0.8, reason: '阈值' },
      ],
    },
    { id: 'amb-2', type: 'zone-degraded', phase: 'cleared', t: 200, zoneId: 'hall', zoneName: '走廊', baseline: 0.8, quality: 0.78, dropRatio: 0.02, reports: 3, suggestions: [] },
    { id: 'amb-3', type: 'zone-degraded', phase: 'raised', t: 260, zoneId: 'bed', zoneName: '卧室', baseline: 0.85, quality: 0.4, dropRatio: 0.53, reports: 9, suggestions: [{ kind: 'add', zoneId: 'bed', zoneName: '卧室', techId: 'pir', fromQ: 0.4, toQ: 0.85, reason: '盲区' }] },
  ],
};

test('F3-07 runtime apply draft copies open suggestions and marks itself unapplied (WU-179)', () => {
  assert.equal(RUNTIME_APPLY_DRAFT_FILE, 'runtime-apply-draft.json');
  const draft = buildRuntimeApplyDraft(DATA);
  assert.equal(draft.schemaVersion, 1);
  assert.equal(draft.exportedAt, DATA.at);
  assert.equal(draft.applied, false);
  assert.equal(draft.count, 3);
  assert.deepEqual(draft.advisories.map((advisory) => advisory.advisoryId), ['amb-1', 'amb-3']);
  const first = draft.advisories[0]!;
  assert.equal(first.zoneName, '客厅');
  assert.equal(first.suggestions.length, 2);
  assert.deepEqual(first.suggestions[0], {
    index: 0, kind: 'relocate', kindLabel: '移位', placementId: 'p1', techId: 'mmwave', mount: 'ceiling',
    pos: [2.5, 1.5], heightM: 2.7, yawDeg: 90, tiltDeg: 15, fromQ: 0.82, toQ: 0.9, reason: '遮挡',
    summary: '移位 mmwave @ (2.5, 1.5)：0.82 → 0.90（遮挡）',
  });
  assert.equal(first.suggestions[1]?.index, 1);
  assert.equal(first.suggestions[1]?.summary, '调向 [range]：0.70 → 0.80（阈值）');
  assert.equal('pos' in (first.suggestions[1] ?? {}), false);
  assert.equal(draft.advisories[1]?.suggestions[0]?.summary, '增点 pir：0.40 → 0.85（盲区）');

  first.suggestions[0]!.pos![0] = 99;
  first.suggestions[0]!.reason = 'changed';
  draft.advisories[1]!.suggestions.push({ ...first.suggestions[1]! });
  assert.deepEqual(DATA.advisories[0]?.suggestions[0]?.pos, [2.5, 1.5]);
  assert.equal(DATA.advisories[0]?.suggestions[0]?.reason, '遮挡');
  assert.equal(DATA.advisories[2]?.suggestions.length, 1);
  assert.equal(buildRuntimeApplyDraft(DATA).advisories[0]?.suggestions[0]?.reason, '遮挡');
});

test('F3-07 runtime apply draft summary counts kinds and serializes deterministically (WU-179)', () => {
  const draft = buildRuntimeApplyDraft(DATA);
  assert.equal(describeRuntimeApplyDraft(draft), '建议应用草案（未应用）：2 条建议、共 3 项调整（移位 1 / 调向 1 / 增点 1）；需人工复核后再修改方案。');
  const empty = buildRuntimeApplyDraft({ at: '2026-12-22T08:00:00.000Z', advisories: [] });
  assert.equal(empty.count, 0);
  assert.deepEqual(empty.advisories, []);
  assert.equal(describeRuntimeApplyDraft(empty), '建议应用草案（未应用）：0 条建议、共 0 项调整（移位 0 / 调向 0 / 增点 0）；需人工复核后再修改方案。');
  const noSuggestions = buildRuntimeApplyDraft({ at: 'x', advisories: [DATA.advisories[1]!] });
  assert.equal(noSuggestions.count, 0);
  assert.deepEqual(noSuggestions.advisories, []);
  const json = serializeRuntimeApplyDraft(DATA);
  assert.equal(json, serializeRuntimeApplyDraft(DATA));
  assert.deepEqual(JSON.parse(json), draft);
  assert.ok(json.includes('\n  "advisories": ['));
  assert.ok(json.includes('"applied": false'));
});
