// F3-07 runtime advisory history status filter (WU-160): open vs cleared history entries and filtered export.
import assert from 'node:assert/strict';
import test from 'node:test';
import { RuntimeAdvisoryHistorySchema } from '@hearth/protocol';
import {
  RUNTIME_HISTORY_FILTER_LABEL, filterRuntimeHistory, serializeRuntimeHistory,
} from '../src/lib/runtime.ts';

const openEntry = RuntimeAdvisoryHistorySchema.parse({
  id: 'zone-degraded:living', type: 'zone-degraded', zoneId: 'living', zoneName: '客厅',
  raisedAt: 610, baseline: 0.8, quality: 0.4, dropRatio: 0.5, reports: 6,
  suggestions: [{
    kind: 'relocate', zoneId: 'living', zoneName: '客厅', techId: 'mmwave-fmcw', mount: 'ceiling',
    pos: [2, 3.5], heightM: 2.55, fromQ: 0.4, toQ: 0.7, reason: '候选位点平均链路质量更高',
  }],
});
const clearedEntry = RuntimeAdvisoryHistorySchema.parse({
  id: 'zone-degraded:hall', type: 'zone-degraded', zoneId: 'hall', zoneName: '走廊',
  raisedAt: 510, clearedAt: 910, baseline: 0.75, quality: 0.3, dropRatio: 0.6, reports: 8,
  clearedQuality: 0.75, suggestions: [],
});
const HISTORY = [clearedEntry, openEntry];

test('F3-07 history filter splits open and cleared cycles and keeps all for the default filter (WU-160)', () => {
  assert.deepEqual(RUNTIME_HISTORY_FILTER_LABEL, { all: '全部', open: '未清除', cleared: '已清除' });
  const all = filterRuntimeHistory(HISTORY, 'all');
  assert.deepEqual(all, HISTORY);
  assert.notEqual(all, HISTORY, 'returns a fresh array');
  all.pop();
  assert.equal(HISTORY.length, 2, 'mutating the filtered array leaves the source history untouched');
  assert.deepEqual(filterRuntimeHistory(HISTORY, 'open').map((entry) => entry.id), ['zone-degraded:living']);
  assert.equal(filterRuntimeHistory(HISTORY, 'open')[0]?.clearedAt, undefined);
  assert.deepEqual(filterRuntimeHistory(HISTORY, 'cleared').map((entry) => entry.id), ['zone-degraded:hall']);
  assert.equal(filterRuntimeHistory(HISTORY, 'cleared')[0]?.clearedAt, 910);
  assert.deepEqual(filterRuntimeHistory(undefined, 'all'), []);
  assert.deepEqual(filterRuntimeHistory([], 'open'), []);
  assert.deepEqual(filterRuntimeHistory([], 'cleared'), []);
});

test('F3-07 history export keeps the old shape for all and records the filter for open/cleared (WU-160)', () => {
  const at = '2026-12-22T04:00:00.000Z';
  const allRaw = JSON.parse(serializeRuntimeHistory({ at, history: HISTORY })) as {
    schemaVersion: number; exportedAt: string; filter?: string; count: number; history: unknown[];
  };
  assert.equal(allRaw.schemaVersion, 1);
  assert.equal(allRaw.exportedAt, at);
  assert.equal('filter' in allRaw, false, 'default all export keeps the WU-157 shape');
  assert.equal(allRaw.count, 2);
  assert.deepEqual(allRaw.history, HISTORY);
  assert.equal(serializeRuntimeHistory({ at, history: HISTORY }), serializeRuntimeHistory({ at, history: HISTORY }, 'all'));

  const openRaw = JSON.parse(serializeRuntimeHistory({ at, history: HISTORY }, 'open')) as {
    filter?: string; count: number; history: { id: string; clearedAt?: number }[];
  };
  assert.equal(openRaw.filter, 'open');
  assert.equal(openRaw.count, 1);
  assert.deepEqual(openRaw.history, [openEntry]);
  assert.equal(openRaw.history[0]?.clearedAt, undefined);

  const clearedRaw = JSON.parse(serializeRuntimeHistory({ at, history: HISTORY }, 'cleared')) as {
    filter?: string; count: number; history: { id: string; clearedAt?: number }[];
  };
  assert.equal(clearedRaw.filter, 'cleared');
  assert.equal(clearedRaw.count, 1);
  assert.deepEqual(clearedRaw.history, [clearedEntry]);
  assert.equal(clearedRaw.history[0]?.clearedAt, 910);

  const emptyRaw = JSON.parse(serializeRuntimeHistory({ at, history: [] }, 'cleared')) as { filter?: string; count: number; history: unknown[] };
  assert.equal(emptyRaw.filter, 'cleared');
  assert.equal(emptyRaw.count, 0);
  assert.deepEqual(emptyRaw.history, []);
});
