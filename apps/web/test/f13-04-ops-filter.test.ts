// F13-04 ops panel local keyword filters (WU-215): log tail lines and trace spans match on their
// human summary text case-insensitively; blank queries keep a fresh copy of all entries.
import assert from 'node:assert/strict';
import test from 'node:test';
import type { OpsLogLine, OpsTraceSpan } from '@hearth/protocol';
import {
  filterOpsLogLines, filterOpsTraceSpans, logLineSummary, traceSpanSummary,
} from '../src/lib/opsForm.ts';

const pad = (ch: string): string => ch.repeat(64);

const LINES: OpsLogLine[] = [
  { at: '2026-12-24T05:00:00.000Z', kind: 'ops.backup_exported', data: { checksum: 'ABC' }, prev: pad('0'), hash: pad('1') },
  { at: '2026-12-24T05:01:00.000Z', kind: 'consent.granted', data: { by: 'owner' }, prev: pad('1'), hash: pad('2') },
];

const SPANS: OpsTraceSpan[] = [
  { traceId: 'trace-1', method: 'GET', path: '/api/health', status: 200, startedAt: '2026-12-24T05:00:00.000Z', durationMs: 1.25 },
  { traceId: 'trace-2', method: 'POST', path: '/api/ops/backup/restore', status: 403, startedAt: '2026-12-24T05:00:01.000Z', durationMs: 2.5 },
];

test('F13-04 ops log keyword filter returns copies for blank queries and matches summary text case-insensitively (WU-215)', () => {
  const all = filterOpsLogLines(LINES, '   ');
  assert.deepEqual(all, LINES);
  assert.notEqual(all, LINES, 'blank queries return a fresh array');
  const empty = filterOpsLogLines(LINES, '');
  assert.notEqual(empty, all);
  assert.equal(filterOpsLogLines([], 'backup').length, 0);
  const backup = filterOpsLogLines(LINES, '  BACKUP ');
  assert.equal(backup.length, 1);
  assert.equal(backup[0]?.kind, 'ops.backup_exported');
  assert.deepEqual(filterOpsLogLines(LINES, '05:01').map((line) => line.kind), ['consent.granted'], 'matches timestamp summary');
  assert.deepEqual(filterOpsLogLines(LINES, 'checksum').map((line) => line.kind), ['ops.backup_exported'], 'matches data summary');
  assert.equal(filterOpsLogLines(LINES, 'no-such-entry').length, 0);
  assert.ok(filterOpsLogLines(LINES, 'backup')[0] === LINES[0], 'entries are not cloned or rewritten');
  assert.equal(logLineSummary(backup[0]!).includes('ops.backup_exported'), true);
  assert.equal(LINES.length, 2, 'input array stays unchanged');
  assert.equal(filterOpsLogLines(LINES, 'BACKUP').length, filterOpsLogLines(LINES, 'backup').length, 'deterministic');
});

test('F13-04 ops trace keyword filter returns copies for blank queries and matches summary fields case-insensitively (WU-215)', () => {
  const all = filterOpsTraceSpans(SPANS, '');
  assert.deepEqual(all, SPANS);
  assert.notEqual(all, SPANS, 'blank queries return a fresh array');
  assert.notEqual(filterOpsTraceSpans(SPANS, '  '), all);
  assert.equal(filterOpsTraceSpans([], 'GET').length, 0);
  assert.deepEqual(filterOpsTraceSpans(SPANS, ' get ').map((span) => span.traceId), ['trace-1']);
  assert.deepEqual(filterOpsTraceSpans(SPANS, '/API/OPS/').map((span) => span.traceId), ['trace-2']);
  assert.deepEqual(filterOpsTraceSpans(SPANS, '403').map((span) => span.traceId), ['trace-2']);
  assert.deepEqual(filterOpsTraceSpans(SPANS, 'POST').map((span) => span.traceId), ['trace-2']);
  assert.equal(filterOpsTraceSpans(SPANS, 'missing-path').length, 0);
  assert.ok(filterOpsTraceSpans(SPANS, 'health')[0] === SPANS[0], 'spans are not cloned or rewritten');
  assert.equal(traceSpanSummary(SPANS[0]!).includes('/api/health'), true);
  assert.equal(SPANS.length, 2, 'input array stays unchanged');
  assert.equal(filterOpsTraceSpans(SPANS, 'post').length, filterOpsTraceSpans(SPANS, 'POST').length, 'deterministic');
});
