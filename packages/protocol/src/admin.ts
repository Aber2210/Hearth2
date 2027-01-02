// Account and consent administration answers (F12-03, F12-05): shared by the hub's /api endpoints and the web
// panels so the browser shows exactly the records the hub holds. Browser-safe.
import { z } from 'zod';
import { ConsentRecord } from '@hearth/spec';
import { Role } from './messages.ts';

const iso = z.string().refine((value) => Number.isFinite(Date.parse(value)), '必须是有效的 ISO 时间');

export const AccountSummarySchema = z.object({
  id: z.string().min(1),
  name: z.string().optional(),
  role: Role,
  totpRequired: z.boolean(),
  revoked: z.boolean(),
  revokedAt: z.string().optional(),
  revokedBy: z.string().optional(),
});
export type AccountSummary = z.infer<typeof AccountSummarySchema>;

export const AccountsResponseSchema = z.object({
  accounts: z.array(AccountSummarySchema),
  at: z.string(),
});
export type AccountsResponse = z.infer<typeof AccountsResponseSchema>;

export const AccountRevokeResponseSchema = z.object({
  ok: z.literal(true),
  account: AccountSummarySchema.optional(),
  at: z.string(),
});
export type AccountRevokeResponse = z.infer<typeof AccountRevokeResponseSchema>;

export const AccountCreateInputSchema = z.object({
  id: z.string().trim().min(1).max(64).regex(/^\S+$/, '账号 id 不能包含空白'),
  name: z.string().trim().max(64).optional(),
  role: Role,
  totpEnabled: z.boolean().optional(),
});
export type AccountCreateInput = z.infer<typeof AccountCreateInputSchema>;

export const AccountUpdateInputSchema = z.object({
  name: z.string().trim().max(64).nullable().optional(),
  role: Role.optional(),
});
export type AccountUpdateInput = z.infer<typeof AccountUpdateInputSchema>;

export const AccountTotpInputSchema = z.object({
  action: z.enum(['enable', 'rotate', 'disable']),
});
export type AccountTotpInput = z.infer<typeof AccountTotpInputSchema>;
export type AccountTotpAction = AccountTotpInput['action'];

export const AccountCreateResponseSchema = z.object({
  ok: z.literal(true),
  account: AccountSummarySchema,
  token: z.string().min(1),
  totpSecret: z.string().min(1).optional(),
  at: z.string(),
});
export type AccountCreateResponse = z.infer<typeof AccountCreateResponseSchema>;

export const AccountUpdateResponseSchema = z.object({
  ok: z.literal(true),
  account: AccountSummarySchema,
  at: z.string(),
});
export type AccountUpdateResponse = z.infer<typeof AccountUpdateResponseSchema>;

export const AccountTokenResponseSchema = z.object({
  ok: z.literal(true),
  account: AccountSummarySchema,
  token: z.string().min(1),
  at: z.string(),
});
export type AccountTokenResponse = z.infer<typeof AccountTokenResponseSchema>;

export const AccountTotpResponseSchema = z.object({
  ok: z.literal(true),
  account: AccountSummarySchema,
  totpSecret: z.string().min(1).optional(),
  at: z.string(),
});
export type AccountTotpResponse = z.infer<typeof AccountTotpResponseSchema>;

export const GrantConsentInputSchema = z.object({
  techIds: z.array(z.string().min(1)).min(1),
  grantedBy: z.string().min(1),
  expiresAt: iso.optional(),
  note: z.string().optional(),
});
export type GrantConsentInput = z.infer<typeof GrantConsentInputSchema>;

export const ConsentStatusResponseSchema = z.object({
  at: z.string(),
  records: z.array(ConsentRecord),
  required: z.array(z.string()),
  missing: z.array(z.string()),
  /** True while any required consent is missing (never granted, revoked or expired): monitoring stays paused until complete. */
  gated: z.boolean().optional(),
});
export type ConsentStatusResponse = z.infer<typeof ConsentStatusResponseSchema>;

export const ConsentWriteResponseSchema = z.object({
  ok: z.literal(true),
  consent: ConsentRecord,
  at: z.string(),
});
export type ConsentWriteResponse = z.infer<typeof ConsentWriteResponseSchema>;
