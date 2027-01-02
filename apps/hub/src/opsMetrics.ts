// Prometheus text exposition for local diagnostics (F13-04). Pure formatting only: no I/O, no secrets.

import type { OpsDiagnostics } from './ops.ts';

export const PROMETHEUS_CONTENT_TYPE = 'text/plain; version=0.0.4; charset=utf-8';

const escapeLabel = (value: string): string =>
  value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n');

const number = (value: number): string => (Number.isFinite(value) ? String(value) : '0');

interface Sample {
  labels?: Record<string, string>;
  value: number;
}

const family = (name: string, type: 'gauge' | 'counter', help: string, samples: readonly Sample[]): string[] => {
  if (samples.length === 0) return [];
  const lines = [`# HELP ${name} ${help}`, `# TYPE ${name} ${type}`];
  for (const sample of samples) {
    const entries = Object.entries(sample.labels ?? {});
    const labels = entries.length === 0
      ? ''
      : `{${entries.map(([key, value]) => `${key}="${escapeLabel(value)}"`).join(',')}}`;
    lines.push(`${name}${labels} ${number(sample.value)}`);
  }
  return lines;
};

export function formatPrometheusMetrics(diagnostics: OpsDiagnostics): string {
  const m = diagnostics.metrics;
  const watchdog = m.watchdog;
  const lines: string[] = [
    ...family('hearth_up', 'gauge', 'Gateway process is running (1 = up).', [{ value: 1 }]),
    ...family('hearth_diagnostics_degraded', 'gauge', 'Any local diagnostics check failed (1 = degraded).', [
      { value: diagnostics.status === 'degraded' ? 1 : 0 },
    ]),
    ...family('hearth_uptime_seconds', 'gauge', 'Gateway process uptime in seconds.', [{ value: m.uptimeS }]),
    ...family('hearth_memory_bytes', 'gauge', 'Gateway process memory usage in bytes.', [
      { labels: { kind: 'rss' }, value: m.memory.rssBytes },
      { labels: { kind: 'heap_used' }, value: m.memory.heapUsedBytes },
      { labels: { kind: 'heap_total' }, value: m.memory.heapTotalBytes },
    ]),
    ...family('hearth_mode_info', 'gauge', 'Current gateway mode as a one-hot info gauge.', [
      { labels: { mode: m.mode }, value: 1 },
    ]),
    ...family('hearth_drill_active', 'gauge', 'Whether a drill is running (1 = running).', [{ value: m.drill === null ? 0 : 1 }]),
    ...family('hearth_drill_elapsed_seconds', 'gauge', 'Elapsed seconds of the active drill (0 when idle).', [
      { value: m.drill?.elapsedS ?? 0 },
    ]),
    ...family('hearth_alerts', 'gauge', 'Alerts by lifecycle status.', [
      { labels: { status: 'open' }, value: m.alerts.open },
      { labels: { status: 'acknowledged' }, value: m.alerts.acknowledged },
      { labels: { status: 'closed' }, value: m.alerts.closed },
      { labels: { status: 'suppressed' }, value: m.alerts.suppressed },
    ]),
    ...family('hearth_journal_lines', 'gauge', 'Persisted journal lines by kind.', [
      { labels: { kind: 'audit' }, value: m.journal.auditLines },
      { labels: { kind: 'alerts' }, value: m.journal.alertLines },
    ]),
    ...family('hearth_replay_runs', 'gauge', 'Replay runs in the local replay log.', [{ value: m.replay.runs }]),
    ...family('hearth_replay_frames', 'gauge', 'Replay frames in the local replay log.', [{ value: m.replay.frames }]),
    ...family('hearth_replay_bytes', 'gauge', 'Replay log size in bytes.', [{ value: m.replay.bytes }]),
    ...family('hearth_viewers', 'gauge', 'Connected realtime viewers.', [{ value: m.viewers }]),
    ...family('hearth_steps_total', 'counter', 'Simulation and ingest steps processed since start.', [{ value: m.steps }]),
    ...family('hearth_ops_check_ok', 'gauge', 'Local diagnostics check result (1 = ok).',
      diagnostics.checks.map((check) => ({ labels: { check: check.name }, value: check.ok ? 1 : 0 }))),
    ...(m.lastTickAgeMs === undefined
      ? []
      : family('hearth_last_tick_age_ms', 'gauge', 'Milliseconds since the last gateway tick.', [{ value: m.lastTickAgeMs }])),
    ...(watchdog === null
      ? []
      : [
          ...family('hearth_watchdog_event_loop_lag_ms', 'gauge', 'Last monitored event loop lag in milliseconds.', [{ value: watchdog.lagMs }]),
          ...family('hearth_watchdog_recoveries_total', 'counter', 'Total watchdog stall recoveries.', [{ value: watchdog.recoveries }]),
        ]),
  ];
  return `${lines.join('\n')}\n`;
}
