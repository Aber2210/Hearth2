// Local consent ledger for offline plan adoption (D8 / R1-C-05, ADR-035).
// Offline pages have no hub journal, so a confirmed adoption of a plan with sensitive sensors writes a durable
// record into browser localStorage BEFORE the plan is adopted. Revocation marks revokedAt (never deletes history).
// Pure functions take a KeyValueStorage so Node unit tests can use an in-memory store without DOM.

import type { Scene } from '@hearth/spec';
import { canAdoptWithConfirmation, sensitiveTechsOf } from './planConsent.ts';

export const LOCAL_PLAN_CONSENT_KEY = 'hearth.localPlanConsents.v1';
export const LOCAL_PLAN_CONSENT_EVENT = 'hearth:local-plan-consents-changed';
export const LOCAL_PLAN_CONSENT_LIMIT = 100;

export interface KeyValueStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export interface LocalPlanConsentRecord {
  id: string;
  sceneId: string;
  planSeed: number;
  planSummary: string;
  techIds: string[];
  grantedBy: string;
  grantedAt: string;
  revokedAt?: string;
  note?: string;
}

const isRecord = (value: unknown): value is LocalPlanConsentRecord => {
  if (typeof value !== 'object' || value === null) return false;
  const r = value as Partial<LocalPlanConsentRecord>;
  return typeof r.id === 'string' && r.id !== ''
    && typeof r.sceneId === 'string' && typeof r.planSeed === 'number' && typeof r.planSummary === 'string'
    && Array.isArray(r.techIds) && r.techIds.every((t) => typeof t === 'string')
    && typeof r.grantedBy === 'string' && typeof r.grantedAt === 'string'
    && (r.revokedAt === undefined || typeof r.revokedAt === 'string')
    && (r.note === undefined || typeof r.note === 'string');
};

const notifyChanged = (): void => {
  if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function' && typeof Event === 'function') {
    window.dispatchEvent(new Event(LOCAL_PLAN_CONSENT_EVENT));
  }
};

/** Browser localStorage when available and usable; undefined otherwise (never throws on access). */
export function defaultConsentStorage(): KeyValueStorage | undefined {
  try {
    if (typeof globalThis === 'undefined' || !('localStorage' in globalThis)) return undefined;
    return globalThis.localStorage as KeyValueStorage;
  } catch {
    return undefined;
  }
}

export function readLocalPlanConsents(storage: KeyValueStorage | undefined): LocalPlanConsentRecord[] {
  if (storage === undefined) return [];
  try {
    const raw = storage.getItem(LOCAL_PLAN_CONSENT_KEY);
    if (raw === null || raw === '') return [];
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null) return [];
    const list = (parsed as { records?: unknown }).records;
    if (!Array.isArray(list)) return [];
    return list.filter(isRecord).slice(-LOCAL_PLAN_CONSENT_LIMIT);
  } catch {
    return [];
  }
}

const writeAll = (storage: KeyValueStorage, records: readonly LocalPlanConsentRecord[]): void => {
  storage.setItem(LOCAL_PLAN_CONSENT_KEY, `${JSON.stringify({ version: 1, records: records.slice(-LOCAL_PLAN_CONSENT_LIMIT) })}\n`);
  notifyChanged();
};

/** Append an explicit local consent grant. Throws when storage is unavailable or rejects the write. */
export function recordLocalPlanConsent(
  storage: KeyValueStorage | undefined,
  input: { sceneId: string; planSeed: number; planSummary: string; techIds: string[]; grantedAt: string; grantedBy: string; note?: string },
): LocalPlanConsentRecord {
  if (storage === undefined) throw new Error('浏览器本地存储不可用');
  const existing = readLocalPlanConsents(storage);
  let seq = existing.length + 1;
  let id = `lpc-${existing.length + 1}`;
  while (existing.some((r) => r.id === id)) {
    seq += 1;
    id = `lpc-${seq}`;
  }
  const techIds = [...new Set(input.techIds.map((t) => t.trim()).filter((t) => t !== ''))].sort();
  if (techIds.length === 0) throw new Error('本地方案同意记录至少需要一个技术');
  const record: LocalPlanConsentRecord = {
    id,
    sceneId: input.sceneId,
    planSeed: input.planSeed,
    planSummary: input.planSummary,
    techIds,
    grantedBy: input.grantedBy,
    grantedAt: input.grantedAt,
    ...(input.note === undefined ? {} : { note: input.note }),
  };
  writeAll(storage, [...existing, record]);
  return record;
}

/** Mark one record revoked; the history line stays in the ledger. Returns undefined when id is unknown. */
export function revokeLocalPlanConsent(
  storage: KeyValueStorage | undefined,
  id: string,
  revokedAt: string,
): LocalPlanConsentRecord | undefined {
  if (storage === undefined) return undefined;
  const existing = readLocalPlanConsents(storage);
  const target = existing.find((r) => r.id === id);
  if (target === undefined) return undefined;
  const updated: LocalPlanConsentRecord = { ...target, revokedAt };
  writeAll(storage, existing.map((r) => (r.id === id ? updated : r)));
  return updated;
}

export function activeLocalPlanConsents(records: readonly LocalPlanConsentRecord[]): LocalPlanConsentRecord[] {
  return records.filter((r) => r.revokedAt === undefined);
}

/**
 * D8 gate after in-panel confirmation: when the plan has sensitive sensors, write the local consent record first.
 * If recording fails (e.g. private mode storage disabled) the caller must NOT adopt the plan.
 */
export function persistAdoptedPlanConsent(
  scene: Pick<Scene, 'id' | 'name'>,
  plan: { sceneId: string; seed: number; placements: ReadonlyArray<{ techId: string }> },
  grantedAtIso: string,
  storage: KeyValueStorage | undefined = defaultConsentStorage(),
): { ok: boolean; required: boolean; record?: LocalPlanConsentRecord; error?: string } {
  const sensitive = sensitiveTechsOf(plan);
  if (sensitive.length === 0) return { ok: true, required: false };
  try {
    const record = recordLocalPlanConsent(storage, {
      sceneId: scene.id,
      planSeed: plan.seed,
      planSummary: `${plan.placements.length} 个点位（种子 ${plan.seed}）`,
      techIds: sensitive.map((t) => t.id),
      grantedAt: grantedAtIso,
      grantedBy: '本机采用面板确认（已获被监护者知情同意）',
      note: `本机演示采用「${scene.name}」方案（种子 ${plan.seed}）前经面板确认`,
    });
    return { ok: true, required: true, record };
  } catch (error) {
    return { ok: false, required: true, error: error instanceof Error ? error.message : String(error) };
  }
}

/**
 * Full D8 offline-adoption gate used by session.tsx: explicit in-panel flag first, then durable local ledger write.
 * Returns ok:false with a user-facing notice when confirmation is missing or the ledger write fails.
 */
export function offlineAdoptionGate(
  scene: Pick<Scene, 'id' | 'name'>,
  plan: { sceneId: string; seed: number; placements: ReadonlyArray<{ techId: string }> },
  confirmed: boolean | undefined,
  grantedAtIso: string,
  storage: KeyValueStorage | undefined = defaultConsentStorage(),
): { ok: boolean; notice?: string } {
  if (!canAdoptWithConfirmation(plan, confirmed)) {
    return { ok: false, notice: '采用前请先在面板确认已取得被监护者知情同意，方案未采用' };
  }
  const ledger = persistAdoptedPlanConsent(scene, plan, grantedAtIso, storage);
  if (!ledger.ok) {
    return { ok: false, notice: `知情同意台账写入失败，方案未采用：${ledger.error ?? '浏览器存储不可用'}` };
  }
  return {
    ok: true,
    ...(ledger.record === undefined ? {} : { notice: `已记录本机知情同意（${ledger.record.id}）并采用方案` }),
  };
}
