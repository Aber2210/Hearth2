// What the hub and its clients say to each other (F8-01). Every message is JSON. The stream carries fused
// people and alerts and never an image, so that the full-colour view is drawn on the client (ADR-006, F8-02).

import { ANOMALY_TYPES, SEVERITIES, type AnomalyEvent, type TrackView } from '@hearth/fusion';
import { DRILL_EXPECT_ALERTS, Identity, Mode, Plan, Posture, Scene } from '@hearth/spec';
import { z } from 'zod';

/** Bumped whenever a message changes shape in a way an older client cannot read. */
export const PROTOCOL_VERSION = 1;

const point = z.tuple([z.number(), z.number()]);
const seconds = z.number().nonnegative();

export const TrackState = z.enum(['tentative', 'confirmed', 'lost']);

/** Household roles (F12-03): owner configures, caregiver handles alerts, guest only watches. */
export const ROLES = ['owner', 'caregiver', 'guest'] as const;
export const Role = z.enum(ROLES);
export type Role = z.infer<typeof Role>;

export const TrackViewSchema = z.object({
  id: z.number().int(),
  pos: point,
  vel: point,
  speed: z.number(),
  heightM: z.number(),
  posture: Posture,
  identity: Identity,
  /** Low-height pet/non-human target; anomaly rules ignore it (F5-08). */
  nonHuman: z.boolean().default(false),
  residentId: z.string().optional(),
  confidence: z.number(),
  state: TrackState,
  sigmaM: z.number(),
  sensors: z.array(z.string()),
  rrBpm: z.number().optional(),
  hrBpm: z.number().optional(),
  vitalQuality: z.number(),
  inBed: z.boolean(),
  roomId: z.string().optional(),
  ageS: seconds,
  downForS: seconds,
  lowBreathingForS: seconds,
  fastBreathingForS: seconds,
  strangerForS: seconds,
  stillForS: seconds,
  inBedForS: seconds,
  roomForS: seconds,
  lastUprightAgoS: seconds,
  inBedAgoS: seconds,
  downSensors: z.array(z.string()),
}) satisfies z.ZodType<TrackView>;

export const AnomalyEventSchema = z.object({
  id: z.string(),
  type: z.enum(ANOMALY_TYPES),
  severity: z.enum(SEVERITIES),
  phase: z.enum(['raised', 'escalated', 'cleared']),
  t: z.number(),
  trackId: z.number().int().optional(),
  pos: point.optional(),
  roomId: z.string().optional(),
  residentId: z.string().optional(),
  message: z.string(),
  evidence: z.array(z.string()),
  modalities: z.array(z.string()),
  /** What the family should do now, in one sentence (F7-06); absent once the anomaly clears. */
  advice: z.string().optional(),
}) satisfies z.ZodType<AnomalyEvent>;

export const AlertSnapshotTrackSchema = z.object({
  trackId: z.number().int(),
  roomId: z.string().optional(),
  x: z.number(),
  y: z.number(),
  posture: Posture,
  inBed: z.boolean().optional(),
});

/** Privacy-preserving scene snapshot at alert time: positions/postures only, never images or faces (F7-06, ADR-035). */
export const AlertSnapshotSchema = z.object({
  takenAt: z.string(),
  t: z.number(),
  tracks: z.array(AlertSnapshotTrackSchema).max(16),
});

export const VitalTrendSeriesSchema = z.object({
  metric: z.enum(['rrBpm', 'hrBpm']),
  points: z.array(z.object({ t: z.number(), value: z.number() })).max(60),
});
export type AlertSnapshot = z.infer<typeof AlertSnapshotSchema>;
export type VitalTrendSeries = z.infer<typeof VitalTrendSeriesSchema>;

/** open → acknowledged → closed; an escalation keeps the status and raises the severity. */
export const AlertStatus = z.enum(['open', 'acknowledged', 'closed']);

/** An alert as the hub keeps it: one record per rule and person, from raised to closed (F7-04). */
export const AlertRecordSchema = z.object({
  id: z.string(),
  type: z.enum(ANOMALY_TYPES),
  /** The severity now: once critical, it stays critical until closed. */
  severity: z.enum(SEVERITIES),
  status: AlertStatus,
  /** Times this alert came back after clearing (F7-05: a return within the cooldown is the same alert). */
  recurrences: z.number().int().nonnegative(),
  raisedAt: z.number(),
  escalatedAt: z.number().optional(),
  clearedAt: z.number().optional(),
  acknowledgedAt: z.number().optional(),
  acknowledgedBy: z.string().optional(),
  note: z.string().optional(),
  trackId: z.number().int().optional(),
  pos: point.optional(),
  roomId: z.string().optional(),
  residentId: z.string().optional(),
  message: z.string(),
  evidence: z.array(z.string()),
  modalities: z.array(z.string()),
  advice: z.string().optional(),
  /** Scene state snapshot and recent vital trends captured when raised/escalated (F7-06, WU-285); optional for older journal rows. */
  snapshot: AlertSnapshotSchema.optional(),
  vitalTrend: z.array(VitalTrendSeriesSchema).max(2).optional(),
  /** Looks like a second reading of an alert already open (one person, two tracks): kept, not pushed. */
  suppressed: z.boolean(),
});
export type AlertRecord = z.infer<typeof AlertRecordSchema>;

export const DrillSummarySchema = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string(),
  mode: Mode,
  durationS: z.number().positive(),
  expectAlert: z.enum(DRILL_EXPECT_ALERTS),
});
export type DrillSummary = z.infer<typeof DrillSummarySchema>;

export const DrillStatusSchema = z.object({
  id: z.string(),
  seed: z.number().int(),
  elapsedS: z.number().nonnegative(),
});
export type DrillStatus = z.infer<typeof DrillStatusSchema>;

/** All there is to show at one moment. Every state message carries a whole one, so that a client that missed
 * any number of them, or has just reconnected, is back in step from the next message alone. */
export const SnapshotSchema = z.object({
  seq: z.number().int().nonnegative(),
  /** Simulated seconds since the drill began. */
  t: z.number(),
  mode: Mode,
  drill: DrillStatusSchema.nullable(),
  /** Doors passed on the latest step. */
  doors: z.array(z.string()),
  tracks: z.array(TrackViewSchema),
});
export type Snapshot = z.infer<typeof SnapshotSchema>;

export const ClientMessageSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('hello'), clientId: z.string().min(1).max(64), version: z.number().int(), token: z.string().max(256).optional(), code: z.string().max(16).optional(), sinceSeq: z.number().int().nonnegative().optional() }),
  z.object({ type: z.literal('mode.set'), mode: Mode }),
  z.object({ type: z.literal('drill.start'), drillId: z.string(), seed: z.number().int().positive().optional() }),
  z.object({ type: z.literal('drill.stop') }),
  z.object({ type: z.literal('alert.ack'), alertId: z.string(), by: z.string().max(64).optional(), note: z.string().max(500).optional() }),
  z.object({ type: z.literal('ping'), nonce: z.number().optional() }),
]);
export type ClientMessage = z.infer<typeof ClientMessageSchema>;

export const HubMessageSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('welcome'),
    version: z.number().int(),
    snapshot: SnapshotSchema,
    alerts: z.array(AlertRecordSchema),
    scene: Scene,
    plan: Plan,
    drills: z.array(DrillSummarySchema),
    /** Authenticated role of this viewer (optional for older clients). */
    role: Role.optional(),
    /** Short-lived session token issued for accounts using TOTP (F12-03); sent only inside this private welcome. */
    session: z.string().min(1).max(256).optional(),
  }),
  z.object({ type: z.literal('state'), snapshot: SnapshotSchema }),
  z.object({ type: z.literal('alerts'), alerts: z.array(AlertRecordSchema) }),
  z.object({ type: z.literal('alert'), alert: AlertRecordSchema }),
  z.object({ type: z.literal('pong'), nonce: z.number().optional(), t: z.number() }),
  z.object({ type: z.literal('error'), code: z.string(), message: z.string() }),
]);
export type HubMessage = z.infer<typeof HubMessageSchema>;

export type Parsed<T> = { ok: true; value: T } | { ok: false; error: string };

/** Read one message off the wire. Nothing from the network is ever trusted to be well formed. */
export const parseJson = <T>(schema: z.ZodType<T>, data: string): Parsed<T> => {
  let raw: unknown;
  try {
    raw = JSON.parse(data);
  } catch {
    return { ok: false, error: '不是合法的 JSON' };
  }
  const out = schema.safeParse(raw);
  if (out.success) return { ok: true, value: out.data };
  return { ok: false, error: out.error.issues.map((i) => `${i.path.join('.') || '(根)'}: ${i.message}`).join('；') };
};

export const parseClientMessage = (data: string): Parsed<ClientMessage> => parseJson(ClientMessageSchema, data);
export const parseHubMessage = (data: string): Parsed<HubMessage> => parseJson(HubMessageSchema, data);

const round = (x: number, digits: number): number => Math.round(x * 10 ** digits) / 10 ** digits;

/** A track as it goes on the wire: the same numbers to the precision a person could notice, which keeps the
 * stream within the 50 kbps of F8-01. */
export function toWireTrack(v: TrackView): TrackView {
  const at = (p: readonly [number, number] | readonly number[]): [number, number] => [round(p[0] ?? 0, 2), round(p[1] ?? 0, 2)];
  const one = (x: number): number => round(x, 1);
  const maybe = (x: number | undefined): number | undefined => (x === undefined ? undefined : one(x));
  return {
    ...v,
    pos: at(v.pos),
    vel: at(v.vel),
    speed: round(v.speed, 2),
    heightM: round(v.heightM, 2),
    confidence: round(v.confidence, 2),
    sigmaM: round(v.sigmaM, 2),
    rrBpm: maybe(v.rrBpm),
    hrBpm: maybe(v.hrBpm),
    vitalQuality: round(v.vitalQuality, 2),
    ageS: one(v.ageS),
    downForS: one(v.downForS),
    lowBreathingForS: one(v.lowBreathingForS),
    fastBreathingForS: one(v.fastBreathingForS),
    strangerForS: one(v.strangerForS),
    stillForS: one(v.stillForS),
    inBedForS: one(v.inBedForS),
    roomForS: one(v.roomForS),
    lastUprightAgoS: one(v.lastUprightAgoS),
    inBedAgoS: one(v.inBedAgoS),
  };
}

export const encode = (message: HubMessage | ClientMessage): string => JSON.stringify(message);
