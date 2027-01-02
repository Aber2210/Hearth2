// Replay frame shapes (F8-06, F8-07): the hub records each state frame while a drill runs, and any moment can be
// rebuilt from the log. Browser-safe; no Node imports.

import { Mode } from '@hearth/spec';
import { z } from 'zod';
import { AlertRecordSchema, DrillStatusSchema, SnapshotSchema, TrackViewSchema, type Snapshot } from './messages.ts';
import { NotifyDeliverySchema, NotifyPolicySchema } from './notify.ts';

export const ReplayRunSchema = z.object({
  runId: z.string().min(1),
  drillId: z.string().min(1),
  seed: z.number().int(),
  startedAt: z.string(),
  endedAt: z.string(),
  /** Last recorded simulated second in this run. */
  durationS: z.number().nonnegative(),
  frames: z.number().int().nonnegative(),
});
export type ReplayRun = z.infer<typeof ReplayRunSchema>;

export const ReplayFrameSchema = z.object({
  at: z.string(),
  runId: z.string().min(1),
  drillId: z.string().min(1),
  seed: z.number().int(),
  seq: z.number().int().nonnegative(),
  t: z.number().nonnegative(),
  mode: Mode,
  drill: DrillStatusSchema.nullable(),
  doors: z.array(z.string()),
  tracks: z.array(TrackViewSchema),
  /** Alert ledger as it stood at this frame (F8-06 alert timeline); frames written before this field parse as empty. */
  alerts: z.array(AlertRecordSchema).default([]),
  /** Notification deliveries recorded up to this frame (F8-06 replay notifications); older frames parse as empty. */
  deliveries: z.array(NotifyDeliverySchema).default([]),
  /** Notification policy in force at this frame (F8-06 replay policy snapshot); older frames have no snapshot. */
  notifyPolicy: NotifyPolicySchema.optional(),
  /** SHA-256 hex of the previous frame in the same run, or the genesis hash for the first frame (WU-080). */
  prev: z.string().regex(/^[0-9a-f]{64}$/).optional(),
  /** SHA-256 hex over `prev` and this frame's content without `hash` (WU-080); absent on legacy frames. */
  hash: z.string().regex(/^[0-9a-f]{64}$/).optional(),
});
export type ReplayFrame = z.infer<typeof ReplayFrameSchema>;

export const ReplayRunsResponseSchema = z.object({
  at: z.string(),
  runs: z.array(ReplayRunSchema),
});
export type ReplayRunsResponse = z.infer<typeof ReplayRunsResponseSchema>;

export const ReplayFrameResponseSchema = z.object({
  at: z.string(),
  requestedT: z.number(),
  actualT: z.number().nonnegative(),
  frame: ReplayFrameSchema,
});
export type ReplayFrameResponse = z.infer<typeof ReplayFrameResponseSchema>;

export const ReplayVerifyRunSchema = z.object({
  runId: z.string().min(1),
  ok: z.boolean(),
  frames: z.number().int().nonnegative(),
  hashed: z.number().int().nonnegative(),
  legacy: z.number().int().nonnegative(),
  brokenAt: z.number().int().nonnegative().optional(),
  reason: z.enum(['missing_hash', 'broken_link', 'bad_hash']).optional(),
});
export type ReplayVerifyRun = z.infer<typeof ReplayVerifyRunSchema>;

export const ReplayAnchorSummarySchema = z.object({
  count: z.number().int().nonnegative(),
  valid: z.boolean(),
  head: z.string().regex(/^[0-9a-f]{64}$/).optional(),
  /** Rewrite anchors carrying an HMAC signature (WU-116). */
  signed: z.number().int().nonnegative().optional(),
  /** The hub ran with an anchor key and required valid HMAC signatures (WU-116). */
  hmac: z.boolean().optional(),
  /** The hub verified anchors with an Ed25519 public key (WU-140). */
  ed25519: z.boolean().optional(),
});
export type ReplayAnchorSummary = z.infer<typeof ReplayAnchorSummarySchema>;

export const ReplayAuditArchiveSchema = z.object({
  file: z.string().min(1),
  anchor: z.string().regex(/^[0-9a-f]{64}$/).optional(),
  ok: z.boolean(),
  frames: z.number().int().nonnegative(),
  missing: z.boolean().optional(),
});
export type ReplayAuditArchive = z.infer<typeof ReplayAuditArchiveSchema>;

export const ReplayAuditRunSchema = z.object({
  runId: z.string().min(1),
  ok: z.boolean(),
  frames: z.number().int().nonnegative(),
  hashed: z.number().int().nonnegative(),
  legacy: z.number().int().nonnegative(),
  brokenAt: z.number().int().nonnegative().optional(),
  reason: z.enum(['missing_hash', 'broken_link', 'bad_hash']).optional(),
  head: z.string().regex(/^[0-9a-f]{64}$/).optional(),
});
export type ReplayAuditRun = z.infer<typeof ReplayAuditRunSchema>;

export const ReplayArchiveAuditSchema = z.object({
  format: z.literal(1),
  generatedAt: z.string(),
  ok: z.boolean(),
  frames: z.number().int().nonnegative(),
  ignoredLines: z.number().int().nonnegative(),
  anchors: z.object({
    count: z.number().int().nonnegative(),
    valid: z.boolean(),
    head: z.string().regex(/^[0-9a-f]{64}$/).optional(),
    signed: z.number().int().nonnegative(),
    hmac: z.boolean(),
    ed25519: z.boolean().optional(),
    signatures: z.array(z.enum(['hmac-sha256', 'ed25519'])).optional(),
  }),
  archives: z.array(ReplayAuditArchiveSchema),
  runs: z.array(ReplayAuditRunSchema),
});
export type ReplayArchiveAudit = z.infer<typeof ReplayArchiveAuditSchema>;

export const ReplayVerifyResponseSchema = z.object({
  at: z.string(),
  ok: z.boolean(),
  anchors: ReplayAnchorSummarySchema,
  runs: z.array(ReplayVerifyRunSchema),
  /** Non-empty replay.jsonl lines skipped at load (bad JSON/schema/order); optional for older responses (WU-105). */
  ignoredLines: z.number().int().nonnegative().optional(),
  /** Optional directory audit receipt when the request used `?archives=1` (WU-261). */
  archives: ReplayArchiveAuditSchema.optional(),
});
export type ReplayVerifyResponse = z.infer<typeof ReplayVerifyResponseSchema>;

/** The snapshot a client draws for a replay frame; the same shape as a live state message. */
export const replaySnapshot = (frame: ReplayFrame): Snapshot =>
  SnapshotSchema.parse({
    seq: frame.seq,
    t: frame.t,
    mode: frame.mode,
    drill: frame.drill,
    doors: frame.doors,
    tracks: frame.tracks,
  });
