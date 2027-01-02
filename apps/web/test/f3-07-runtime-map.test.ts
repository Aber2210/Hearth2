// F3-07 runtime suggestion map helpers (WU-139): marker collection copies coordinates, skips suggestions
// without positions, keeps advisory order and labels; room status lookup matches room ids.
import assert from 'node:assert/strict';
import test from 'node:test';
import { RuntimeAdaptationResponseSchema, type RuntimeAdaptationResponse } from '@hearth/protocol';
import { describeRuntimeSuggestion, runtimeMapMarkers, runtimeRoomStatus } from '../src/lib/runtime.ts';

const base = {
  at: '2026-12-17T00:00:00.000Z',
  zones: [
    {
      zoneId: 'living', zoneName: '客厅', status: 'degraded', baseline: 0.8, quality: 0.4, dropRatio: 0.5,
      reports: 6, baselineProgress: 6, degradedWindows: 2,
    },
    {
      zoneId: 'bedroom', zoneName: '主卧', status: 'learning', reports: 0, baselineProgress: 2, degradedWindows: 0,
    },
  ],
  advisories: [{
    id: 'zone-degraded:living', type: 'zone-degraded', phase: 'raised', t: 510, zoneId: 'living', zoneName: '客厅',
    baseline: 0.8, quality: 0.4, dropRatio: 0.5, reports: 6,
    suggestions: [
      {
        kind: 'retune', zoneId: 'living', zoneName: '客厅', placementId: 'p1', techId: 'mmwave-fmcw',
        pos: [1.8, 4.6], heightM: 2.7, yawDeg: 10, tiltDeg: 70, parameter: 'aim', fromQ: 0.5, toQ: 0.7, reason: '调向',
      },
      {
        kind: 'retune', zoneId: 'living', zoneName: '客厅', placementId: 'p1', techId: 'mmwave-fmcw',
        parameter: 'review', fromQ: 0.5, toQ: 0.5, reason: '人工复核',
      },
      {
        kind: 'add', zoneId: 'living', zoneName: '客厅', techId: 'uwb-anchor', mount: 'ceiling',
        pos: [2.5, 4.2], heightM: 2.6, yawDeg: 0, tiltDeg: 90, fromQ: 0.5, toQ: 0.65, reason: '增点',
      },
    ],
  }],
  map: {
    size: [6, 8],
    rooms: [
      { id: 'living', name: '客厅', polygon: [[0, 0], [6, 0], [6, 5], [0, 5]] },
      { id: 'bedroom', name: '主卧', polygon: [[0, 5], [6, 5], [6, 8], [0, 8]] },
    ],
    entries: [[0.5, 0.5]],
  },
};

test('F3-07 runtime map markers keep only positioned suggestions and copy coordinates (WU-139)', () => {
  const data: RuntimeAdaptationResponse = RuntimeAdaptationResponseSchema.parse(base);
  const markers = runtimeMapMarkers(data);
  assert.equal(markers.length, 2);
  assert.deepEqual(markers.map((marker) => [marker.key, marker.kind, marker.zoneId, marker.zoneName, marker.pos, marker.text]), [
    ['zone-degraded:living-0', 'retune', 'living', '客厅', [1.8, 4.6], '调向'],
    ['zone-degraded:living-2', 'add', 'living', '客厅', [2.5, 4.2], '增点'],
  ]);
  const suggestions = data.advisories[0]?.suggestions ?? [];
  const first = suggestions[0];
  const third = suggestions[2];
  assert.ok(first && third);
  assert.equal(markers[0]?.detail, describeRuntimeSuggestion(first));
  assert.equal(markers[1]?.detail, describeRuntimeSuggestion(third));
  assert.notEqual(markers[0]?.pos, first.pos);
  const firstPos = first.pos;
  assert.ok(firstPos);
  firstPos[0] = 99;
  assert.deepEqual(markers[0]?.pos, [1.8, 4.6]);
});

test('F3-07 runtime map reports room status and optional map schema compatibility (WU-139)', () => {
  const data: RuntimeAdaptationResponse = RuntimeAdaptationResponseSchema.parse(base);
  assert.equal(runtimeRoomStatus(data, 'living'), 'degraded');
  assert.equal(runtimeRoomStatus(data, 'bedroom'), 'learning');
  assert.equal(runtimeRoomStatus(data, 'attic'), undefined);
  assert.deepEqual(runtimeMapMarkers({ ...data, advisories: [] }), []);
  const legacy = RuntimeAdaptationResponseSchema.parse({ at: data.at, zones: [], advisories: [] });
  assert.equal(legacy.map, undefined);
  assert.throws(() => RuntimeAdaptationResponseSchema.parse({
    ...base,
    map: { ...base.map, rooms: [{ id: 'x', name: 'X', polygon: [[0, 0], [1, 1]] }] },
  }));
});
