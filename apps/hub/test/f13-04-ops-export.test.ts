// F13-04 observability exports: Prometheus text metrics, bounded request trace spans and trace-id headers.
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import type { AccountConfig } from '../src/auth.ts';
import { demoPlan, demoScene } from '../src/demo.ts';
import type { OpsDiagnostics } from '../src/ops.ts';
import { formatPrometheusMetrics, PROMETHEUS_CONTENT_TYPE } from '../src/opsMetrics.ts';
import { createTraceStore, normalizeTraceLogEntries, resolveTraceId, traceSpanMatches, type RequestSpan } from '../src/opsTrace.ts';
import { createHubWithFixtureConsent as createHub } from './hubConsentFixture.ts';

const scene = demoScene();
const plan = demoPlan(scene);
const ACCOUNTS: AccountConfig[] = [
  { id: 'owner', role: 'owner', token: 'owner-token' },
  { id: 'caregiver', role: 'caregiver', token: 'care-token' },
  { id: 'guest', role: 'guest', token: 'guest-token' },
];
const AUTH = (token: string): Record<string, string> => ({
  authorization: `Bearer ${token}`,
  'content-type': 'application/json',
});

const diagnosticsFixture = (): OpsDiagnostics => ({
  at: '2026-12-19T00:00:00.000Z',
  status: 'ok',
  checks: [
    { name: 'audit_chain', ok: true },
    { name: 'replay_chain', ok: false, detail: 'broken' },
  ],
  metrics: {
    uptimeS: 42,
    startedAt: '2026-12-19T00:00:00.000Z',
    node: 'v22.0.0',
    memory: { rssBytes: 10, heapUsedBytes: 20, heapTotalBytes: 30 },
    mode: 'home',
    drill: { id: 'fall-living-room', seed: 1, elapsedS: 7 },
    viewers: 2,
    alerts: { total: 5, open: 1, acknowledged: 2, closed: 1, suppressed: 1 },
    journal: { auditLines: 8, alertLines: 9 },
    replay: { runs: 1, frames: 3, bytes: 400 },
    steps: 11,
    lastTickAgeMs: 5,
    watchdog: {
      enabled: true, stallMs: 10_000, checkEveryMs: 1_000, lagMs: 12, maxLagMs: 50,
      stalled: false, recoveries: 4, checks: 7,
    },
  },
});

test('F13-04 Prometheus exporter renders diagnostics families, escapes labels and omits optional series', () => {
  const diagnostics = diagnosticsFixture();
  const text = formatPrometheusMetrics(diagnostics);
  assert.equal(text.endsWith('\n'), true);
  assert.equal(text.includes('undefined') || text.includes('NaN'), false);
  assert.equal(text.includes('care-token') || text.includes('owner-token'), false);
  for (const line of [
    '# HELP hearth_up Gateway process is running (1 = up).',
    '# TYPE hearth_up gauge',
    'hearth_up 1',
    'hearth_diagnostics_degraded 0',
    'hearth_uptime_seconds 42',
    'hearth_memory_bytes{kind="rss"} 10',
    'hearth_memory_bytes{kind="heap_used"} 20',
    'hearth_memory_bytes{kind="heap_total"} 30',
    'hearth_mode_info{mode="home"} 1',
    'hearth_drill_active 1',
    'hearth_drill_elapsed_seconds 7',
    'hearth_alerts{status="open"} 1',
    'hearth_alerts{status="acknowledged"} 2',
    'hearth_alerts{status="closed"} 1',
    'hearth_alerts{status="suppressed"} 1',
    'hearth_journal_lines{kind="audit"} 8',
    'hearth_journal_lines{kind="alerts"} 9',
    'hearth_replay_runs 1',
    'hearth_replay_frames 3',
    'hearth_replay_bytes 400',
    'hearth_viewers 2',
    '# TYPE hearth_steps_total counter',
    'hearth_steps_total 11',
    'hearth_ops_check_ok{check="audit_chain"} 1',
    'hearth_ops_check_ok{check="replay_chain"} 0',
    'hearth_last_tick_age_ms 5',
    'hearth_watchdog_event_loop_lag_ms 12',
    '# TYPE hearth_watchdog_recoveries_total counter',
    'hearth_watchdog_recoveries_total 4',
  ]) {
    assert.ok(text.split('\n').includes(line), `missing metric line: ${line}`);
  }
  assert.equal(PROMETHEUS_CONTENT_TYPE, 'text/plain; version=0.0.4; charset=utf-8');

  const baseMetrics: OpsDiagnostics['metrics'] = { ...diagnostics.metrics };
  delete baseMetrics.lastTickAgeMs;
  const degraded: OpsDiagnostics = {
    ...diagnostics,
    status: 'degraded',
    checks: [{ name: 'audit_chain', ok: false }],
    metrics: {
      ...baseMetrics,
      uptimeS: Number.NaN,
      mode: 'a"b\\c\nd',
      drill: null,
      watchdog: null,
    },
  };
  const degradedText = formatPrometheusMetrics(degraded);
  assert.equal(degradedText.split('\n').includes('hearth_diagnostics_degraded 1'), true);
  assert.equal(degradedText.split('\n').includes('hearth_mode_info{mode="a\\"b\\\\c\\nd"} 1'), true);
  assert.equal(degradedText.split('\n').includes('hearth_drill_active 0'), true);
  assert.equal(degradedText.split('\n').includes('hearth_drill_elapsed_seconds 0'), true);
  assert.equal(degradedText.split('\n').includes('hearth_ops_check_ok{check="audit_chain"} 0'), true);
  assert.equal(degradedText.split('\n').includes('hearth_uptime_seconds 0'), true);
  assert.equal(degradedText.includes('hearth_last_tick_age_ms'), false);
  assert.equal(degradedText.includes('hearth_watchdog_'), false);
});

test('F13-04 trace store keeps a bounded window and accepts only safe trace ids', () => {
  const span = (traceId: string, index: number): RequestSpan => ({
    traceId,
    method: 'GET',
    path: `/api/item/${index}`,
    status: 200,
    startedAt: '2026-12-19T00:00:00.000Z',
    durationMs: index,
  });
  let generated = 0;
  const make = (): string => {
    generated += 1;
    return `generated-${generated}`;
  };
  assert.equal(resolveTraceId('trace-abc_123', make), 'trace-abc_123');
  assert.equal(resolveTraceId(['trace-array-1', 'trace-array-2'], make), 'trace-array-1');
  assert.equal(generated, 0);
  for (const bad of [undefined, '', 'short', 'has space-123', 'quote"12345', 'x'.repeat(65)]) {
    assert.match(resolveTraceId(bad, make), /^generated-\d+$/);
  }
  assert.equal(generated, 6);

  assert.equal(normalizeTraceLogEntries(undefined), 200);
  assert.equal(normalizeTraceLogEntries(Number.NaN), 200);
  assert.equal(normalizeTraceLogEntries(0), 1);
  assert.equal(normalizeTraceLogEntries(-5), 1);
  assert.equal(normalizeTraceLogEntries(2.9), 2);
  assert.equal(normalizeTraceLogEntries(99_999), 10_000);

  const store = createTraceStore(2);
  assert.equal(store.maxEntries, 2);
  store.record(span('trace-1', 1));
  store.record(span('trace-2', 2));
  store.record(span('trace-3', 3));
  assert.equal(store.recorded(), 3);
  assert.equal(store.stored(), 2);
  assert.deepEqual(store.list(10).map((item) => item.traceId), ['trace-2', 'trace-3']);
  assert.deepEqual(store.list(1).map((item) => item.traceId), ['trace-3']);
  assert.deepEqual(store.list(0), []);
  assert.deepEqual(store.list(-3), []);
  assert.deepEqual(store.list(1, 0).map((item) => item.traceId), ['trace-3']);
  assert.deepEqual(store.list(1, 1).map((item) => item.traceId), ['trace-2']);
  assert.deepEqual(store.list(10, 1).map((item) => item.traceId), ['trace-2']);
  assert.deepEqual(store.list(1, 2), []);
  assert.deepEqual(store.list(1, 99), []);
  const copy = store.list(10);
  copy.pop();
  assert.equal(store.list(10).length, 2);
  const sampleSpan = span('trace-x', 9);
  assert.equal(traceSpanMatches(sampleSpan, ''), true);
  assert.equal(traceSpanMatches(sampleSpan, 'GET /api/item/9'), true);
  assert.equal(traceSpanMatches(sampleSpan, 'trace-x'), true);
  assert.equal(traceSpanMatches(sampleSpan, 'post'), false);
  assert.equal(store.matched(), 2);
  assert.equal(store.matched('trace-2'), 1);
  assert.equal(store.matched('TRACE-3'), 1);
  assert.equal(store.matched('nope'), 0);
  assert.deepEqual(store.list(10, 0, 'TRACE').map((item) => item.traceId), ['trace-2', 'trace-3']);
  assert.deepEqual(store.list(1, 0, 'trace').map((item) => item.traceId), ['trace-3']);
  assert.deepEqual(store.list(1, 1, 'trace').map((item) => item.traceId), ['trace-2']);
  assert.deepEqual(store.list(10, 0, 'nope'), []);
});

test('F13-04 owner metrics and traces endpoints export live data with trace headers and role gates', async () => {
  const hub = await createHub({
    scene, plan, dataDir: mkdtempSync(join(tmpdir(), 'hearth-f13-04-export-')), port: 0, clock: false,
    accounts: ACCOUNTS, purgeEveryMs: 0, notifications: { tickMs: 0 },
  });
  try {
    assert.equal((await fetch(`${hub.url}/api/ops/metrics`)).status, 401);
    assert.equal((await fetch(`${hub.url}/api/ops/metrics`, { headers: AUTH('guest-token') })).status, 403);
    assert.equal((await fetch(`${hub.url}/api/ops/traces`, { headers: AUTH('care-token') })).status, 403);
    const denied = hub.journal.read('audit').filter((line) => line.kind === 'authz.denied' && line.data.action === 'ops.read');
    assert.equal(denied.length, 2);

    const supplied = await fetch(`${hub.url}/api/health?token=owner-token`, { headers: { 'x-hearth-trace-id': 'trace-client-0001' } });
    assert.equal(supplied.status, 200);
    assert.equal(supplied.headers.get('x-hearth-trace-id'), 'trace-client-0001');
    const generated = await fetch(`${hub.url}/api/health`, { headers: AUTH('owner-token') });
    assert.match(generated.headers.get('x-hearth-trace-id') ?? '', /^[0-9a-f]{32}$/);
    const replaced = await fetch(`${hub.url}/api/health`, {
      headers: { ...AUTH('owner-token'), 'x-hearth-trace-id': 'bad id <script>' },
    });
    assert.match(replaced.headers.get('x-hearth-trace-id') ?? '', /^[0-9a-f]{32}$/);
    assert.notEqual(replaced.headers.get('x-hearth-trace-id'), 'bad id <script>');
    const missing = await fetch(`${hub.url}/api/does-not-exist`, { headers: AUTH('owner-token') });
    assert.equal(missing.status, 404);
    assert.match(missing.headers.get('x-hearth-trace-id') ?? '', /^[0-9a-f]{32}$/);

    const metricsResponse = await fetch(`${hub.url}/api/ops/metrics`, { headers: AUTH('owner-token') });
    assert.equal(metricsResponse.status, 200);
    assert.match(metricsResponse.headers.get('content-type') ?? '', /^text\/plain; version=0\.0\.4; charset=utf-8/);
    const text = await metricsResponse.text();
    for (const expected of [
      'hearth_up 1',
      'hearth_diagnostics_degraded 0',
      'hearth_ops_check_ok{check="audit_chain"} 1',
      'hearth_ops_check_ok{check="replay_chain"} 1',
      'hearth_ops_check_ok{check="watchdog"} 1',
      'hearth_mode_info{mode="care"} 1',
      'hearth_replay_runs 0',
      'hearth_steps_total 0',
      '# TYPE hearth_steps_total counter',
    ]) {
      assert.ok(text.split('\n').includes(expected), `missing live metric line: ${expected}`);
    }
    assert.equal(text.endsWith('\n'), true);
    assert.equal(/owner-token|care-token|guest-token|Bearer/.test(text), false);

    const tracesResponse = await fetch(`${hub.url}/api/ops/traces?limit=50`, { headers: AUTH('owner-token') });
    assert.equal(tracesResponse.status, 200);
    const traces = await tracesResponse.json() as {
      ok: boolean;
      at: string;
      total: number;
      stored: number;
      maxEntries: number;
      spans: RequestSpan[];
    };
    assert.equal(traces.ok, true);
    assert.ok(traces.at.length > 0);
    assert.equal(traces.maxEntries, 200);
    assert.ok(traces.total >= 6);
    assert.equal(traces.stored, Math.min(200, traces.total));
    assert.ok(traces.spans.length >= 6 && traces.spans.length <= 50);
    assert.ok(traces.spans.every((span) =>
      span.path.startsWith('/api/') && !span.path.includes('?') && typeof span.durationMs === 'number' && span.durationMs >= 0));
    const suppliedSpan = traces.spans.find((span) => span.traceId === 'trace-client-0001');
    assert.ok(suppliedSpan);
    assert.equal(suppliedSpan.method, 'GET');
    assert.equal(suppliedSpan.path, '/api/health');
    assert.equal(suppliedSpan.status, 200);
    assert.ok(!Number.isNaN(Date.parse(suppliedSpan.startedAt)));
    assert.ok(traces.spans.some((span) => span.path === '/api/does-not-exist' && span.status === 404));
    const serialized = JSON.stringify(traces);
    assert.equal(/owner-token|care-token|guest-token|<script>/.test(serialized), false);

    for (const query of ['limit=0', 'limit=101', 'limit=abc', 'limit=-1', 'offset=-1', 'offset=abc', 'offset=1.5']) {
      const bad = await fetch(`${hub.url}/api/ops/traces?${query}`, { headers: AUTH('owner-token') });
      assert.equal(bad.status, 400, query);
      assert.equal(((await bad.json()) as { error: string }).error, 'bad_trace_query');
    }
    const oneResponse = await fetch(`${hub.url}/api/ops/traces?limit=1`, { headers: AUTH('owner-token') });
    const one = await oneResponse.json() as { offset: number; limit: number; spans: RequestSpan[] };
    assert.equal(one.offset, 0);
    assert.equal(one.limit, 1);
    assert.equal(one.spans.length, 1);
    assert.equal(one.spans[0]?.path, '/api/ops/traces');
    const pagedResponse = await fetch(`${hub.url}/api/ops/traces?limit=2&offset=1`, { headers: AUTH('owner-token') });
    assert.equal(pagedResponse.status, 200);
    const paged = await pagedResponse.json() as { offset: number; limit: number; stored: number; spans: RequestSpan[] };
    assert.equal(paged.offset, 1);
    assert.equal(paged.limit, 2);
    assert.ok(paged.stored >= 3);
    assert.equal(paged.spans.length, 2);
    const firstPaged = paged.spans[0];
    const secondPaged = paged.spans[1];
    assert.ok(firstPaged !== undefined && secondPaged !== undefined);
    assert.ok(Date.parse(firstPaged.startedAt) <= Date.parse(secondPaged.startedAt));
    const queryResponse = await fetch(`${hub.url}/api/ops/traces?limit=100&q=${encodeURIComponent('/api/health')}`, { headers: AUTH('owner-token') });
    assert.equal(queryResponse.status, 200);
    const queryBody = await queryResponse.json() as { total: number; stored: number; matched: number; spans: RequestSpan[] };
    assert.ok(queryBody.matched >= 2 && queryBody.matched <= queryBody.stored);
    assert.equal(queryBody.spans.length, Math.min(queryBody.matched, 100));
    assert.ok(queryBody.spans.every((span) => span.path === '/api/health'));
    const queryOffsetResponse = await fetch(`${hub.url}/api/ops/traces?limit=1&offset=1&q=${encodeURIComponent('/api/health')}`, { headers: AUTH('owner-token') });
    assert.equal(queryOffsetResponse.status, 200);
    const queryOffsetBody = await queryOffsetResponse.json() as { matched: number; offset: number; limit: number; spans: RequestSpan[] };
    assert.equal(queryOffsetBody.matched, queryBody.matched);
    assert.equal(queryOffsetBody.offset, 1);
    assert.equal(queryOffsetBody.limit, 1);
    assert.equal(queryOffsetBody.spans.length, 1);
    assert.deepEqual(queryOffsetBody.spans[0], queryBody.spans[queryBody.spans.length - 2]);
    const queryNoneResponse = await fetch(`${hub.url}/api/ops/traces?q=no-such-trace-key`, { headers: AUTH('owner-token') });
    assert.equal(queryNoneResponse.status, 200);
    const queryNoneBody = await queryNoneResponse.json() as { matched: number; stored: number; spans: unknown[] };
    assert.equal(queryNoneBody.matched, 0);
    assert.ok(queryNoneBody.stored >= queryBody.stored);
    assert.deepEqual(queryNoneBody.spans, []);
    const queryLongResponse = await fetch(`${hub.url}/api/ops/traces?q=${'x'.repeat(201)}`, { headers: AUTH('owner-token') });
    assert.equal(queryLongResponse.status, 400);
    assert.equal(((await queryLongResponse.json()) as { error: string }).error, 'bad_trace_query');
  } finally {
    await hub.close();
  }
});
