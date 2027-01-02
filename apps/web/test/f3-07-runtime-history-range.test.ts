// F3-07 runtime advisory history raisedAt range filter (WU-220): inclusive bounds, validation of typed
// inputs, JSON/CSV exports and download names carry the range when present.
import assert from 'node:assert/strict';
import test from 'node:test';
import type { RuntimeAdvisoryHistoryRecord } from '@hearth/protocol';
import {
  filterRuntimeHistory, parseRuntimeHistoryRange, runtimeHistoryCsvFileName, runtimeHistoryFileName,
  serializeRuntimeHistory, serializeRuntimeHistoryCsv,
} from '../src/lib/runtime.ts';

const ENTRIES: RuntimeAdvisoryHistoryRecord[] = [
  { id: 'a', type: 'zone-degraded', zoneId: 'living', zoneName: '客厅', raisedAt: 610, baseline: 0.8, quality: 0.4, dropRatio: 0.5, reports: 6, suggestions: [] },
  { id: 'b', type: 'zone-degraded', zoneId: 'living', zoneName: '客厅', raisedAt: 510, clearedAt: 910, baseline: 0.75, quality: 0.3, dropRatio: 0.6, reports: 8, clearedQuality: 0.75, suggestions: [] },
  { id: 'c', type: 'zone-degraded', zoneId: 'hall', zoneName: '走廊', raisedAt: 410, clearedAt: 710, baseline: 0.82, quality: 0.4, dropRatio: 0.51, reports: 5, clearedQuality: 0.8, suggestions: [] },
  { id: 'd', type: 'zone-degraded', zoneId: 'hall', zoneName: '走廊', raisedAt: 310, baseline: 0.78, quality: 0.45, dropRatio: 0.42, reports: 4, suggestions: [] },
];
const DATA = { at: '2026-12-24T11:00:00.000Z', history: ENTRIES };

test('F3-07 runtime history range filter keeps inclusive raisedAt bounds and composes with other filters (WU-220)', () => {
  assert.deepEqual(filterRuntimeHistory(ENTRIES, 'all').map((entry) => entry.id), ['a', 'b', 'c', 'd']);
  assert.deepEqual(filterRuntimeHistory(ENTRIES, 'all', null, 'all', 400, 600).map((entry) => entry.id), ['b', 'c']);
  assert.deepEqual(filterRuntimeHistory(ENTRIES, 'all', null, 'all', 510, 610).map((entry) => entry.id), ['a', 'b'], 'both bounds are inclusive');
  assert.deepEqual(filterRuntimeHistory(ENTRIES, 'all', null, 'all', 450, null).map((entry) => entry.id), ['a', 'b']);
  assert.deepEqual(filterRuntimeHistory(ENTRIES, 'all', null, 'all', null, 410).map((entry) => entry.id), ['c', 'd']);
  assert.deepEqual(filterRuntimeHistory(ENTRIES, 'all', null, 'all', 400, 600).map((entry) => entry.raisedAt), [510, 410]);
  assert.deepEqual(filterRuntimeHistory(ENTRIES, 'all', null, 'all', 600, 400), [], 'inverted bounds match nothing');
  assert.deepEqual(filterRuntimeHistory(ENTRIES, 'open', null, 'all', 500, 700).map((entry) => entry.id), ['a']);
  assert.deepEqual(filterRuntimeHistory(ENTRIES, 'cleared', 'hall', 'all', 300, 500).map((entry) => entry.id), ['c']);
  const copy = filterRuntimeHistory(ENTRIES, 'all', null, 'all', 400, 600);
  assert.notEqual(copy[0], ENTRIES[1], 'entries are copied, not aliased');
  assert.equal(ENTRIES.length, 4, 'input history is not mutated');
});

test('F3-07 runtime history range parsing and exports include validated bounds (WU-220)', () => {
  assert.deepEqual(parseRuntimeHistoryRange('', ''), { fromS: null, toS: null });
  assert.deepEqual(parseRuntimeHistoryRange(' 400 ', ' 600 '), { fromS: 400, toS: 600 });
  assert.deepEqual(parseRuntimeHistoryRange('12.5', ''), { fromS: 12.5, toS: null });
  assert.equal(parseRuntimeHistoryRange('abc', '').error, '触发起始秒必须是数字');
  assert.equal(parseRuntimeHistoryRange('-1', '').error, '触发起始秒不能小于 0');
  assert.equal(parseRuntimeHistoryRange('', 'x').error, '触发结束秒必须是数字');
  const inverted = parseRuntimeHistoryRange('600', '400');
  assert.deepEqual(inverted, { fromS: null, toS: null, error: '触发起始秒不能大于结束秒' });
  const json = JSON.parse(serializeRuntimeHistory(DATA, 'all', null, 'all', 400, 600));
  assert.deepEqual(json.raisedAtRangeS, { fromS: 400, toS: 600 });
  assert.equal(json.count, 2);
  assert.deepEqual(json.history.map((entry: { id: string }) => entry.id), ['b', 'c']);
  assert.equal('raisedAtRangeS' in JSON.parse(serializeRuntimeHistory(DATA)), false);
  const csv = serializeRuntimeHistoryCsv(DATA, 'all', null, 'all', 400, 600).split('\r\n');
  assert.equal(csv.length, 4, 'header + two rows + trailing empty segment');
  assert.equal(csv[1]?.startsWith('b,living,客厅,510,'), true);
  assert.equal(csv[2]?.startsWith('c,hall,走廊,410,'), true);
  assert.equal(runtimeHistoryFileName(), 'runtime-history.json');
  assert.equal(runtimeHistoryFileName('open', 'living', 'retune', 400, 600), 'runtime-history-open-living-retune-from-400-to-600.json');
  assert.equal(runtimeHistoryFileName('all', null, 'all', 400, null), 'runtime-history-from-400.json');
  assert.equal(runtimeHistoryFileName('all', null, 'all', null, 600), 'runtime-history-to-600.json');
  assert.equal(runtimeHistoryCsvFileName('all', null, 'all', 400, 600), 'runtime-history-from-400-to-600.csv');
});
