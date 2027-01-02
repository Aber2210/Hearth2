// Pure helpers for the notification panel (F7-02/03/05): parse the advanced JSON draft, edit one channel or the
// quiet-hours block immutably, and describe the escalation chain for the summary line.

import { NotifyPolicySchema, type NotifyChannel, type NotifyChannelKind, type NotifyPolicy } from '@hearth/protocol';

export type PolicyParse = { ok: true; policy: NotifyPolicy } | { ok: false; error: string };

export function parsePolicyJson(text: string): PolicyParse {
  let raw: unknown;
  try {
    raw = JSON.parse(text) as unknown;
  } catch {
    return { ok: false, error: '策略 JSON 格式不正确' };
  }
  const parsed = NotifyPolicySchema.safeParse(raw);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? '通知策略不合法' };
  return { ok: true, policy: parsed.data };
}

export function withChannel(policy: NotifyPolicy, index: number, patch: Partial<NotifyChannel>): NotifyPolicy {
  return {
    ...policy,
    channels: policy.channels.map((channel, at) => (at === index ? { ...channel, ...patch } : channel)),
  };
}

/** True when the gateway named its usable channel kinds and this kind is not among them. */
export function channelKindUnavailable(available: readonly NotifyChannelKind[] | undefined, kind: NotifyChannelKind): boolean {
  return available !== undefined && !available.includes(kind);
}

export function withQuietHours(policy: NotifyPolicy, patch: Partial<NotifyPolicy['quietHours']>): NotifyPolicy {
  return { ...policy, quietHours: { ...policy.quietHours, ...patch } };
}

export function withWebhookAllowedHosts(policy: NotifyPolicy, hosts: readonly string[]): NotifyPolicy {
  return { ...policy, webhookAllowedHosts: [...hosts] };
}

/** Split a comma/newline separated host list, trimming blanks and dropping case-insensitive duplicates. */
export function parseHostList(text: string): string[] {
  const seen = new Set<string>();
  const hosts: string[] = [];
  for (const raw of text.split(/[,，\n]/)) {
    const host = raw.trim();
    if (host === '') continue;
    const key = host.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    hosts.push(host);
  }
  return hosts;
}

export interface PageWindow {
  page: number;
  pages: number;
  start: number;
  end: number;
}

/** Clamp a zero-based page index and return the visible slice bounds for `total` items (WU-071). */
export function pageWindow(total: number, page: number, pageSize = 10): PageWindow {
  const size = Number.isFinite(pageSize) ? Math.max(1, Math.floor(pageSize)) : 10;
  const count = Number.isFinite(total) ? Math.max(0, Math.floor(total)) : 0;
  const pages = Math.max(1, Math.ceil(count / size));
  const clamped = Number.isFinite(page) ? Math.max(0, Math.min(pages - 1, Math.floor(page))) : 0;
  const start = clamped * size;
  return { page: clamped, pages, start, end: Math.min(count, start + size) };
}

export function describeEscalation(policy: NotifyPolicy): string {
  if (policy.escalation.length === 0) return '未配置升级';
  return policy.escalation.map((step) => {
    const name = policy.contacts.find((contact) => contact.id === step.contactId)?.name ?? step.contactId;
    return `${step.afterMinutes} 分钟 → ${name}`;
  }).join('；');
}