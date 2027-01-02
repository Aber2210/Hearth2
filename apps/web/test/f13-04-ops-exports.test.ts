// F13-04 ops exports (WU-213): Prometheus metrics text download and diagnostics snapshot JSON download.
import assert from 'node:assert/strict';
import test from 'node:test';
import type { OpsDiagnosticsResponse } from '@hearth/protocol';
import {
  OPS_DIAGNOSTICS_FILE, OPS_METRICS_FILE, opsMetricsDownloadText, serializeOpsDiagnostics,
} from '../src/lib/opsForm.ts';

const diagnostics = {
  ok: true,
  at: '2026-12-24T05:00:00.000Z',
  status: 'ok',
  checks: [{ name: 'audit_chain', ok: true, detail: 'ok' }],
  metrics: {
    uptimeS: 12,
    startedAt: '2026-12-24T04:59:48.000Z',
    node: 'v22.23.4',
    memory: { rssBytes: 100, heapUsedBytes: 50, heapTotalBytes: 80 },
    mode: 'home',
    drill: null,
    viewers: 1,
    alerts: { total: 0, open: 0, acknowledged: 0, closed: 0, suppressed: 0 },
    journal: { auditLines: 2, alertLines: 0 },
    replay: { runs: 0, frames: 0, bytes: 0 },
    steps: 3,
    watchdog: null,
  },
} as unknown as OpsDiagnosticsResponse;

test('F13-04 ops metrics download text keeps raw Prometheus lines and one trailing newline (WU-213)', () => {
  assert.equal(OPS_METRICS_FILE, 'ops-metrics.txt');
  assert.equal(opsMetricsDownloadText(''), '', 'empty metrics stay empty');
  assert.equal(opsMetricsDownloadText('# HELP hearth_up\nhearth_up 1\n'), '# HELP hearth_up\nhearth_up 1\n', 'existing newline kept');
  assert.equal(opsMetricsDownloadText('# HELP hearth_up\nhearth_up 1'), '# HELP hearth_up\nhearth_up 1\n', 'missing newline added');
  assert.equal(opsMetricsDownloadText('# HELP hearth_up\n'), '# HELP hearth_up\n');
  assert.equal(opsMetricsDownloadText('hearth_up 1'), 'hearth_up 1\n');
  assert.equal(opsMetricsDownloadText('hearth_up 1'), opsMetricsDownloadText('hearth_up 1'), 'deterministic');
  assert.notEqual(opsMetricsDownloadText('hearth_up 1'), opsMetricsDownloadText('hearth_up 2'));
  assert.equal(opsMetricsDownloadText('# HELP x\nx 2\n').endsWith('\n\n'), false, 'no duplicate trailing newline');
});

test('F13-04 ops diagnostics JSON export is deterministic pretty JSON with a trailing newline (WU-213)', () => {
  assert.equal(OPS_DIAGNOSTICS_FILE, 'ops-diagnostics.json');
  const text = serializeOpsDiagnostics(diagnostics);
  assert.equal(text, `${JSON.stringify(diagnostics, null, 2)}\n`);
  assert.equal(text, serializeOpsDiagnostics(diagnostics), 'deterministic');
  assert.equal(text.endsWith('\n'), true);
  assert.equal(text.endsWith('\n\n'), false);
  assert.deepEqual(JSON.parse(text), diagnostics);
  assert.equal(JSON.parse(text).checks[0].name, 'audit_chain');
  const degraded = serializeOpsDiagnostics({ ...diagnostics, status: 'degraded' } as OpsDiagnosticsResponse);
  assert.notEqual(degraded, text);
  assert.equal(JSON.parse(degraded).status, 'degraded');
});
