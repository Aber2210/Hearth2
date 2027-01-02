// F13-04 ops log tail helpers (WU-209): preset hub log limits, downloadable text tail and file names.
import assert from 'node:assert/strict';
import test from 'node:test';
import type { OpsLogLine, OpsLogsResponse } from '@hearth/protocol';
import {
  OPS_LOG_LIMIT_OPTIONS, logLineSummary, opsLogTailFilename, opsLogTailText,
} from '../src/lib/opsForm.ts';

const line = (at: string, kind: string, data: Record<string, unknown>): OpsLogLine => ({
  at, kind, data, prev: '0'.repeat(64), hash: '1'.repeat(64),
});

const logs = (kind: 'audit' | 'alerts', lines: OpsLogLine[]): OpsLogsResponse => ({
  ok: true, at: '2026-12-23T10:00:00.000Z', kind, total: lines.length + 3, lines,
});

test('F13-04 ops log limit presets stay within the hub 1-500 range (WU-209)', () => {
  assert.deepEqual([...OPS_LOG_LIMIT_OPTIONS], [20, 50, 100, 200, 500]);
  for (const limit of OPS_LOG_LIMIT_OPTIONS) {
    assert.ok(Number.isInteger(limit) && limit >= 1 && limit <= 500);
  }
  assert.equal(new Set(OPS_LOG_LIMIT_OPTIONS).size, OPS_LOG_LIMIT_OPTIONS.length);
  assert.equal(OPS_LOG_LIMIT_OPTIONS[0], 20, 'default stays on the previous 20-line tail');
});

test('F13-04 ops log tail text mirrors panel lines and filenames follow the kind (WU-209)', () => {
  const audit = logs('audit', [
    line('2026-12-23T10:00:01.000Z', 'ops.backup_exported', { checksum: 'abc' }),
    line('2026-12-23T10:00:02.000Z', 'ops.backup_restored', { format: 1, n: 0 }),
  ]);
  const tail = opsLogTailText(audit);
  assert.equal(tail, `${audit.lines.map(logLineSummary).join('\n')}\n`);
  assert.equal(tail.endsWith('\n'), true);
  assert.equal(tail.endsWith('\n\n'), false);
  assert.ok(tail.includes('ops.backup_exported'));
  assert.ok(tail.includes('"n":0'));
  assert.equal(opsLogTailText(logs('alerts', [])), '', 'empty tails have no trailing newline');
  const single = logs('alerts', [line('2026-12-23T11:00:00.000Z', 'alert.raised', { type: 'fall' })]);
  assert.equal(opsLogTailText(single), `${logLineSummary(single.lines[0]!)}\n`);
  assert.equal(opsLogTailFilename('audit'), 'ops-audit-tail.txt');
  assert.equal(opsLogTailFilename('alerts'), 'ops-alerts-tail.txt');
  const circular: Record<string, unknown> = {};
  circular.self = circular;
  const broken = logs('audit', [line('2026-12-23T12:00:00.000Z', 'ops.loop', circular)]);
  assert.equal(opsLogTailText(broken), `${logLineSummary(broken.lines[0]!)}\n`);
  assert.ok(opsLogTailText(broken).includes('{}'));
});
