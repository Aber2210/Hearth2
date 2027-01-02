// Pure helpers for the account and consent panels (F12-03, F12-05): role/consent state labels, technology list
// parsing and client-side validation of a consent grant before it reaches the hub API.
import { isConsentActive, type ConsentRecord } from '@hearth/spec';
import {
  AccountCreateInputSchema, GrantConsentInputSchema, type AccountCreateInput, type GrantConsentInput, type Role,
} from '@hearth/protocol';

export const ROLE_LABEL: Record<Role, string> = { owner: '所有者', caregiver: '照护者', guest: '访客' };

export type ConsentState = 'active' | 'revoked' | 'expired' | 'not_yet';
export const CONSENT_STATE_LABEL: Record<ConsentState, string> = {
  active: '有效', revoked: '已撤销', expired: '已过期', not_yet: '未生效',
};

/** How one consent record stands at `atIso`: active, revoked, expired or not yet granted. */
export function consentState(record: ConsentRecord, atIso: string): ConsentState {
  if (isConsentActive(record, atIso)) return 'active';
  if (record.revokedAt !== undefined) return 'revoked';
  if (record.expiresAt !== undefined && Date.parse(record.expiresAt) <= Date.parse(atIso)) return 'expired';
  return 'not_yet';
}

/** Split a comma/space/semicolon separated list of technology ids into a sorted unique list. */
export function parseTechList(text: string): string[] {
  const out = new Set<string>();
  for (const part of text.split(/[\s,，、;；]+/)) {
    const id = part.trim();
    if (id !== '') out.add(id);
  }
  return [...out].sort();
}

export interface GrantConsentFields {
  techIdsText: string;
  grantedBy: string;
  /** Empty, an ISO time or a local date-time input value (converted to ISO). */
  expiresAtText?: string;
  note?: string;
}

export type GrantConsentCheck =
  | { ok: true; input: GrantConsentInput }
  | { ok: false; error: string };

/** Validate the grant form; the hub still re-checks technology ids, roles and expiry. */
export function buildGrantConsentInput(fields: GrantConsentFields, nowIso?: string): GrantConsentCheck {
  const techIds = parseTechList(fields.techIdsText);
  if (techIds.length === 0) return { ok: false, error: '至少填写一种需要同意的传感器技术' };
  const grantedBy = fields.grantedBy.trim();
  if (grantedBy.length === 0) return { ok: false, error: '需要填写授予人' };
  let expiresAt: string | undefined;
  const rawExpires = (fields.expiresAtText ?? '').trim();
  if (rawExpires !== '') {
    const ms = Date.parse(rawExpires);
    if (!Number.isFinite(ms)) return { ok: false, error: '到期时间格式不正确（可用 ISO 时间或本地日期时间）' };
    if (nowIso !== undefined) {
      const now = Date.parse(nowIso);
      if (Number.isFinite(now) && ms <= now) return { ok: false, error: '到期时间必须晚于当前时间' };
    }
    expiresAt = new Date(ms).toISOString();
  }
  const note = (fields.note ?? '').trim();
  const candidate: GrantConsentInput = {
    techIds,
    grantedBy,
    ...(expiresAt === undefined ? {} : { expiresAt }),
    ...(note === '' ? {} : { note }),
  };
  const parsed = GrantConsentInputSchema.safeParse(candidate);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? '同意信息不合法' };
  return { ok: true, input: parsed.data };
}

export interface AccountCreateFields {
  id: string;
  name: string;
  role: Role;
  totpEnabled: boolean;
}

export type AccountCreateCheck =
  | { ok: true; input: AccountCreateInput }
  | { ok: false; error: string };

/** Validate the new-account form on the client; the hub re-checks id uniqueness, role and persistence. */
export function buildAccountCreateInput(fields: AccountCreateFields): AccountCreateCheck {
  const id = fields.id.trim();
  const name = fields.name.trim();
  const candidate: AccountCreateInput = {
    id,
    ...(name === '' ? {} : { name }),
    role: fields.role,
    ...(fields.totpEnabled ? { totpEnabled: true } : {}),
  };
  if (id === '') return { ok: false, error: '需要填写账号 id' };
  const parsed = AccountCreateInputSchema.safeParse(candidate);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? '账号参数不合法' };
  return { ok: true, input: parsed.data };
}

/** Compact UTC timestamp for record lists (minutes are enough for administration). */
export function formatRecordTime(iso: string): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return iso;
  return new Date(ms).toISOString().slice(0, 16).replace('T', ' ');
}
