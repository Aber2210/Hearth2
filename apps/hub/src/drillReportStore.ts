// Persisted drill report history (WU-171): bounded newest-first reports in dataDir/drill-report-history.json,
// validated on load and written atomically with mode 0600. Corrupt files are ignored, never fatal.
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DrillReportSchema, type DrillReport } from '@hearth/protocol';

export const DRILL_REPORT_HISTORY_FILE = 'drill-report-history.json';
export const DRILL_REPORT_HISTORY_MAX = 20;

export type DrillReportHistoryLoad =
  | { status: 'missing' }
  | { status: 'ok'; reports: DrillReport[] }
  | { status: 'corrupt'; reason: string };

export function drillReportHistoryFile(dataDir: string): string {
  return join(dataDir, DRILL_REPORT_HISTORY_FILE);
}

const copy = (report: DrillReport): DrillReport => ({
  ...report,
  falsePositiveTypes: [...report.falsePositiveTypes],
  alerts: report.alerts.map((alert) => ({ ...alert })),
});

/** Load and validate saved reports; missing file is normal, any malformed content is reported as corrupt. */
export function loadDrillReportHistory(file: string): DrillReportHistoryLoad {
  if (!existsSync(file)) return { status: 'missing' };
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(file, 'utf8')) as unknown;
  } catch {
    return { status: 'corrupt', reason: '历史报告文件不是合法 JSON' };
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return { status: 'corrupt', reason: '历史报告文件结构无效' };
  }
  const data = raw as Record<string, unknown>;
  if (data.version !== 1) return { status: 'corrupt', reason: '历史报告文件版本不受支持' };
  if (typeof data.savedAt !== 'string') return { status: 'corrupt', reason: '历史报告 savedAt 无效' };
  if (!Array.isArray(data.reports)) return { status: 'corrupt', reason: '历史报告列表无效' };
  if (data.reports.length > DRILL_REPORT_HISTORY_MAX) return { status: 'corrupt', reason: '历史报告条数超过上限' };
  const reports: DrillReport[] = [];
  for (const item of data.reports) {
    const parsed = DrillReportSchema.safeParse(item);
    if (!parsed.success) return { status: 'corrupt', reason: '历史报告条目格式无效' };
    reports.push(copy(parsed.data));
  }
  return { status: 'ok', reports };
}

/** Atomically replace the history file (temp + rename, mode 0600); returns false on any write failure. */
export function writeDrillReportHistory(file: string, reports: readonly DrillReport[], savedAt: string): boolean {
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    mkdirSync(dirname(file), { recursive: true });
    const payload = JSON.stringify({
      version: 1,
      savedAt,
      reports: reports.slice(0, DRILL_REPORT_HISTORY_MAX).map(copy),
    }, null, 2);
    writeFileSync(tmp, `${payload}\n`, { encoding: 'utf8', mode: 0o600 });
    renameSync(tmp, file);
    return true;
  } catch {
    try {
      if (existsSync(tmp)) unlinkSync(tmp);
    } catch {
      // Best effort cleanup; the caller only needs the false result.
    }
    return false;
  }
}
