// F14-02 drill evaluation report: recall, false positives and simulated-time latency for one drill round.
import { z } from 'zod';
import { ANOMALY_TYPES, SEVERITIES } from '@hearth/fusion';
import { DRILL_EXPECT_ALERTS, MODES } from '@hearth/spec';

export const DrillReportAlertSchema = z.object({
  type: z.enum(ANOMALY_TYPES),
  /** Raised events of this type in the round (recurrences are not false positives). */
  count: z.number().int().positive(),
  /** Simulated seconds from the start of the drill round to the first raise. */
  firstAtS: z.number().nonnegative(),
  severity: z.enum(SEVERITIES),
});
export type DrillReportAlert = z.infer<typeof DrillReportAlertSchema>;

export const DrillReportSchema = z.object({
  drillId: z.string(),
  name: z.string(),
  mode: z.enum(MODES),
  expectAlert: z.enum(DRILL_EXPECT_ALERTS),
  startedAt: z.string(),
  endedAt: z.string(),
  /** User stop, drill switch, loop wrap, privacy pause or watchdog stop. */
  reason: z.string(),
  /** Script length in simulated seconds, and how much of the round was played. */
  durationS: z.number().nonnegative(),
  elapsedS: z.number().nonnegative(),
  /** Raises of the expected type (always 0 when expectAlert is "none"). */
  expectedRaises: z.number().int().nonnegative(),
  /** Raised events whose type is not the expected one (every raise when expectAlert is "none"). */
  falsePositives: z.number().int().nonnegative(),
  falsePositiveTypes: z.array(z.enum(ANOMALY_TYPES)),
  /** 1 if the expected alert was raised, 0 if missed, null for negative-control drills. */
  recall: z.number().min(0).max(1).nullable(),
  /** First simulated time the expected alert was raised; null when missed or expectAlert is "none". */
  latencyS: z.number().nonnegative().nullable(),
  /** Expected alert raised (or no raises for "none") and no false positives. */
  pass: z.boolean(),
  alerts: z.array(DrillReportAlertSchema),
});
export type DrillReport = z.infer<typeof DrillReportSchema>;

export const DrillReportResponseSchema = z.object({
  at: z.string(),
  report: DrillReportSchema.nullable(),
});
export type DrillReportResponse = z.infer<typeof DrillReportResponseSchema>;

export const DrillReportListResponseSchema = z.object({
  at: z.string(),
  /** Finished rounds newest first, bounded by the hub tracker (WU-166). */
  reports: z.array(DrillReportSchema),
});
export type DrillReportListResponse = z.infer<typeof DrillReportListResponseSchema>;

export const DrillReportClearResponseSchema = z.object({
  ok: z.literal(true),
  /** Finished rounds removed from memory and the persisted history file (WU-175). */
  cleared: z.number().int().nonnegative(),
  at: z.string(),
});
export type DrillReportClearResponse = z.infer<typeof DrillReportClearResponseSchema>;

export const DrillReportDeleteInputSchema = z.object({
  /** Index in the newest-first finished history list (0 = latest); the hub also enforces non-negative integers. */
  index: z.number().int().nonnegative(),
});
export type DrillReportDeleteInput = z.infer<typeof DrillReportDeleteInputSchema>;

export const DrillReportDeleteResponseSchema = z.object({
  ok: z.literal(true),
  removed: DrillReportSchema,
  remaining: z.number().int().nonnegative(),
  at: z.string(),
});
export type DrillReportDeleteResponse = z.infer<typeof DrillReportDeleteResponseSchema>;
