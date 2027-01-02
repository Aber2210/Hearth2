// F3-07 runtime advisory history suggestion-kind filter (WU-191): filters history cycles containing a
// relocate/retune/add suggestion, records the kind in exports and appends it to download names.
import assert from 'node:assert/strict';
import test from 'node:test';
import type { RuntimeAdvisoryHistoryRecord, RuntimeSuggestionRecord } from '@hearth/protocol';
import {
  filterRuntimeHistory, RUNTIME_HISTORY_KIND_LABEL, runtimeHistoryCsvFileName, runtimeHistoryFileName,
  serializeRuntimeHistory, serializeRuntimeHistoryCsv,
} from '../src/lib/runtime.ts';

function suggestion(
  kind: RuntimeSuggestionRecord['kind'],
  patch: Partial<RuntimeSuggestionRecord> = {},
): RuntimeSuggestionRecord {
  return { kind, zoneId: 'living', zoneName: '客厅', fromQ: 0.4, toQ: 0.7, reason: '遮挡', ...patch };
}

const RELOCATE_RETUNE: RuntimeAdvisoryHistoryRecord = {
  id: 'amb-1', type: 'zone-degraded', zoneId: 'living', zoneName: '客厅', raisedAt: 610,
  baseline: 0.8, quality: 0.4, dropRatio: 0.5, reports: 6,
  suggestions: [
    suggestion('relocate', { placementId: 'p1', pos: [2, 3.5] }),
    suggestion('retune', { parameter: 'aim' }),
  ],
};
const CLEARED_ADD: RuntimeAdvisoryHistoryRecord = {
  id: 'amb-2', type: 'zone-degraded', zoneId: 'hall', zoneName: '走廊', raisedAt: 510, clearedAt: 910,
  baseline: 0.75, quality: 0.3, dropRatio: 0.6, reports: 8, clearedQuality: 0.75,
  suggestions: [
    suggestion('add', { zoneId: 'hall', zoneName: '走廊', techId: 'pir' }),
    suggestion('add', { zoneId: 'hall', zoneName: '走廊' }),
  ],
};
const CLEARED_RETUNE: RuntimeAdvisoryHistoryRecord = {
  id: 'amb-3', type: 'zone-degraded', zoneId: 'hall', zoneName: '走廊', raisedAt: 410, clearedAt: 710,
  baseline: 0.82, quality: 0.4, dropRatio: 0.51, reports: 5, clearedQuality: 0.8,
  suggestions: [suggestion('retune', { zoneId: 'hall', zoneName: '走廊', parameter: 'range' })],
};
const NO_SUGGESTIONS: RuntimeAdvisoryHistoryRecord = {
  id: 'amb-4', type: 'zone-degraded', zoneId: 'living', zoneName: '客厅', raisedAt: 310, clearedAt: 610,
  baseline: 0.78, quality: 0.45, dropRatio: 0.42, reports: 4, clearedQuality: 0.77, suggestions: [],
};
const HISTORY = [RELOCATE_RETUNE, CLEARED_ADD, CLEARED_RETUNE, NO_SUGGESTIONS];
const DATA = { at: '2026-12-22T11:00:00.000Z', history: HISTORY };

test('F3-07 runtime history filters by suggestion kind combined with status and zone (WU-191)', () => {
  assert.deepEqual(RUNTIME_HISTORY_KIND_LABEL, {
    all: '全部类型', relocate: '移位', retune: '调向', add: '增点',
  });
  assert.deepEqual(filterRuntimeHistory(HISTORY, 'all', null, 'all').map((entry) => entry.raisedAt), [610, 510, 410, 310]);
  assert.deepEqual(filterRuntimeHistory(HISTORY, 'all'), filterRuntimeHistory(HISTORY, 'all', null, 'all'));
  assert.deepEqual(filterRuntimeHistory(HISTORY, 'all', null, 'relocate').map((entry) => entry.raisedAt), [610]);
  assert.deepEqual(filterRuntimeHistory(HISTORY, 'all', null, 'retune').map((entry) => entry.raisedAt), [610, 410]);
  assert.deepEqual(filterRuntimeHistory(HISTORY, 'all', null, 'add').map((entry) => entry.raisedAt), [510]);
  assert.deepEqual(filterRuntimeHistory(HISTORY, 'cleared', 'hall', 'add').map((entry) => entry.raisedAt), [510]);
  assert.deepEqual(filterRuntimeHistory(HISTORY, 'open', 'hall', 'add'), []);
  assert.deepEqual(filterRuntimeHistory(HISTORY, 'cleared', 'hall', 'retune').map((entry) => entry.raisedAt), [410]);
  assert.deepEqual(filterRuntimeHistory(HISTORY, 'all', 'living', 'add'), []);
  assert.deepEqual(filterRuntimeHistory(HISTORY, 'cleared', 'living', 'all').map((entry) => entry.raisedAt), [310]);
  assert.deepEqual(filterRuntimeHistory(HISTORY, 'cleared', 'living', 'retune'), []);
  assert.deepEqual(filterRuntimeHistory(undefined, 'all', null, 'add'), []);
  assert.deepEqual(filterRuntimeHistory([], 'all', null, 'relocate'), []);

  const copied = filterRuntimeHistory(HISTORY, 'all', null, 'relocate');
  assert.notEqual(copied[0], RELOCATE_RETUNE, 'returns fresh entry copies');
  copied[0]!.raisedAt = 999;
  copied.pop();
  assert.equal(RELOCATE_RETUNE.raisedAt, 610);
  assert.equal(HISTORY.length, 4, 'source history stays intact');
});

test('F3-07 runtime history export records kind filter and names files safely (WU-191)', () => {
  const defaults = JSON.parse(serializeRuntimeHistory(DATA)) as Record<string, unknown>;
  assert.equal('kind' in defaults, false);
  assert.equal(defaults.count, 4);
  assert.equal(serializeRuntimeHistory(DATA, 'all', null, 'all'), serializeRuntimeHistory(DATA));

  const retune = JSON.parse(serializeRuntimeHistory(DATA, 'all', null, 'retune')) as {
    filter?: string; zoneId?: string; kind?: string; count: number; history: { raisedAt: number }[];
  };
  assert.equal('filter' in retune, false);
  assert.equal('zoneId' in retune, false);
  assert.equal(retune.kind, 'retune');
  assert.equal(retune.count, 2);
  assert.deepEqual(retune.history.map((entry) => entry.raisedAt), [610, 410]);
  assert.equal(serializeRuntimeHistory(DATA, 'all', null, 'retune'), serializeRuntimeHistory(DATA, 'all', null, 'retune'));

  const clearedHallAdd = JSON.parse(serializeRuntimeHistory(DATA, 'cleared', 'hall', 'add')) as {
    filter?: string; zoneId?: string; kind?: string; count: number; history: { raisedAt: number }[];
  };
  assert.equal(clearedHallAdd.filter, 'cleared');
  assert.equal(clearedHallAdd.zoneId, 'hall');
  assert.equal(clearedHallAdd.kind, 'add');
  assert.equal(clearedHallAdd.count, 1);
  assert.deepEqual(clearedHallAdd.history.map((entry) => entry.raisedAt), [510]);
  const blankZero = JSON.parse(serializeRuntimeHistory(DATA, 'all', 'living', 'add')) as { count: number; history: unknown[] };
  assert.equal(blankZero.count, 0);
  assert.deepEqual(blankZero.history, []);

  const defaultCsv = serializeRuntimeHistoryCsv(DATA);
  assert.equal(defaultCsv, serializeRuntimeHistoryCsv(DATA, 'all', null, 'all'));
  assert.equal(defaultCsv.split('\r\n').length, 6);
  const retuneCsv = serializeRuntimeHistoryCsv(DATA, 'all', null, 'retune');
  const retuneLines = retuneCsv.split('\r\n');
  assert.equal(retuneLines.length, 4);
  assert.ok(retuneLines[1]?.startsWith('amb-1,living,客厅,610,,,0.8,0.4,0.5,6,,2,relocate;retune'));
  assert.ok(retuneLines[2]?.startsWith('amb-3,hall,走廊,410,710,300,0.82,0.4,0.51,5,0.8,1,retune'));
  assert.equal(retuneLines[3], '');
  assert.equal(serializeRuntimeHistoryCsv(DATA, 'all', null, 'retune'), retuneCsv);
  const addLines = serializeRuntimeHistoryCsv(DATA, 'all', null, 'add').split('\r\n');
  assert.equal(addLines.length, 3);
  assert.ok(addLines[1]?.startsWith('amb-2,hall,走廊,510,910,400,0.75,0.3,0.6,8,0.75,2,add'));
  assert.equal(serializeRuntimeHistoryCsv(DATA, 'open', 'hall', 'add').split('\r\n').length, 2);
  assert.equal(serializeRuntimeHistoryCsv(DATA, 'all', 'living', 'add').split('\r\n').length, 2);

  assert.equal(runtimeHistoryFileName(), 'runtime-history.json');
  assert.equal(runtimeHistoryFileName('all', null, 'all'), 'runtime-history.json');
  assert.equal(runtimeHistoryFileName('all', null, 'relocate'), 'runtime-history-relocate.json');
  assert.equal(runtimeHistoryFileName('open', 'living', 'retune'), 'runtime-history-open-living-retune.json');
  assert.equal(runtimeHistoryFileName('cleared', 'hall-2', 'add'), 'runtime-history-cleared-hall-2-add.json');
  assert.equal(runtimeHistoryFileName('all', '测试 / 一居', 'add'), 'runtime-history-zone-add.json');
  assert.equal(runtimeHistoryCsvFileName(), 'runtime-history.csv');
  assert.equal(runtimeHistoryCsvFileName('all', null, 'add'), 'runtime-history-add.csv');
  assert.equal(runtimeHistoryCsvFileName('open', 'living', 'retune'), 'runtime-history-open-living-retune.csv');
  assert.equal(runtimeHistoryCsvFileName('cleared', '测试 / 一居', 'relocate'), 'runtime-history-cleared-zone-relocate.csv');
});
