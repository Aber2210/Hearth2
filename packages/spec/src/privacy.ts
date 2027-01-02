// Privacy policies shared by hub, planner and clients: explicit consent for intrusive/covert sensors (F12-05,
// F16-09) and configurable data-retention defaults (F12-07 / NFR-V4). Pure data logic, no persistence here.
import { z } from 'zod';

const iso = z.string().refine((value) => Number.isFinite(Date.parse(value)), '必须是有效的 ISO 时间');

export const ConsentRecord = z.object({
  id: z.string().min(1),
  /** Technologies this consent covers (catalog tech ids). */
  techIds: z.array(z.string().min(1)).min(1),
  grantedBy: z.string().min(1),
  grantedAt: iso,
  expiresAt: iso.optional(),
  revokedAt: iso.optional(),
  revokedBy: z.string().min(1).optional(),
  note: z.string().optional(),
});
export type ConsentRecord = z.infer<typeof ConsentRecord>;

export interface TechPrivacyProfile {
  id: string;
  intrusion: number;
  covertness: number;
}

/** A sensor needs explicit consent before deployment when it intrudes (>=4) or is hard to notice (covertness >=4). */
export function requiresConsent(tech: TechPrivacyProfile): boolean {
  return tech.intrusion >= 4 || tech.covertness >= 4;
}

/** Sorted unique tech ids in a plan that require consent; an unknown technology id fails closed. */
export function sensitiveTechIds(
  placements: ReadonlyArray<{ techId: string }>,
  techProfiles: readonly TechPrivacyProfile[],
): string[] {
  const byId = new Map(techProfiles.map((tech) => [tech.id, tech] as const));
  const out = new Set<string>();
  for (const placement of placements) {
    const profile = byId.get(placement.techId);
    if (!profile || requiresConsent(profile)) out.add(placement.techId);
  }
  return [...out].sort();
}

/** Whether a consent record is granted, not revoked and not expired at `atIso`. */
export function isConsentActive(record: ConsentRecord, atIso: string): boolean {
  const at = Date.parse(atIso);
  if (!Number.isFinite(at)) return false;
  if (Date.parse(record.grantedAt) > at) return false;
  if (record.revokedAt !== undefined && Date.parse(record.revokedAt) <= at) return false;
  if (record.expiresAt !== undefined && Date.parse(record.expiresAt) <= at) return false;
  return true;
}

/** Tech ids among the plan's placements that still lack active consent at `atIso`. */
export function missingConsents(
  placements: ReadonlyArray<{ techId: string }>,
  techProfiles: readonly TechPrivacyProfile[],
  records: readonly ConsentRecord[],
  atIso: string,
): string[] {
  const active = records.filter((record) => isConsentActive(record, atIso));
  return sensitiveTechIds(placements, techProfiles).filter((techId) => !active.some((record) => record.techIds.includes(techId)));
}

export const RetentionPolicy = z.object({
  /** Closed alerts/events kept before expiry, in days; default 90 (NFR-V4). */
  eventDays: z.number().int().min(1).max(3650).default(90),
  /** Audit journal planned retention, in days; purged by the hub's anchor purge while durable state entries stay. */
  auditDays: z.number().int().min(1).max(3650).default(365),
  /** Temporary capture photos kept before deletion, in minutes; default 0 = delete right after on-device analysis. */
  tempPhotoMinutes: z.number().int().min(0).max(1440).default(0),
});
export type RetentionPolicyValue = z.infer<typeof RetentionPolicy>;

export const DEFAULT_RETENTION: RetentionPolicyValue = RetentionPolicy.parse({});

function parseTime(value: string, label: string): number {
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) throw new Error(`${label} 必须是有效的 ISO 时间`);
  return ms;
}

/** ISO timestamp before which data is expired under a day-based retention period. */
export function retentionCutoffIso(nowIso: string, days: number): string {
  if (!Number.isInteger(days) || days < 0 || days > 3650) throw new Error('留存天数必须是 0–3650 的整数');
  return new Date(parseTime(nowIso, 'nowIso') - days * 86_400_000).toISOString();
}

/** True when `atIso` is older than the retention cutoff at `nowIso`. */
export function retentionExpired(atIso: string, nowIso: string, days: number): boolean {
  return parseTime(atIso, 'atIso') < parseTime(retentionCutoffIso(nowIso, days), 'cutoff');
}

/** Split records into kept and expired by a timestamp accessor; deterministic, no side effects. */
export function partitionExpired<T>(
  items: readonly T[],
  atOf: (item: T) => string,
  nowIso: string,
  days: number,
): { keep: T[]; expired: T[] } {
  const cutoff = parseTime(retentionCutoffIso(nowIso, days), 'cutoff');
  const keep: T[] = [];
  const expired: T[] = [];
  for (const item of items) {
    if (parseTime(atOf(item), 'record time') < cutoff) expired.push(item);
    else keep.push(item);
  }
  return { keep, expired };
}
