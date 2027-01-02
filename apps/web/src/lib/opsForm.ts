// Pure helpers for the owner operations panel (F13-04/F13-05): status/check labels, diagnostics rows,
// log line summaries and client-side validation of backup JSON before it reaches the hub.
import type {
  OpsCheck, OpsDiagnosticsResponse, OpsLogLine, OpsLogsResponse, OpsRestoreSummary, OpsTraceSpan, OpsTracesResponse,
} from '@hearth/protocol';

export const OPS_STATUS_LABEL = { ok: '诊断正常', degraded: '诊断降级' } as const;

export const OPS_CHECK_LABEL: Record<string, string> = {
  audit_chain: '审计链',
  alerts_chain: '告警链',
  replay_chain: '回放链',
  event_loop: '事件循环',
  watchdog: '看门狗',
};

export function checkLabel(name: string): string {
  return OPS_CHECK_LABEL[name] ?? name;
}

export function formatDuration(totalSeconds: number): string {
  const seconds = Math.max(0, Math.round(Number.isFinite(totalSeconds) ? totalSeconds : 0));
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  if (h > 0) return `${h} 小时 ${m} 分 ${s} 秒`;
  if (m > 0) return `${m} 分 ${s} 秒`;
  return `${s} 秒`;
}

export function formatBytes(bytes: number): string {
  const value = Math.max(0, Number.isFinite(bytes) ? bytes : 0);
  if (value < 1024) return `${Math.round(value)} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KiB`;
  if (value < 1024 * 1024 * 1024) return `${(value / (1024 * 1024)).toFixed(1)} MiB`;
  return `${(value / (1024 * 1024 * 1024)).toFixed(1)} GiB`;
}

export function diagnosticsRows(diagnostics: OpsDiagnosticsResponse): Array<{ label: string; value: string }> {
  const m = diagnostics.metrics;
  const rows: Array<{ label: string; value: string }> = [
    { label: '运行时长', value: formatDuration(m.uptimeS) },
    { label: '模式', value: m.mode },
    { label: '演练', value: m.drill === null ? '未在演练' : `${m.drill.id} · ${formatDuration(m.drill.elapsedS)}` },
    {
      label: '告警',
      value: `共 ${m.alerts.total} 条 · 未处理 ${m.alerts.open} · 已确认 ${m.alerts.acknowledged} · 已关闭 ${m.alerts.closed} · 已抑制 ${m.alerts.suppressed}`,
    },
    { label: '回放', value: `${m.replay.runs} 次 · ${m.replay.frames} 帧 · ${formatBytes(m.replay.bytes)}` },
    { label: '日志', value: `审计 ${m.journal.auditLines} 行 · 告警 ${m.journal.alertLines} 行` },
    { label: '实时查看', value: `${m.viewers} 人` },
    { label: '步骤', value: `${m.steps} 步` },
    {
      label: '看门狗',
      value: m.watchdog === null
        ? '已关闭（事件循环不监控）'
        : `恢复 ${m.watchdog.recoveries} 次 · 滞后 ${m.watchdog.lagMs} ms · 阈值 ${m.watchdog.stallMs} ms${m.watchdog.stalled ? ' · 停摆中' : ''}`,
    },
    {
      label: '内存',
      value: `RSS ${formatBytes(m.memory.rssBytes)} · 堆 ${formatBytes(m.memory.heapUsedBytes)} / ${formatBytes(m.memory.heapTotalBytes)}`,
    },
  ];
  if (m.lastTickAgeMs !== undefined) rows.push({ label: '最近节拍', value: `${m.lastTickAgeMs} ms 前` });
  return rows;
}

export function checkText(check: OpsCheck): string {
  const detail = check.detail === undefined ? '' : `（${check.detail}）`;
  return `${checkLabel(check.name)}：${check.ok ? '通过' : '失败'}${detail}`;
}

export function logLineSummary(line: OpsLogLine): string {
  let detail: string;
  try {
    detail = JSON.stringify(line.data);
  } catch {
    detail = '{}';
  }
  const clipped = detail.length > 140 ? `${detail.slice(0, 140)}…` : detail;
  return `${line.at} · ${line.kind} · ${clipped}`;
}

/** Log tail line counts offered by the ops panel; the hub accepts 1–500 (default 100). (WU-209) */
export const OPS_LOG_LIMIT_OPTIONS = [20, 50, 100, 200, 500] as const;

/** Text tail for the ops log download button: same lines as the panel, newline-terminated when non-empty (WU-209). */
export function opsLogTailText(logs: OpsLogsResponse): string {
  if (logs.lines.length === 0) return '';
  return `${logs.lines.map(logLineSummary).join('\n')}\n`;
}

/** Download file name for the loaded ops log tail, keyed by log kind (WU-209). */
export function opsLogTailFilename(kind: OpsLogsResponse['kind']): string {
  return `ops-${kind}-tail.txt`;
}

export function metricsSummary(text: string): string {
  const lines = text.split('\n').map((line) => line.trim()).filter((line) => line !== '');
  const samples = lines.filter((line) => !line.startsWith('#')).length;
  return `${samples} 条指标 / ${lines.length} 行`;
}

export function traceSpanSummary(span: OpsTraceSpan): string {
  const trace = span.traceId.length > 12 ? `${span.traceId.slice(0, 12)}…` : span.traceId;
  const duration = Number.isFinite(span.durationMs) ? Math.max(0, Math.round(span.durationMs)) : 0;
  return `${span.startedAt} · ${span.method} ${span.path} → ${span.status} · ${duration} ms · trace ${trace}`;
}

export function tracesSummary(total: number, stored: number, maxEntries: number): string {
  const safe = (value: number): number => (Number.isFinite(value) ? Math.max(0, Math.floor(value)) : 0);
  return `共记录 ${safe(total)} 条 · 内存保留 ${safe(stored)} / ${safe(maxEntries)} 条`;
}

export type BackupParse = { ok: true; backup: Record<string, unknown> } | { ok: false; error: string };

export function parseBackupJson(text: string): BackupParse {
  const trimmed = text.trim();
  if (trimmed === '') return { ok: false, error: '请粘贴配置备份 JSON' };
  let value: unknown;
  try {
    value = JSON.parse(trimmed);
  } catch {
    return { ok: false, error: '备份 JSON 格式不正确' };
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return { ok: false, error: '备份 JSON 必须是对象' };
  }
  return { ok: true, backup: value as Record<string, unknown> };
}

export function backupChecksumHint(backup: Record<string, unknown>): string {
  return typeof backup.checksum === 'string' && backup.checksum.length > 0 ? backup.checksum.slice(0, 12) : '无';
}

export function restoreNotice(summary: OpsRestoreSummary): string {
  return `已恢复配置备份：新增同意 ${summary.consentsAdded} 条（备份含 ${summary.consentsInBackup} 条），渠道 ${summary.channels} 项、升级步骤 ${summary.escalationSteps} 步，留存事件 ${summary.retention.eventDays} 天`;
}

export function backupFilename(iso: string): string {
  const safe = iso.replace(/[^0-9A-Za-z]+/g, '-').replace(/^-+|-+$/g, '');
  return `hearth-backup-${safe === '' ? 'export' : safe}.json`;
}

/** Trace tail counts offered by the ops panel; the hub accepts 1–100 (default 20 in the UI). (WU-212) */
export const OPS_TRACE_LIMIT_OPTIONS = [20, 50, 100] as const;

/** Fixed download file name for the loaded request trace spans (WU-212). */
export const OPS_TRACES_FILE = 'ops-traces.json';

/** Pretty JSON of the loaded request traces for local download (WU-212); keeps hub fields unchanged. */
export function serializeOpsTraces(traces: OpsTracesResponse): string {
  return `${JSON.stringify(traces, null, 2)}\n`;
}

/** Fixed download file name for the Prometheus metrics text shown in the ops panel (WU-213). */
export const OPS_METRICS_FILE = 'ops-metrics.txt';

/** Fixed download file name for the diagnostics snapshot JSON (WU-213). */
export const OPS_DIAGNOSTICS_FILE = 'ops-diagnostics.json';

/** Metrics download text: keep raw Prometheus text; empty stays empty, non-empty gains a trailing newline if missing (WU-213). */
export function opsMetricsDownloadText(text: string): string {
  if (text === '') return '';
  return text.endsWith('\n') ? text : `${text}\n`;
}

/** Pretty JSON of the loaded diagnostics snapshot for local download (WU-213); raw fields unchanged. */
export function serializeOpsDiagnostics(diagnostics: OpsDiagnosticsResponse): string {
  return `${JSON.stringify(diagnostics, null, 2)}\n`;
}

/** Local keyword filter over loaded log tail lines (WU-215): blank keeps all lines, matches summary text case-insensitively. */
export function filterOpsLogLines(lines: readonly OpsLogLine[], query: string): OpsLogLine[] {
  const needle = query.trim().toLowerCase();
  if (needle === '') return [...lines];
  return lines.filter((line) => logLineSummary(line).toLowerCase().includes(needle));
}

/** Local keyword filter over loaded trace spans (WU-215): blank keeps all spans, matches summary text case-insensitively. */
export function filterOpsTraceSpans(spans: readonly OpsTraceSpan[], query: string): OpsTraceSpan[] {
  const needle = query.trim().toLowerCase();
  if (needle === '') return [...spans];
  return spans.filter((span) => traceSpanSummary(span).toLowerCase().includes(needle));
}

/** Maximum backup JSON size accepted by the Web file picker (matches the hub backup request limit; WU-243). */
export const OPS_BACKUP_FILE_MAX_BYTES = 512 * 1024;

export type OpsBackupFileCheck = { ok: true } | { ok: false; error: string };

/** Client-side check before loading a backup JSON file into the restore box (WU-243). */
export function checkOpsBackupFile(file: { name?: string; size?: number }): OpsBackupFileCheck {
  const name = typeof file.name === 'string' ? file.name.trim() : '';
  if (!name.toLowerCase().endsWith('.json')) {
    return { ok: false, error: '请选择 .json 格式的备份文件' };
  }
  const size = file.size;
  if (typeof size !== 'number' || !Number.isFinite(size) || size <= 0) {
    return { ok: false, error: '备份文件为空' };
  }
  if (size > OPS_BACKUP_FILE_MAX_BYTES) {
    return { ok: false, error: '备份文件过大（最多 512 KiB）' };
  }
  return { ok: true };
}
