// Pure Prometheus exposition parsing and highlight rows for the ops panel (F13-04 / WU-259).
// Keeps the raw text as the source of truth; parsing only adds a small structured summary.
import { formatDuration } from './opsForm.ts';

export interface PrometheusSample {
  name: string;
  labels: Record<string, string>;
  value: number;
}

export interface OpsMetricHighlight {
  key: string;
  label: string;
  value: string;
}

const PROM_LABEL_PATTERN = /([a-zA-Z_][a-zA-Z0-9_]*)="((?:\\.|[^"\\])*)"/g;
const unescapePromLabel = (raw: string): string =>
  raw.replace(/\\(.)/g, (_match, char: string) => (char === 'n' ? '\n' : char === 't' ? '\t' : char));

/** Parse Prometheus exposition lines into samples; comments, blank and malformed lines are skipped (WU-259). */
export function parsePrometheusText(text: string): PrometheusSample[] {
  const samples: PrometheusSample[] = [];
  for (const rawLine of text.split('\n')) {
    const line = rawLine.trim();
    if (line === '' || line.startsWith('#')) continue;
    const match = /^([a-zA-Z_:][a-zA-Z0-9_:]*)(?:\{([^}]*)\})?\s+(\S+)$/.exec(line);
    if (!match) continue;
    const name = match[1] ?? '';
    const value = Number(match[3]);
    if (!Number.isFinite(value)) continue;
    const labels: Record<string, string> = {};
    const rawLabels = match[2] ?? '';
    if (rawLabels !== '') {
      PROM_LABEL_PATTERN.lastIndex = 0;
      let labelMatch: RegExpExecArray | null;
      while ((labelMatch = PROM_LABEL_PATTERN.exec(rawLabels)) !== null) {
        labels[labelMatch[1] ?? ''] = unescapePromLabel(labelMatch[2] ?? '');
      }
    }
    samples.push({ name, labels, value });
  }
  return samples;
}

export const OPS_METRICS_CSV_FILE = 'ops-metrics.csv';

/** RFC 4180 CSV of parsed Prometheus samples with sorted label JSON; header-only when no samples (WU-262). */
export function serializePrometheusCsv(text: string): string {
  const header = 'name,labels,value';
  const rows = parsePrometheusText(text).map((sample) => {
    const sorted = Object.fromEntries(Object.keys(sample.labels).sort().map((key) => [key, sample.labels[key] ?? '']));
    return [sample.name, JSON.stringify(sorted), String(sample.value)]
      .map((cell) => (/[",\r\n]/.test(cell) ? `"${cell.replace(/"/g, '""')}"` : cell))
      .join(',');
  });
  return `${[header, ...rows].join('\r\n')}\r\n`;
}

/** Structured highlight rows for the ops panel (WU-259); empty when no valid samples are present. */
export function opsMetricsHighlights(text: string): OpsMetricHighlight[] {
  const samples = parsePrometheusText(text);
  if (samples.length === 0) return [];
  const valueOf = (name: string, filter?: Record<string, string>): number | undefined => {
    for (let index = samples.length - 1; index >= 0; index--) {
      const sample = samples[index];
      if (sample === undefined || sample.name !== name) continue;
      if (filter !== undefined && Object.entries(filter).some(([key, expected]) => sample.labels[key] !== expected)) continue;
      return sample.value;
    }
    return undefined;
  };
  const number = (name: string, filter?: Record<string, string>): string => {
    const value = valueOf(name, filter);
    return value === undefined || !Number.isFinite(value) ? '—' : String(value);
  };
  const uptime = valueOf('hearth_uptime_seconds');
  return [
    { key: 'up', label: '网关运行', value: number('hearth_up') },
    { key: 'degraded', label: '诊断降级', value: number('hearth_diagnostics_degraded') },
    { key: 'uptime', label: '运行时长', value: uptime === undefined || !Number.isFinite(uptime) ? '—' : formatDuration(uptime) },
    { key: 'alerts_open', label: '未处理告警', value: number('hearth_alerts', { status: 'open' }) },
    { key: 'viewers', label: '实时查看', value: number('hearth_viewers') },
    { key: 'steps', label: '演练步骤', value: number('hearth_steps_total') },
    { key: 'replay', label: '回放', value: `${number('hearth_replay_runs')} 次 / ${number('hearth_replay_frames')} 帧` },
  ];
}
