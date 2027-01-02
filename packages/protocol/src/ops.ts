// Owner operations shapes (F13-04/F13-05): diagnostics snapshot, local log tails and config backup round-trip.
// Browser-safe; mirrors the JSON returned by `/api/ops/*` on the hub.

import { z } from 'zod';

export const OpsCheckSchema = z.object({
  name: z.string().min(1),
  ok: z.boolean(),
  detail: z.string().optional(),
});
export type OpsCheck = z.infer<typeof OpsCheckSchema>;

export const WatchdogSnapshotSchema = z.object({
  enabled: z.literal(true),
  stallMs: z.number(),
  checkEveryMs: z.number(),
  lagMs: z.number(),
  maxLagMs: z.number(),
  stalled: z.boolean(),
  recoveries: z.number(),
  lastStallReason: z.string().optional(),
  lastStallMs: z.number().optional(),
  tickAgeMs: z.number().optional(),
  checks: z.number(),
});
export type WatchdogSnapshot = z.infer<typeof WatchdogSnapshotSchema>;

export const OpsDiagnosticsResponseSchema = z.object({
  ok: z.literal(true),
  at: z.string(),
  status: z.enum(['ok', 'degraded']),
  checks: z.array(OpsCheckSchema),
  metrics: z.object({
    uptimeS: z.number(),
    startedAt: z.string(),
    node: z.string(),
    memory: z.object({
      rssBytes: z.number(),
      heapUsedBytes: z.number(),
      heapTotalBytes: z.number(),
    }),
    mode: z.string(),
    drill: z.object({ id: z.string(), seed: z.number(), elapsedS: z.number() }).nullable(),
    viewers: z.number(),
    alerts: z.object({
      total: z.number(),
      open: z.number(),
      acknowledged: z.number(),
      closed: z.number(),
      suppressed: z.number(),
    }),
    journal: z.object({ auditLines: z.number(), alertLines: z.number() }),
    replay: z.object({ runs: z.number(), frames: z.number(), bytes: z.number() }),
    steps: z.number(),
    lastTickAgeMs: z.number().optional(),
    watchdog: WatchdogSnapshotSchema.nullable(),
  }),
});
export type OpsDiagnosticsResponse = z.infer<typeof OpsDiagnosticsResponseSchema>;

export const OpsLogLineSchema = z.object({
  at: z.string(),
  kind: z.string().min(1),
  data: z.record(z.string(), z.unknown()),
  prev: z.string(),
  hash: z.string(),
});
export type OpsLogLine = z.infer<typeof OpsLogLineSchema>;

export const OpsLogsResponseSchema = z.object({
  ok: z.literal(true),
  at: z.string(),
  kind: z.enum(['audit', 'alerts']),
  total: z.number(),
  matched: z.number().int().nonnegative().optional(),
  offset: z.number().int().nonnegative().optional(),
  limit: z.number().int().positive().optional(),
  lines: z.array(OpsLogLineSchema),
});
export type OpsLogsResponse = z.infer<typeof OpsLogsResponseSchema>;

export const OpsTraceSpanSchema = z.object({
  traceId: z.string().min(1),
  method: z.string().min(1),
  path: z.string().min(1),
  status: z.number(),
  startedAt: z.string(),
  durationMs: z.number(),
});
export type OpsTraceSpan = z.infer<typeof OpsTraceSpanSchema>;

export const OpsTracesResponseSchema = z.object({
  ok: z.literal(true),
  at: z.string(),
  total: z.number(),
  stored: z.number(),
  matched: z.number().int().nonnegative().optional(),
  maxEntries: z.number(),
  offset: z.number().int().nonnegative().optional(),
  limit: z.number().int().positive().optional(),
  spans: z.array(OpsTraceSpanSchema),
});
export type OpsTracesResponse = z.infer<typeof OpsTracesResponseSchema>;

export const OpsRetentionSchema = z.object({
  eventDays: z.number(),
  auditDays: z.number(),
  tempPhotoMinutes: z.number(),
});
export type OpsRetention = z.infer<typeof OpsRetentionSchema>;

export const OpsBackupResponseSchema = z.object({
  ok: z.literal(true),
  at: z.string(),
  backup: z.record(z.string(), z.unknown()),
});
export type OpsBackupResponse = z.infer<typeof OpsBackupResponseSchema>;

export const OpsRestoreSummarySchema = z.object({
  format: z.literal(1),
  exportedAt: z.string(),
  retention: OpsRetentionSchema,
  channels: z.number(),
  escalationSteps: z.number(),
  consentsInBackup: z.number(),
  consentsAdded: z.number(),
});
export type OpsRestoreSummary = z.infer<typeof OpsRestoreSummarySchema>;

export const OpsRestoreResponseSchema = z.object({
  ok: z.literal(true),
  at: z.string(),
  restored: OpsRestoreSummarySchema,
});
export type OpsRestoreResponse = z.infer<typeof OpsRestoreResponseSchema>;
