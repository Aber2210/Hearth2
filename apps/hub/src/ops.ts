// Operations service (F13-04/F13-05): self-diagnostics with metrics, local log tails, and config backup/restore.
// Backup contains only non-secret configuration (retention, notification policy, consents); credentials,
// webhook/TOTP secrets, queues and logs are deliberately excluded.

import { NotifyPolicySchema, type AlertRecord, type NotifyPolicy } from '@hearth/protocol';
import { ConsentRecord, RetentionPolicy, type RetentionPolicyValue } from '@hearth/spec';
import type { AlertLog } from './alerts.ts';
import { backupChecksumMatches, BACKUP_CHECKSUM_PATTERN, computeBackupChecksum } from './backupChecksum.ts';
import type { ConsentStore } from './consent.ts';
import type { Journal, LogLine } from './journal.ts';
import type { NotifyService } from './notify.ts';
import { createTraceStore, type RequestSpan } from './opsTrace.ts';
import type { ReplayLog } from './replay.ts';
import type { RetentionStore } from './retention.ts';
import type { WatchdogSnapshot } from './watchdog.ts';

export interface ConfigBackup {
  format: 1;
  exportedAt: string;
  retention: RetentionPolicyValue;
  notifyPolicy: NotifyPolicy;
  consents: ConsentRecord[];
  /** SHA-256 over canonical non-checksum fields; absent on legacy format-1 backups. */
  checksum?: string;
}

export interface BackupActor {
  by: string;
  role: string;
}

export interface RestoreSummary {
  format: 1;
  exportedAt: string;
  retention: RetentionPolicyValue;
  channels: number;
  escalationSteps: number;
  consentsInBackup: number;
  consentsAdded: number;
}

export interface OpsCheck {
  name: string;
  ok: boolean;
  detail?: string;
}

export interface OpsDiagnostics {
  at: string;
  status: 'ok' | 'degraded';
  checks: OpsCheck[];
  metrics: {
    uptimeS: number;
    startedAt: string;
    node: string;
    memory: { rssBytes: number; heapUsedBytes: number; heapTotalBytes: number };
    mode: string;
    drill: { id: string; seed: number; elapsedS: number } | null;
    viewers: number;
    alerts: { total: number; open: number; acknowledged: number; closed: number; suppressed: number };
    journal: { auditLines: number; alertLines: number };
    replay: { runs: number; frames: number; bytes: number };
    steps: number;
    lastTickAgeMs?: number;
    watchdog: WatchdogSnapshot | null;
  };
}

export interface OpsRuntime {
  startedAt: number;
  now: () => string;
  journal: Journal;
  alerts: AlertLog;
  replay: ReplayLog;
  retention: RetentionStore;
  consents: ConsentStore;
  notify: NotifyService;
  mode: () => string;
  drill: () => { id: string; seed: number; elapsedS: number } | null;
  viewers: () => number;
  steps: () => number;
  lastTickAtMs: () => number | undefined;
  watchdog: () => WatchdogSnapshot | null;
}

export interface OpsTraceList {
  total: number;
  stored: number;
  matched: number;
  maxEntries: number;
  spans: RequestSpan[];
}

export interface OpsService {
  diagnostics(): OpsDiagnostics;
  logs(kind: 'audit' | 'alerts', limit: number, offset?: number, query?: string): { kind: 'audit' | 'alerts'; total: number; matched: number; offset: number; limit: number; lines: LogLine[] };
  recordTrace(span: RequestSpan): void;
  traces(limit: number, offset?: number, query?: string): OpsTraceList;
  exportConfig(actor: BackupActor): ConfigBackup;
  restoreConfig(input: unknown, actor: BackupActor): RestoreSummary;
}

/** Validate a backup JSON value without zod (hub has no direct zod dependency). */
export function parseConfigBackup(raw: unknown): ConfigBackup {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new Error('备份必须是 JSON 对象');
  const body = raw as Record<string, unknown>;
  if (body.format !== 1) throw new Error('备份 format 必须为 1');
  if (typeof body.exportedAt !== 'string' || !Number.isFinite(Date.parse(body.exportedAt))) {
    throw new Error('备份 exportedAt 必须是有效的 ISO 时间');
  }
  const retention = RetentionPolicy.safeParse(body.retention);
  if (!retention.success) throw new Error(`备份 retention 不合法：${retention.error.issues[0]?.message ?? '格式错误'}`);
  const notifyPolicy = NotifyPolicySchema.safeParse(body.notifyPolicy);
  if (!notifyPolicy.success) throw new Error(`备份 notifyPolicy 不合法：${notifyPolicy.error.issues[0]?.message ?? '格式错误'}`);
  const rawConsents = body.consents;
  if (!Array.isArray(rawConsents)) throw new Error('备份 consents 必须是数组');
  if (rawConsents.length > 1000) throw new Error('备份 consents 过多（最多 1000 条）');
  const consents: ConsentRecord[] = [];
  for (let index = 0; index < rawConsents.length; index++) {
    const parsed = ConsentRecord.safeParse(rawConsents[index]);
    if (!parsed.success) throw new Error(`备份 consents[${index}] 不合法：${parsed.error.issues[0]?.message ?? '格式错误'}`);
    consents.push(parsed.data);
  }
  const payload: ConfigBackup = {
    format: 1,
    exportedAt: body.exportedAt as string,
    retention: retention.data,
    notifyPolicy: notifyPolicy.data,
    consents,
  };
  if (body.checksum === undefined) return payload;
  if (typeof body.checksum !== 'string' || !BACKUP_CHECKSUM_PATTERN.test(body.checksum)) {
    throw new Error('备份 checksum 必须是 64 位小写十六进制 SHA-256');
  }
  if (!backupChecksumMatches(payload, body.checksum)) {
    throw new Error('备份校验和不匹配（内容可能已损坏或被修改）');
  }
  return { ...payload, checksum: body.checksum };
}

/** Whole trimmed keyword, case-insensitive substring match over a log line's at/kind/data JSON (blank matches all). */
export function logLineMatchesQuery(line: LogLine, query: string): boolean {
  const needle = query.trim().toLowerCase();
  if (needle === '') return true;
  let detail: string;
  try { detail = JSON.stringify(line.data); } catch { detail = '{}'; }
  return `${line.at} · ${line.kind} · ${detail}`.toLowerCase().includes(needle);
}

export function createOps(runtime: OpsRuntime): OpsService {
  const traceStore = createTraceStore();
  const memoryUsage = (): OpsDiagnostics['metrics']['memory'] => {
    const usage = process.memoryUsage();
    return {
      rssBytes: usage.rss,
      heapUsedBytes: usage.heapUsed,
      heapTotalBytes: usage.heapTotal,
    };
  };

  return {
    diagnostics() {
      const at = runtime.now();
      const auditOk = runtime.journal.verify('audit');
      const alertsOk = runtime.journal.verify('alerts');
      const replayVerify = runtime.replay.verify();
      const auditLines = runtime.journal.read('audit').length;
      const alertLines = runtime.journal.read('alerts').length;
      const watchdog = runtime.watchdog();
      const loopOk = watchdog === null || watchdog.lagMs <= watchdog.stallMs;
      const watchdogOk = watchdog === null || !watchdog.stalled;
      const checks: OpsCheck[] = [
        { name: 'audit_chain', ok: auditOk },
        { name: 'alerts_chain', ok: alertsOk },
        {
          name: 'replay_chain', ok: replayVerify.ok,
          ...(replayVerify.runs.length > 0 ? { detail: `${replayVerify.runs.length} 个回放运行` } : {}),
        },
        {
          name: 'event_loop', ok: loopOk,
          ...(watchdog === null ? { detail: '看门狗已关闭' } : { detail: `滞后 ${watchdog.lagMs} ms / 阈值 ${watchdog.stallMs} ms` }),
        },
        {
          name: 'watchdog', ok: watchdogOk,
          ...(watchdog?.lastStallReason === undefined ? {} : { detail: `最近停顿：${watchdog.lastStallReason}` }),
        },
      ];
      const alerts = runtime.alerts.list();
      const countStatus = (record: AlertRecord): string => record.status;
      const runs = runtime.replay.runs();
      const steps = runtime.steps();
      const lastTickAtMs = runtime.lastTickAtMs();
      const nowMs = Date.now();
      return {
        at,
        status: checks.every((item) => item.ok) ? 'ok' : 'degraded',
        checks,
        metrics: {
          uptimeS: Math.max(0, Math.round((nowMs - runtime.startedAt) / 1000)),
          startedAt: new Date(runtime.startedAt).toISOString(),
          node: process.version,
          memory: memoryUsage(),
          mode: runtime.mode(),
          drill: runtime.drill(),
          viewers: runtime.viewers(),
          alerts: {
            total: alerts.length,
            open: alerts.filter((record) => countStatus(record) === 'open').length,
            acknowledged: alerts.filter((record) => countStatus(record) === 'acknowledged').length,
            closed: alerts.filter((record) => countStatus(record) === 'closed').length,
            suppressed: alerts.filter((record) => record.suppressed).length,
          },
          journal: { auditLines, alertLines },
          replay: {
            runs: runs.length,
            frames: runs.reduce((sum, run) => sum + run.frames, 0),
            bytes: runtime.replay.bytes(),
          },
          steps,
          ...(lastTickAtMs === undefined ? {} : { lastTickAgeMs: Math.max(0, nowMs - lastTickAtMs) }),
          watchdog,
        },
      };
    },

    logs(kind, limit, offset = 0, query = '') {
      const all = runtime.journal.read(kind);
      const filtered = query.trim() === '' ? all : all.filter((line) => logLineMatchesQuery(line, query));
      const end = Math.max(0, filtered.length - offset);
      return {
        kind, total: all.length, matched: filtered.length, offset, limit,
        lines: filtered.slice(Math.max(0, end - limit), end),
      };
    },

    recordTrace(span) {
      traceStore.record(span);
    },

    traces(limit, offset = 0, query = '') {
      return {
        total: traceStore.recorded(),
        stored: traceStore.stored(),
        matched: traceStore.matched(query),
        maxEntries: traceStore.maxEntries,
        offset,
        limit,
        spans: traceStore.list(limit, offset, query),
      };
    },

    exportConfig(actor) {
      const consents = runtime.consents.list();
      const backup: ConfigBackup = {
        format: 1,
        exportedAt: runtime.now(),
        retention: runtime.retention.policy(),
        notifyPolicy: runtime.notify.policy(),
        consents,
      };
      backup.checksum = computeBackupChecksum(backup);
      runtime.journal.audit('ops.backup_exported', {
        by: actor.by, role: actor.role, format: backup.format, consents: consents.length,
        checksum: backup.checksum.slice(0, 12),
      });
      return backup;
    },

    restoreConfig(input, actor) {
      try {
        const backup = parseConfigBackup(input);
        // Notification policy validates before any mutation; retention/consents were validated in parse.
        const notifyPolicy = runtime.notify.updatePolicy(backup.notifyPolicy);
        const consentsAdded = runtime.consents.restore(backup.consents);
        const retention = runtime.retention.update(backup.retention);
        const summary: RestoreSummary = {
          format: 1,
          exportedAt: backup.exportedAt,
          retention,
          channels: notifyPolicy.channels.length,
          escalationSteps: notifyPolicy.escalation.length,
          consentsInBackup: backup.consents.length,
          consentsAdded,
        };
        runtime.journal.audit('ops.backup_restored', {
          by: actor.by, role: actor.role, format: backup.format, exportedAt: backup.exportedAt,
          consentsInBackup: backup.consents.length, consentsAdded, retention,
        });
        return summary;
      } catch (error) {
        runtime.journal.audit('ops.backup_restore_failed', {
          by: actor.by, role: actor.role, error: error instanceof Error ? error.message : String(error),
        });
        throw error;
      }
    },
  };
}
