// F3-07 runtime suggestion map export (WU-216): pretty JSON with map geometry, zone quality views and
// open advisories; null when the hub response has no map yet.
import assert from 'node:assert/strict';
import test from 'node:test';
import type { RuntimeAdaptationResponse } from '@hearth/protocol';
import { RUNTIME_MAP_FILE, serializeRuntimeMap } from '../src/lib/runtime.ts';

const DATA = {
  at: '2026-12-24T09:00:00.000Z',
  map: {
    size: [6, 4],
    rooms: [{ id: 'living', name: '客厅', polygon: [[0, 0], [4, 0], [4, 4], [0, 4]] }],
    entries: [[0.5, 2]],
  },
  zones: [{
    zoneId: 'living', zoneName: '客厅', status: 'degraded', baseline: 0.8, quality: 0.45, dropRatio: 0.43,
    reports: 6, baselineProgress: 5, degradedWindows: 2,
  }],
  advisories: [{
    id: 'amb-1', type: 'zone-degraded', phase: 'raised', t: 910, zoneId: 'living', zoneName: '客厅',
    baseline: 0.8, quality: 0.45, dropRatio: 0.43, reports: 6,
    suggestions: [{
      kind: 'relocate', zoneId: 'living', zoneName: '客厅', placementId: 'p1', pos: [2, 3],
      fromQ: 0.45, toQ: 0.7, reason: '遮挡',
    }],
  }],
} satisfies RuntimeAdaptationResponse;

test('F3-07 runtime map export serializes geometry, zones and open advisories as pretty JSON (WU-216)', () => {
  assert.equal(RUNTIME_MAP_FILE, 'runtime-map.json');
  const text = serializeRuntimeMap(DATA);
  assert.ok(text !== null);
  assert.equal(
    text,
    `${JSON.stringify({
      schemaVersion: 1, exportedAt: DATA.at, map: DATA.map, zones: DATA.zones, advisories: DATA.advisories,
    }, null, 2)}\n`,
  );
  assert.equal(text, serializeRuntimeMap(DATA), 'deterministic');
  assert.equal(text.endsWith('\n'), true);
  assert.equal(text.endsWith('\n\n'), false);
  const parsed = JSON.parse(text);
  assert.equal(parsed.schemaVersion, 1);
  assert.equal(parsed.exportedAt, DATA.at);
  assert.deepEqual(parsed.map, DATA.map);
  assert.deepEqual(parsed.zones, DATA.zones);
  assert.deepEqual(parsed.advisories, DATA.advisories);
  const withHistory = { ...DATA, history: [{ id: 'h1' }] } as unknown as RuntimeAdaptationResponse;
  assert.equal(serializeRuntimeMap(withHistory)?.includes('"history"'), false, 'history is never exported');
  assert.equal(JSON.stringify(DATA).includes('owner-token'), false);
});

test('F3-07 runtime map export returns null without map and keeps empty zones/advisories (WU-216)', () => {
  assert.equal(serializeRuntimeMap({ ...DATA, map: undefined }), null);
  assert.equal(serializeRuntimeMap({ at: DATA.at, zones: [], advisories: [] }), null);
  assert.equal(serializeRuntimeMap({ ...DATA, map: undefined }), null, 'deterministic null');
  const empty = serializeRuntimeMap({ ...DATA, zones: [], advisories: [] });
  assert.ok(empty !== null);
  const parsed = JSON.parse(empty);
  assert.deepEqual(parsed.zones, []);
  assert.deepEqual(parsed.advisories, []);
  assert.deepEqual(parsed.map, DATA.map);
  const changed = serializeRuntimeMap({ ...DATA, at: '2026-12-24T10:00:00.000Z' });
  assert.notEqual(changed, serializeRuntimeMap(DATA));
  assert.equal(JSON.parse(changed!).exportedAt, '2026-12-24T10:00:00.000Z');
});
