// F3-07 runtime advisory history export helper (WU-157): deterministic JSON document for the Web panel.
import assert from 'node:assert/strict';
import test from 'node:test';
import { RuntimeAdvisoryHistorySchema } from '@hearth/protocol';
import { serializeRuntimeHistory } from '../src/lib/runtime.ts';

const entry = RuntimeAdvisoryHistorySchema.parse({
  id: 'zone-degraded:living', type: 'zone-degraded', zoneId: 'living', zoneName: '客厅',
  raisedAt: 510, clearedAt: 910, baseline: 0.8, quality: 0.4, dropRatio: 0.5, reports: 6, clearedQuality: 0.8,
  suggestions: [{
    kind: 'relocate', zoneId: 'living', zoneName: '客厅', techId: 'mmwave-fmcw', mount: 'ceiling',
    pos: [2, 3.5], heightM: 2.55, fromQ: 0.4, toQ: 0.7, reason: '候选位点平均链路质量更高',
  }],
});

test('F3-07 runtime history export is deterministic JSON with count and full cycles (WU-157)', () => {
  const serialized = serializeRuntimeHistory({ at: '2026-12-22T03:00:00.000Z', history: [entry] });
  assert.equal(serialized, serializeRuntimeHistory({ at: '2026-12-22T03:00:00.000Z', history: [entry] }));
  const parsed = JSON.parse(serialized) as {
    schemaVersion: number; exportedAt: string; count: number; history: unknown[];
  };
  assert.equal(parsed.schemaVersion, 1);
  assert.equal(parsed.exportedAt, '2026-12-22T03:00:00.000Z');
  assert.equal(parsed.count, 1);
  assert.equal(parsed.history.length, 1);
  assert.deepEqual(RuntimeAdvisoryHistorySchema.parse(parsed.history[0]), entry);
  const raw = parsed.history[0] as { suggestions: { pos?: [number, number] }[] };
  assert.deepEqual(raw.suggestions[0]?.pos, [2, 3.5]);

  const empty = JSON.parse(serializeRuntimeHistory({ at: '2026-12-22T03:00:00.000Z', history: [] })) as {
    count: number; history: unknown[];
  };
  assert.equal(empty.count, 0);
  assert.deepEqual(empty.history, []);
  const absent = JSON.parse(serializeRuntimeHistory({ at: '2026-12-22T03:00:00.000Z' })) as {
    count: number; history: unknown[];
  };
  assert.equal(absent.count, 0);
  assert.deepEqual(absent.history, []);
});
