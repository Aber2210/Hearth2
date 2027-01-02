// F3-07 runtime advisory history zone filter, filtered export and download name (WU-165): adds a zone
// dimension on top of the status filter while keeping the WU-160 default export shape unchanged.
import assert from 'node:assert/strict';
import test from 'node:test';
import { RuntimeAdvisoryHistorySchema } from '@hearth/protocol';
import {
  filterRuntimeHistory, runtimeHistoryFileName, runtimeHistoryZones, serializeRuntimeHistory,
} from '../src/lib/runtime.ts';

const livingOpen = RuntimeAdvisoryHistorySchema.parse({
  id: 'zone-degraded:living', type: 'zone-degraded', zoneId: 'living', zoneName: '客厅',
  raisedAt: 610, baseline: 0.8, quality: 0.4, dropRatio: 0.5, reports: 6,
  suggestions: [{
    kind: 'relocate', zoneId: 'living', zoneName: '客厅', techId: 'mmwave-fmcw', mount: 'ceiling',
    pos: [2, 3.5], heightM: 2.55, fromQ: 0.4, toQ: 0.7, reason: '候选位点平均链路质量更高',
  }],
});
const livingCleared = RuntimeAdvisoryHistorySchema.parse({
  id: 'zone-degraded:living', type: 'zone-degraded', zoneId: 'living', zoneName: '客厅',
  raisedAt: 410, clearedAt: 710, baseline: 0.82, quality: 0.4, dropRatio: 0.51, reports: 5,
  clearedQuality: 0.8, suggestions: [],
});
const hallCleared = RuntimeAdvisoryHistorySchema.parse({
  id: 'zone-degraded:hall', type: 'zone-degraded', zoneId: 'hall', zoneName: '走廊',
  raisedAt: 510, clearedAt: 910, baseline: 0.75, quality: 0.3, dropRatio: 0.6, reports: 8,
  clearedQuality: 0.75, suggestions: [],
});
const HISTORY = [livingOpen, hallCleared, livingCleared];

test('F3-07 runtime history filters by zone and lists zone counts in stable order (WU-165)', () => {
  assert.deepEqual(runtimeHistoryZones(undefined), []);
  assert.deepEqual(runtimeHistoryZones([]), []);
  assert.deepEqual(runtimeHistoryZones(HISTORY), [
    { zoneId: 'hall', zoneName: '走廊', count: 1 },
    { zoneId: 'living', zoneName: '客厅', count: 2 },
  ]);
  const livingAll = filterRuntimeHistory(HISTORY, 'all', 'living');
  assert.deepEqual(livingAll.map((entry) => entry.raisedAt), [610, 410]);
  assert.notEqual(livingAll[0], livingOpen, 'returns fresh entry copies');
  livingAll.pop();
  assert.equal(HISTORY.length, 3, 'source history stays intact');
  assert.deepEqual(filterRuntimeHistory(HISTORY, 'open', 'living').map((entry) => entry.raisedAt), [610]);
  assert.deepEqual(filterRuntimeHistory(HISTORY, 'cleared', 'living').map((entry) => entry.raisedAt), [410]);
  assert.deepEqual(filterRuntimeHistory(HISTORY, 'all', 'hall').map((entry) => entry.raisedAt), [510]);
  assert.deepEqual(filterRuntimeHistory(HISTORY, 'open', 'hall'), []);
  assert.deepEqual(filterRuntimeHistory(HISTORY, 'cleared', 'hall').map((entry) => entry.raisedAt), [510]);
  assert.deepEqual(filterRuntimeHistory(HISTORY, 'all', 'missing'), []);
  assert.deepEqual(filterRuntimeHistory(HISTORY, 'all', ''), HISTORY);
  assert.deepEqual(filterRuntimeHistory(HISTORY, 'all', null), HISTORY);
  assert.deepEqual(filterRuntimeHistory(undefined, 'cleared', 'living'), []);
});

test('F3-07 runtime history export records zone and status filters and names files safely (WU-165)', () => {
  const at = '2026-12-22T05:00:00.000Z';
  const data = { at, history: HISTORY };
  assert.equal(serializeRuntimeHistory(data), serializeRuntimeHistory(data, 'all', null));
  const base = JSON.parse(serializeRuntimeHistory(data)) as Record<string, unknown>;
  assert.equal('filter' in base, false);
  assert.equal('zoneId' in base, false);
  assert.equal(base.count, 3);

  const living = JSON.parse(serializeRuntimeHistory(data, 'all', 'living')) as {
    filter?: string; zoneId?: string; count: number; history: { raisedAt: number }[];
  };
  assert.equal('filter' in living, false);
  assert.equal(living.zoneId, 'living');
  assert.equal(living.count, 2);
  assert.deepEqual(living.history.map((entry) => entry.raisedAt), [610, 410]);

  const hallOpen = JSON.parse(serializeRuntimeHistory(data, 'open', 'hall')) as {
    filter?: string; zoneId?: string; count: number; history: unknown[];
  };
  assert.equal(hallOpen.filter, 'open');
  assert.equal(hallOpen.zoneId, 'hall');
  assert.equal(hallOpen.count, 0);
  assert.deepEqual(hallOpen.history, []);

  const livingCleared = JSON.parse(serializeRuntimeHistory(data, 'cleared', 'living')) as {
    filter?: string; zoneId?: string; count: number; history: { raisedAt: number }[];
  };
  assert.equal(livingCleared.filter, 'cleared');
  assert.equal(livingCleared.zoneId, 'living');
  assert.equal(livingCleared.count, 1);
  assert.deepEqual(livingCleared.history.map((entry) => entry.raisedAt), [410]);
  assert.equal(serializeRuntimeHistory(data, 'all', 'living'), serializeRuntimeHistory(data, 'all', 'living'));
  const blank = JSON.parse(serializeRuntimeHistory(data, 'all', '')) as Record<string, unknown>;
  assert.equal('zoneId' in blank, false);

  assert.equal(runtimeHistoryFileName(), 'runtime-history.json');
  assert.equal(runtimeHistoryFileName('all'), 'runtime-history.json');
  assert.equal(runtimeHistoryFileName('open'), 'runtime-history-open.json');
  assert.equal(runtimeHistoryFileName('cleared'), 'runtime-history-cleared.json');
  assert.equal(runtimeHistoryFileName('all', 'living'), 'runtime-history-living.json');
  assert.equal(runtimeHistoryFileName('open', 'living'), 'runtime-history-open-living.json');
  assert.equal(runtimeHistoryFileName('cleared', 'hall-2'), 'runtime-history-cleared-hall-2.json');
  assert.equal(runtimeHistoryFileName('all', '测试 / 一居'), 'runtime-history-zone.json');
  assert.equal(runtimeHistoryFileName('all', ''), 'runtime-history.json');
});
