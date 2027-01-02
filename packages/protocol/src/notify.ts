// Alert notification policy and delivery shapes (F7-02, F7-03, F7-05, F7-08): severity-to-channel routing,
// escalation chain (default 5 / 15 min), quiet hours with critical exemption, and the delivery audit record.
// Browser-safe; pure helpers are shared by the hub and tests.

import { SEVERITIES } from '@hearth/fusion';
import { z } from 'zod';

export const SeveritySchema = z.enum(SEVERITIES);
export type NotifySeverity = z.infer<typeof SeveritySchema>;

export const NOTIFY_CHANNEL_KINDS = ['in_app', 'system_push', 'sms', 'voice_call', 'webhook'] as const;
export const NotifyChannelKindSchema = z.enum(NOTIFY_CHANNEL_KINDS);
export type NotifyChannelKind = z.infer<typeof NotifyChannelKindSchema>;

export const NotifyChannelSchema = z.object({
  id: z.string().min(1).max(64),
  kind: NotifyChannelKindSchema,
  enabled: z.boolean().default(true),
  /** This channel is used for alerts at or above this severity. */
  minSeverity: SeveritySchema.default('warning'),
  /** Webhook URL, phone number, or push topic, depending on `kind`. */
  target: z.string().trim().min(1).max(1024).optional(),
});
export type NotifyChannel = z.infer<typeof NotifyChannelSchema>;

export const NotifyContactSchema = z.object({
  id: z.string().min(1).max(64),
  name: z.string().min(1).max(80),
  phone: z.string().trim().min(1).max(40).optional(),
});
export type NotifyContact = z.infer<typeof NotifyContactSchema>;

export const NotifyEscalationStepSchema = z.object({
  /** Minutes after the alert was first seen, while still unacknowledged. */
  afterMinutes: z.number().int().min(1).max(1440),
  contactId: z.string().min(1).max(64),
});
export type NotifyEscalationStep = z.infer<typeof NotifyEscalationStepSchema>;

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

export const NotifyQuietHoursSchema = z.object({
  enabled: z.boolean().default(false),
  start: z.string().regex(HHMM, '免打扰开始时间必须是 HH:MM').default('22:00'),
  end: z.string().regex(HHMM, '免打扰结束时间必须是 HH:MM').default('07:00'),
  /** Local-time offset from UTC, in minutes (e.g. 480 for UTC+8). */
  utcOffsetMinutes: z.number().int().min(-720).max(840).default(0),
});
export type NotifyQuietHours = z.infer<typeof NotifyQuietHoursSchema>;

const SEVERITY_RANK: Record<NotifySeverity, number> = { info: 0, warning: 1, severe: 2, critical: 3 };

const defaultChannels = (): NotifyChannel[] => [
  { id: 'in-app', kind: 'in_app', enabled: true, minSeverity: 'info' },
  { id: 'system-push', kind: 'system_push', enabled: true, minSeverity: 'severe' },
];
const defaultContacts = (): NotifyContact[] => [
  { id: 'primary', name: '主要联系人' },
  { id: 'backup', name: '备用联系人' },
  { id: 'emergency', name: '紧急联系人' },
];
const defaultEscalation = (): NotifyEscalationStep[] => [
  { afterMinutes: 5, contactId: 'backup' },
  { afterMinutes: 15, contactId: 'emergency' },
];
const defaultQuietHours = (): NotifyQuietHours => ({ enabled: false, start: '22:00', end: '07:00', utcOffsetMinutes: 0 });

export const NotifyPolicySchema = z.object({
  channels: z.array(NotifyChannelSchema).max(20).default(defaultChannels()),
  contacts: z.array(NotifyContactSchema).max(20).default(defaultContacts()),
  escalation: z.array(NotifyEscalationStepSchema).max(10).default(defaultEscalation()),
  quietHours: NotifyQuietHoursSchema.default(defaultQuietHours()),
  /** Policy-level webhook host allowlist (WU-055): exact hosts or "*.example.com"; empty means no policy restriction. */
  webhookAllowedHosts: z.array(z.string()).max(50).default([]),
}).superRefine((policy, ctx) => {
  const issue = (path: Array<string | number>, message: string): void => {
    ctx.addIssue({ code: 'custom', path, message });
  };
  const channelIds = new Set<string>();
  policy.channels.forEach((channel, index) => {
    if (channelIds.has(channel.id)) issue(['channels', index, 'id'], `渠道 id 重复：${channel.id}`);
    channelIds.add(channel.id);
    if (channel.kind === 'webhook') {
      if (channel.target === undefined) {
        issue(['channels', index, 'target'], 'webhook 渠道需要目标 URL');
      } else {
        try {
          const parsed = new URL(channel.target);
          if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
            issue(['channels', index, 'target'], 'webhook 目标必须是 http:// 或 https:// 地址');
          }
        } catch {
          issue(['channels', index, 'target'], 'webhook 目标不是合法 URL');
        }
      }
    } else if ((channel.kind === 'sms' || channel.kind === 'voice_call') && channel.target === undefined) {
      issue(['channels', index, 'target'], `${channel.kind} 渠道需要目标号码`);
    }
  });

  const contactIds = new Set<string>();
  policy.contacts.forEach((contact, index) => {
    if (contactIds.has(contact.id)) issue(['contacts', index, 'id'], `联系人 id 重复：${contact.id}`);
    contactIds.add(contact.id);
  });

  let previous = 0;
  policy.escalation.forEach((step, index) => {
    if (!contactIds.has(step.contactId)) issue(['escalation', index, 'contactId'], `升级联系人不存在：${step.contactId}`);
    if (step.afterMinutes <= previous) issue(['escalation', index, 'afterMinutes'], '升级时间必须从早到晚严格递增');
    previous = step.afterMinutes;
  });

  for (const severity of ['severe', 'critical'] as const) {
    const count = channelsForSeverity(policy, severity).length;
    if (count < 2) issue(['channels'], `${severity} 级别至少需要两条启用的匹配渠道（当前 ${count}）`);
  }
  if (policy.quietHours.enabled && policy.quietHours.start === policy.quietHours.end) {
    issue(['quietHours'], '免打扰开始与结束时间不能相同');
  }
  const hostPattern = /^(\*\.)?[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/i;
  const seenHosts = new Set<string>();
  policy.webhookAllowedHosts.forEach((entry, index) => {
    if (entry.length > 253 || !hostPattern.test(entry)) {
      issue(['webhookAllowedHosts', index], `Webhook 允许主机格式不合法：${entry}`);
    }
    const key = entry.toLowerCase();
    if (seenHosts.has(key)) issue(['webhookAllowedHosts', index], `Webhook 允许主机重复：${entry}`);
    seenHosts.add(key);
  });
});
export type NotifyPolicy = z.infer<typeof NotifyPolicySchema>;
export const DEFAULT_NOTIFY_POLICY: NotifyPolicy = NotifyPolicySchema.parse({});

export function severityRank(severity: NotifySeverity): number {
  return SEVERITY_RANK[severity];
}

/** Enabled channels whose threshold is at or below `severity`. */
export function channelsForSeverity(policy: Pick<NotifyPolicy, 'channels'>, severity: NotifySeverity): NotifyChannel[] {
  return policy.channels.filter((channel) => channel.enabled && severityRank(severity) >= severityRank(channel.minSeverity));
}

/** Level 0 is the first contact (initial alert); level N is the N-th escalation step. */
export function contactForEscalation(
  policy: Pick<NotifyPolicy, 'contacts' | 'escalation'>,
  level: number,
): NotifyContact | undefined {
  const contactId = level <= 0 ? undefined : policy.escalation[level - 1]?.contactId;
  if (contactId === undefined) return policy.contacts[0];
  return policy.contacts.find((contact) => contact.id === contactId) ?? policy.contacts[0];
}

const minutesOf = (hhmm: string): number => {
  const [hours, minutes] = hhmm.split(':').map(Number);
  return (hours ?? 0) * 60 + (minutes ?? 0);
};

/** True when `atIso` falls inside the policy's quiet hours in the configured local offset. */
export function isQuietMinute(policy: Pick<NotifyPolicy, 'quietHours'>, atIso: string): boolean {
  const quiet = policy.quietHours;
  if (!quiet.enabled) return false;
  const at = Date.parse(atIso);
  if (!Number.isFinite(at) || quiet.start === quiet.end) return false;
  const date = new Date(at);
  const local = (((date.getUTCHours() * 60 + date.getUTCMinutes() + quiet.utcOffsetMinutes) % 1440) + 1440) % 1440;
  const start = minutesOf(quiet.start);
  const end = minutesOf(quiet.end);
  return start < end ? local >= start && local < end : local >= start || local < end;
}

export const NotifyDeliveryOutcomeSchema = z.enum(['delivered', 'failed', 'suppressed']);
export type NotifyDeliveryOutcome = z.infer<typeof NotifyDeliveryOutcomeSchema>;

export const NotifyDeliverySchema = z.object({
  at: z.string(),
  alertId: z.string(),
  type: z.string(),
  severity: SeveritySchema,
  channelId: z.string(),
  kind: NotifyChannelKindSchema,
  escalation: z.number().int().nonnegative(),
  /** 1-based attempt number for webhook retries (WU-049); absent on older records and non-webhook channels. */
  attempt: z.number().int().min(1).optional(),
  /** HTTP status code returned by the webhook endpoint for this attempt (WU-053); absent for other channels or network errors. */
  responseStatus: z.number().int().min(100).max(599).optional(),
  /** Bounded snippet (≤200 chars) of the webhook response body (WU-056); absent when empty or for other channels. */
  responseBody: z.string().max(200).optional(),
  contactId: z.string().optional(),
  outcome: NotifyDeliveryOutcomeSchema,
  reason: z.string().optional(),
  detail: z.string().optional(),
});
export type NotifyDelivery = z.infer<typeof NotifyDeliverySchema>;

export const NotifyStateResponseSchema = z.object({
  at: z.string(),
  policy: NotifyPolicySchema,
  deliveries: z.array(NotifyDeliverySchema),
  /** Channel kinds the gateway has a transport for; absent on gateways that predate the field. */
  availableChannels: z.array(NotifyChannelKindSchema).optional(),
});
export type NotifyStateResponse = z.infer<typeof NotifyStateResponseSchema>;

export const NotifyPolicyUpdateResponseSchema = z.object({
  ok: z.literal(true),
  policy: NotifyPolicySchema,
  at: z.string(),
});
export type NotifyPolicyUpdateResponse = z.infer<typeof NotifyPolicyUpdateResponseSchema>;

export const NotifyCheckResponseSchema = z.object({
  ok: z.literal(true),
  fired: z.number().int().nonnegative(),
  at: z.string(),
});
export type NotifyCheckResponse = z.infer<typeof NotifyCheckResponseSchema>;

/** Read-only view of one dead-lettered webhook delivery (WU-062). */
export const NotifyWebhookKeyInfoSchema = z.object({
  configured: z.boolean(),
  keyId: z.string().optional(),
  rotatedAt: z.string().optional(),
  /** True while the previous signing key is kept for dual-sign rotation requests (WU-074). */
  previousConfigured: z.boolean().optional(),
  previousKeyId: z.string().optional(),
});
export type NotifyWebhookKeyInfo = z.infer<typeof NotifyWebhookKeyInfoSchema>;

export const NotifyWebhookKeyRotateResponseSchema = z.object({
  ok: z.literal(true),
  at: z.string(),
  configured: z.literal(true),
  keyId: z.string().optional(),
  rotatedAt: z.string(),
  previousConfigured: z.boolean().optional(),
  previousKeyId: z.string().optional(),
});
export type NotifyWebhookKeyRotateResponse = z.infer<typeof NotifyWebhookKeyRotateResponseSchema>;

/** One recorded webhook signing key rotation parsed from the audit journal (metadata only, WU-068). */
export const NotifyWebhookKeyHistoryEntrySchema = z.object({
  at: z.string(),
  rotatedAt: z.string(),
  keyId: z.string().optional(),
});
export type NotifyWebhookKeyHistoryEntry = z.infer<typeof NotifyWebhookKeyHistoryEntrySchema>;

export const NotifyWebhookKeyHistoryResponseSchema = z.object({
  at: z.string(),
  history: z.array(NotifyWebhookKeyHistoryEntrySchema),
});
export type NotifyWebhookKeyHistoryResponse = z.infer<typeof NotifyWebhookKeyHistoryResponseSchema>;

export const NotifyPolicyHistoryEntrySchema = z.object({
  at: z.string(),
  policy: NotifyPolicySchema,
});
export type NotifyPolicyHistoryEntry = z.infer<typeof NotifyPolicyHistoryEntrySchema>;

export const NotifyPolicyHistoryResponseSchema = z.object({
  at: z.string(),
  history: z.array(NotifyPolicyHistoryEntrySchema),
});
export type NotifyPolicyHistoryResponse = z.infer<typeof NotifyPolicyHistoryResponseSchema>;

export const NotifyDeadLetterViewSchema = z.object({
  id: z.string(),
  deadLetteredAt: z.string(),
  at: z.string(),
  alertId: z.string(),
  type: z.string(),
  severity: SeveritySchema,
  channelId: z.string(),
  kind: NotifyChannelKindSchema,
  escalation: z.number().int().nonnegative(),
  attempts: z.number().int().min(1),
  lastAttempt: z.number().int().min(1),
  /** Manual replay attempts accepted so far (WU-065). */
  replayCount: z.number().int().nonnegative(),
  /** Maximum manual replays allowed per dead letter (0 means manual replay is disabled; WU-070). */
  maxReplays: z.number().int().nonnegative(),
  policyHosts: z.array(z.string()),
  outcome: NotifyDeliveryOutcomeSchema,
  detail: z.string().optional(),
  responseStatus: z.number().int().min(100).max(599).optional(),
  responseBody: z.string().max(200).optional(),
});
export type NotifyDeadLetterView = z.infer<typeof NotifyDeadLetterViewSchema>;

export const NotifyDeadLettersResponseSchema = z.object({
  at: z.string(),
  /** Total stored dead letters before pagination (WU-071). */
  total: z.number().int().nonnegative(),
  offset: z.number().int().nonnegative(),
  limit: z.number().int().min(1),
  deadLetters: z.array(NotifyDeadLetterViewSchema),
});
export type NotifyDeadLettersResponse = z.infer<typeof NotifyDeadLettersResponseSchema>;

export const NotifyDeadLetterReplayResponseSchema = z.object({
  ok: z.literal(true),
  at: z.string(),
  delivered: z.boolean(),
});
export type NotifyDeadLetterReplayResponse = z.infer<typeof NotifyDeadLetterReplayResponseSchema>;

export const NotifyDeadLetterRemoveResponseSchema = z.object({
  ok: z.literal(true),
  at: z.string(),
});
export type NotifyDeadLetterRemoveResponse = z.infer<typeof NotifyDeadLetterRemoveResponseSchema>;
