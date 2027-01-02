// F3-07 runtime advisory history CSV export (WU-185): filtered rows with RFC 4180 quoting, CRLF line endings,
// empty cells for open entries and CSV file names following the JSON history naming rules.
import assert from 'node:assert/strict';
import test from 'node:test';
import type { RuntimeAdvisoryHistoryRecord, RuntimeSuggestionRecord } from '@hearth/protocol';
import {
  RUNTIME_HISTORY_CSV_HEADER, runtimeHistoryCsvFileName, serializeRuntimeHistoryCsv,
} from '../src/lib/runtime.ts';

function suggestion(patch: Partial<RuntimeSuggestionRecord> & { kind: RuntimeSuggestionRecord['kind'] }): RuntimeSuggestionRecord {
  return { zoneId: 'living', zoneName: '客厅', fromQ: 0.8, toQ: 0.9, reason: '遮挡', ...patch };
}
const CLEARED: RuntimeAdvisoryHistoryRecord = {
  id: 'amb-1', type: 'zone-degraded', zoneId: 'living', zoneName: '客厅', raisedAt: 10, clearedAt: 25.5,
  baseline: 0.9, quality: 0.5, dropRatio: 0.44, reports: 12, clearedQuality: 0.88,
  suggestions: [suggestion({ kind: 'relocate', placementId: 'p1', pos: [2.5, 1.5] }), suggestion({ kind: 'relocate' }), suggestion({ kind: 'retune', parameter: 'range' })],
};
const OPEN_HALL: RuntimeAdvisoryHistoryRecord = {
  id: 'amb-2', type: 'zone-degraded', zoneId: 'hall', zoneName: '走廊, 北', raisedAt: 30,
  baseline: 0.8, quality: 0.4, dropRatio: 0.5, reports: 6,
  suggestions: [suggestion({ kind: 'add', zoneId: 'hall', zoneName: '走廊, 北', techId: 'pir' }), suggestion({ kind: 'add', zoneId: 'hall', zoneName: '走廊, 北' })],
};
const OPEN_LIVING: RuntimeAdvisoryHistoryRecord = {
  id: 'amb-3', type: 'zone-degraded', zoneId: 'living', zoneName: '客厅', raisedAt: 40,
  baseline: 0.85, quality: 0.45, dropRatio: 0.47, reports: 8, suggestions: [],
};
const DATA = { at: '2026-12-22T09:00:00.000Z', history: [OPEN_LIVING, OPEN_HALL, CLEARED] };

test('F3-07 runtime history CSV exports filtered rows with RFC 4180 escaping (WU-185)', () => {
  assert.equal(RUNTIME_HISTORY_CSV_HEADER.length, 13);
  const csv = serializeRuntimeHistoryCsv(DATA);
  assert.equal(csv, serializeRuntimeHistoryCsv(DATA, 'all', null));
  const lines = csv.split('\r\n');
  assert.equal(lines[0], RUNTIME_HISTORY_CSV_HEADER.join(','));
  assert.equal(lines.length, 5);
  assert.equal(lines[1], 'amb-3,living,客厅,40,,,0.85,0.45,0.47,8,,0,');
  assert.equal(lines[2], 'amb-2,hall,"走廊, 北",30,,,0.8,0.4,0.5,6,,2,add');
  assert.equal(lines[3], 'amb-1,living,客厅,10,25.5,15.5,0.9,0.5,0.44,12,0.88,3,relocate;retune');
  assert.equal(lines[4], '');
  const open = serializeRuntimeHistoryCsv(DATA, 'open').split('\r\n');
  assert.equal(open.length, 4);
  assert.ok(open[1]?.startsWith('amb-3,'));
  const cleared = serializeRuntimeHistoryCsv(DATA, 'cleared').split('\r\n');
  assert.equal(cleared.length, 3);
  assert.ok(cleared[1]?.startsWith('amb-1,living,客厅,10,25.5,15.5,'));
  const living = serializeRuntimeHistoryCsv(DATA, 'all', 'living').split('\r\n');
  assert.equal(living.length, 4);
  assert.ok(living[1]?.startsWith('amb-3,living,'));
  assert.ok(living[2]?.startsWith('amb-1,living,'));
  const livingOpen = serializeRuntimeHistoryCsv(DATA, 'open', 'living').split('\r\n');
  assert.equal(livingOpen.length, 3);
  assert.ok(livingOpen[1]?.startsWith('amb-3,living,'));
  assert.equal(serializeRuntimeHistoryCsv({ at: 'x', history: [] }), `${RUNTIME_HISTORY_CSV_HEADER.join(',')}\r\n`);
  assert.equal(serializeRuntimeHistoryCsv({ at: 'x' }), `${RUNTIME_HISTORY_CSV_HEADER.join(',')}\r\n`);
});

test('F3-07 runtime history CSV quoting and file names follow JSON history rules (WU-185)', () => {
  const tricky: RuntimeAdvisoryHistoryRecord = {
    ...OPEN_HALL, id: 'amb "x"', zoneName: 'a,b\nc', suggestions: [suggestion({ kind: 'add' })],
  };
  const row = serializeRuntimeHistoryCsv({ at: 'x', history: [tricky] }).split('\r\n')[1];
  assert.ok(row?.startsWith('"amb ""x""",hall,"a,b\nc",30,'));
  assert.equal(runtimeHistoryCsvFileName(), 'runtime-history.csv');
  assert.equal(runtimeHistoryCsvFileName('all', null), 'runtime-history.csv');
  assert.equal(runtimeHistoryCsvFileName('open'), 'runtime-history-open.csv');
  assert.equal(runtimeHistoryCsvFileName('cleared', 'living'), 'runtime-history-cleared-living.csv');
  assert.equal(runtimeHistoryCsvFileName('open', 'living'), 'runtime-history-open-living.csv');
  assert.equal(runtimeHistoryCsvFileName('all', '测试 / 户型'), 'runtime-history-zone.csv');
  assert.equal(runtimeHistoryCsvFileName('all', ''), 'runtime-history.csv');
});
