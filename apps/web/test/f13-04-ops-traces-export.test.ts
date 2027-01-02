// F13-04 ops trace export helpers (WU-212): preset hub trace limits, deterministic JSON download text
// and its fixed file name.
import assert from 'node:assert/strict';
import test from 'node:test';
import type { OpsTracesResponse } from '@hearth/protocol';
import {
  OPS_TRACES_FILE, OPS_TRACE_LIMIT_OPTIONS, serializeOpsTraces,
} from '../src/lib/opsForm.ts';

const traces: OpsTracesResponse = {
  ok: true,
  at: '2026-12-24T04:00:00.000Z',
  total: 7,
  stored: 3,
  maxEntries: 200,
  spans: [
    { traceId: 't1', method: 'GET', path: '/api/health', status: 200, startedAt: '2026-12-24T03:59:59.000Z', durationMs: 1.5 },
    { traceId: 't2', method: 'POST', path: '/api/drills/reports/clear', status: 403, startedAt: '2026-12-24T03:59:59.500Z', durationMs: 0.25 },
  ],
};

test('F13-04 ops trace limit presets stay within the hub 1-100 range (WU-212)', () => {
  assert.deepEqual([...OPS_TRACE_LIMIT_OPTIONS], [20, 50, 100]);
  for (const limit of OPS_TRACE_LIMIT_OPTIONS) {
    assert.ok(Number.isInteger(limit) && limit >= 1 && limit <= 100);
  }
  assert.equal(new Set(OPS_TRACE_LIMIT_OPTIONS).size, OPS_TRACE_LIMIT_OPTIONS.length);
  assert.equal(OPS_TRACE_LIMIT_OPTIONS[0], 20, 'default stays on the previous 20-span tail');
});

test('F13-04 ops trace JSON export is deterministic pretty JSON with a trailing newline (WU-212)', () => {
  assert.equal(OPS_TRACES_FILE, 'ops-traces.json');
  const text = serializeOpsTraces(traces);
  assert.equal(text, `${JSON.stringify(traces, null, 2)}\n`);
  assert.equal(text, serializeOpsTraces(traces), 'deterministic');
  assert.equal(text.endsWith('\n'), true);
  assert.equal(text.endsWith('\n\n'), false);
  assert.deepEqual(JSON.parse(text), traces);
  const empty = serializeOpsTraces({ ...traces, total: 0, stored: 0, spans: [] });
  assert.deepEqual(JSON.parse(empty), { ...traces, total: 0, stored: 0, spans: [] });
  assert.equal(JSON.parse(text).spans[1].traceId, 't2');
  assert.equal(serializeOpsTraces({ ...traces, total: 8 }) === text, false);
});
