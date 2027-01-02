// Runtime self-adaptation views (F3-07 / WU-133): read-only projections of learned zone quality,
// open degradation advisories and their placement/aim suggestions; hub API and Web panel share them.

import { z } from 'zod';

export const RuntimeSuggestionSchema = z.object({
  kind: z.enum(['relocate', 'retune', 'add']),
  zoneId: z.string(),
  zoneName: z.string(),
  placementId: z.string().optional(),
  techId: z.string().optional(),
  mount: z.string().optional(),
  pos: z.tuple([z.number(), z.number()]).optional(),
  heightM: z.number().optional(),
  yawDeg: z.number().optional(),
  tiltDeg: z.number().optional(),
  parameter: z.string().optional(),
  fromQ: z.number(),
  toQ: z.number(),
  reason: z.string(),
});

export const RuntimeAdvisorySchema = z.object({
  id: z.string(),
  type: z.literal('zone-degraded'),
  phase: z.enum(['raised', 'cleared']),
  t: z.number(),
  zoneId: z.string(),
  zoneName: z.string(),
  baseline: z.number(),
  quality: z.number(),
  dropRatio: z.number(),
  reports: z.number(),
  suggestions: z.array(RuntimeSuggestionSchema),
});

export const RuntimeAdvisoryHistorySchema = z.object({
  id: z.string(),
  type: z.literal('zone-degraded'),
  zoneId: z.string(),
  zoneName: z.string(),
  raisedAt: z.number(),
  clearedAt: z.number().optional(),
  baseline: z.number(),
  quality: z.number(),
  dropRatio: z.number(),
  reports: z.number(),
  clearedQuality: z.number().optional(),
  suggestions: z.array(RuntimeSuggestionSchema),
});

export const RuntimeZoneViewSchema = z.object({
  zoneId: z.string(),
  zoneName: z.string(),
  status: z.enum(['learning', 'ok', 'degraded', 'insufficient']),
  baseline: z.number().optional(),
  quality: z.number().optional(),
  dropRatio: z.number().optional(),
  reports: z.number(),
  baselineProgress: z.number(),
  degradedWindows: z.number(),
});

export const RuntimeMapRoomSchema = z.object({
  id: z.string(),
  name: z.string(),
  polygon: z.array(z.tuple([z.number(), z.number()])).min(3),
});

/** Floor-plan geometry for the runtime suggestion map (WU-139): rooms in metres plus entry points. */
export const RuntimeMapSchema = z.object({
  size: z.tuple([z.number(), z.number()]),
  rooms: z.array(RuntimeMapRoomSchema),
  entries: z.array(z.tuple([z.number(), z.number()])),
});

export const RuntimeAdaptationResponseSchema = z.object({
  at: z.string(),
  zones: z.array(RuntimeZoneViewSchema),
  advisories: z.array(RuntimeAdvisorySchema),
  /** Optional for compatibility with responses before WU-150. */
  history: z.array(RuntimeAdvisoryHistorySchema).optional(),
  /** Optional for compatibility with responses before WU-139. */
  map: RuntimeMapSchema.optional(),
});

export const RuntimeHistoryRemoveInputSchema = z.object({ index: z.number().int().nonnegative() });

export const RuntimeHistoryRemoveResponseSchema = z.object({
  ok: z.literal(true),
  removed: RuntimeAdvisoryHistorySchema,
  remaining: z.number().int().nonnegative(),
  at: z.string(),
});

export type RuntimeMapRoomRecord = z.infer<typeof RuntimeMapRoomSchema>;
export type RuntimeMapRecord = z.infer<typeof RuntimeMapSchema>;
export type RuntimeSuggestionRecord = z.infer<typeof RuntimeSuggestionSchema>;
export type RuntimeAdvisoryRecord = z.infer<typeof RuntimeAdvisorySchema>;
export type RuntimeAdvisoryHistoryRecord = z.infer<typeof RuntimeAdvisoryHistorySchema>;
export type RuntimeHistoryRemoveInput = z.infer<typeof RuntimeHistoryRemoveInputSchema>;
export type RuntimeHistoryRemoveResponse = z.infer<typeof RuntimeHistoryRemoveResponseSchema>;
export type RuntimeZoneRecord = z.infer<typeof RuntimeZoneViewSchema>;
export type RuntimeAdaptationResponse = z.infer<typeof RuntimeAdaptationResponseSchema>;
