// Alert notification service (F7-02, F7-03, F7-05, F7-08): routes alerts to channels by severity, escalates
// unacknowledged alerts along the contact chain (default 5 / 15 min), holds back only info-level alerts in quiet hours
// alerts, keeps drills strictly local, and audits every attempted delivery as `notify.delivery`.

import {
  channelsForSeverity, contactForEscalation, isQuietMinute, NotifyDeliverySchema, NotifyPolicySchema,
  NOTIFY_CHANNEL_KINDS, type AlertRecord, type NotifyChannelKind, type NotifyDelivery,
  type NotifyPolicy, type NotifyPolicyHistoryEntry,
} from '@hearth/protocol';
import { createRetryQueueStore, type RetryQueueEntry } from './notifyQueue.ts';
import { createWebhookNonce, WEBHOOK_KEY_ID_PATTERN } from './webhookSign.ts';
import { defaultLookup, hostAllowedByList, isBlockedAddress, webhookTargetProblem } from './webhookGuard.ts';
import { createDefaultTransport } from './notifyTransport.ts';

export type {
  NotifyAttemptResult, NotifyMessage, NotifyOptions, NotifyService, NotifyTransport, NotifyTransports,
} from './notifyTypes.ts';

import type {
  NotifyAttemptResult, NotifyMessage, NotifyOptions, NotifyService, NotifyTransport,
} from './notifyTypes.ts';
import { createDeadLetterStore, deadLetterView, normalizeMaxDeadLetterReplays } from './notifyDeadLetters.ts';
import { replayStoredDeadLetter } from './notifyDeadLetterReplay.ts';
import { loadWebhookKeyFile, saveWebhookKeyFile } from './notifyKeyStore.ts';
import { extractWebhookKeyHistory } from './notifyKeyHistory.ts';

interface AlertState {
  firstSeenAt: string;
  raisedAt: number;
  severity: AlertRecord['severity'];
  escalation: number;
  drill: boolean;
}

const clonePolicy = (policy: NotifyPolicy): NotifyPolicy => JSON.parse(JSON.stringify(policy)) as NotifyPolicy;

export function createNotifyService(options: NotifyOptions): NotifyService {
  const { journal } = options;
  const allowPrivateTargets = options.allowPrivateTargets === true;
  const resolveHost = options.lookup ?? defaultLookup;
  const allowedHosts = options.webhookAllowedHosts ?? [];
  const normalizeKeyId = (raw: string | undefined): string | undefined => {
    const trimmed = raw?.trim();
    if (trimmed === undefined || trimmed === '') return undefined;
    if (!WEBHOOK_KEY_ID_PATTERN.test(trimmed)) {
      throw new Error('Webhook 密钥标识格式不合法：需为 1–64 位字母、数字、点、下划线或连字符');
    }
    return trimmed;
  };
  let webhookSecret = options.webhookSecret === undefined || options.webhookSecret === '' ? undefined : options.webhookSecret;
  let webhookKeyId = normalizeKeyId(options.webhookKeyId);
  let keyRotatedAt: string | undefined;
  let previousWebhookSecret: string | Buffer | undefined;
  let previousWebhookKeyId: string | undefined;
  const storedKey = loadWebhookKeyFile(options.webhookKeyFile);
  if (storedKey !== undefined) {
    webhookSecret = storedKey.secret;
    webhookKeyId = storedKey.keyId;
    keyRotatedAt = storedKey.rotatedAt;
    previousWebhookSecret = storedKey.previous?.secret;
    previousWebhookKeyId = storedKey.previous?.keyId;
  }
  const rawRetries = options.webhookRetries ?? 0;
  const webhookRetries = Number.isFinite(rawRetries) ? Math.max(0, Math.min(5, Math.floor(rawRetries))) : 0;
  const rawRetryDelay = options.webhookRetryDelayMs ?? 500;
  const webhookRetryDelayMs = Number.isFinite(rawRetryDelay) ? Math.max(0, Math.floor(rawRetryDelay)) : 500;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const now = options.now ?? Date.now;
  const makeNonce = options.webhookNonce ?? createWebhookNonce;
  const requireWebhookSignature = options.requireWebhookSignature === true;
  const missingSecretDetail = '已强制要求 Webhook 签名，但未配置签名密钥';
  const retryQueue = createRetryQueueStore(options.retryQueueFile);
  const deadLetterStore = createDeadLetterStore(options.deadLettersFile);
  const maxDeadLetterReplays = normalizeMaxDeadLetterReplays(options.maxDeadLetterReplays);
  const requireWebhookAck = options.requireWebhookAck === true;
  const queued = new Map<string, RetryQueueEntry>();
  const deadLetterReplayInFlight = new Set<string>();
  const persistQueue = (): void => { retryQueue?.write([...queued.values()]); };
  const queueId = (base: NotifyDelivery): string => `${base.at}|${base.alertId}|${base.channelId}|${base.escalation}`;
  const dropQueued = (id: string): void => {
    if (queued.delete(id)) persistQueue();
  };
  const normalizeAttempt = (result: boolean | NotifyAttemptResult): NotifyAttemptResult =>
    typeof result === 'boolean' ? { delivered: result } : result;
  const webhookLiteralProblem = (target: string): string | undefined => {
    const literal = webhookTargetProblem(target, allowPrivateTargets);
    if (literal !== undefined) return literal;
    const hostname = new URL(target).hostname;
    if (allowedHosts.length > 0 && !hostAllowedByList(hostname, allowedHosts)) {
      return 'webhook 目标不在允许的域名列表中';
    }
    return undefined;
  };
  const webhookPolicyProblem = (target: string, policyLists: readonly (readonly string[])[]): string | undefined => {
    const hostname = new URL(target).hostname;
    for (const policyHosts of policyLists) {
      if (policyHosts.length > 0 && !hostAllowedByList(hostname, policyHosts)) {
        return 'webhook 目标不在策略允许的域名列表中';
      }
    }
    return undefined;
  };
  const webhookProblem = (target: string, policyHosts: readonly string[] = []): string | undefined => webhookLiteralProblem(target) ?? webhookPolicyProblem(target, [policyHosts]);
  const webhookGuardProblem = async (
    target: string | undefined, policyLists: readonly (readonly string[])[] = [],
  ): Promise<string | undefined> => {
    if (target === undefined) return 'webhook 渠道缺少目标 URL';
    const literal = webhookLiteralProblem(target);
    if (literal !== undefined) return literal;
    const policyIssue = webhookPolicyProblem(target, policyLists);
    if (policyIssue !== undefined) return policyIssue;
    if (!allowPrivateTargets) {
      let addresses: readonly string[];
      try {
        addresses = await resolveHost(new URL(target).hostname.replace(/^\[|\]$/g, ''));
      } catch {
        return 'Webhook 地址解析失败';
      }
      if (addresses.length === 0 || addresses.some((address) => isBlockedAddress(address))) {
        return 'Webhook 目标解析到本机、内网或保留地址';
      }
    }
    return undefined;
  };
  let current: NotifyPolicy = NotifyPolicySchema.parse({});
  for (const line of journal.read('audit')) {
    if (line.kind !== 'notify.policy_updated') continue;
    const parsed = NotifyPolicySchema.safeParse(line.data.policy);
    if (parsed.success) current = parsed.data;
  }
  const states = new Map<string, AlertState>();
  const pending = new Set<Promise<void>>();

  const recordDelivery = (delivery: NotifyDelivery): void => {
    journal.audit('notify.delivery', delivery as unknown as Record<string, unknown>);
  };

  const defaultTransport = (kind: NotifyChannelKind): NotifyTransport | undefined => createDefaultTransport(kind, {
    ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
    lookup: resolveHost, allowPrivateTargets, // resolved once at delivery time; the socket only reaches what was vetted (WU-282)
    now,
    nonce: makeNonce,
    requireAck: requireWebhookAck,
    currentSigning: () => (webhookSecret === undefined
      ? undefined
      : { secret: webhookSecret, ...(webhookKeyId === undefined ? {} : { keyId: webhookKeyId }) }),
    previousSigning: () => (previousWebhookSecret === undefined
      ? undefined
      : { secret: previousWebhookSecret, ...(previousWebhookKeyId === undefined ? {} : { keyId: previousWebhookKeyId }) }),
  });

  const deliverWebhook = async (
    base: NotifyDelivery, message: NotifyMessage, transport: NotifyTransport,
    startAttempt: number, maxAttempts: number, policyHosts: readonly string[], replayCount = 0,
  ): Promise<boolean> => {
    const id = queueId(base);
    for (let attempt = startAttempt; attempt <= maxAttempts; attempt++) {
      let result: NotifyAttemptResult;
      try {
        result = normalizeAttempt(await transport(message));
      } catch (error) {
        result = { delivered: false, detail: error instanceof Error ? error.message : '通道发送失败' };
      }
      const receipt = {
        ...(result.responseStatus === undefined ? {} : { responseStatus: result.responseStatus }),
        ...(result.responseBody === undefined ? {} : { responseBody: result.responseBody }),
      };
      if (result.delivered) {
        recordDelivery({ ...base, attempt, outcome: 'delivered', ...receipt });
        dropQueued(id);
        deadLetterStore?.remove(id);
        return true;
      }
      const failed: NotifyDelivery = {
        ...base, attempt, outcome: 'failed', ...receipt,
        ...(result.detail === undefined ? {} : { detail: result.detail }),
      };
      recordDelivery(failed);
      if (attempt >= maxAttempts) {
        dropQueued(id);
        deadLetterStore?.put({
          id, deadLetteredAt: new Date(now()).toISOString(), message, base, policyHosts: [...policyHosts],
          attempts: maxAttempts, replayCount, lastDelivery: failed,
        });
        return false;
      }
      const delay = webhookRetryDelayMs * 2 ** (attempt - 1);
      if (retryQueue !== undefined) {
        queued.set(id, {
          id, message, base, nextAttempt: attempt + 1, maxAttempts, nextAttemptAt: Date.now() + delay,
          policyHosts: [...policyHosts],
        });
        persistQueue();
      }
      await sleep(delay);
    }
    return false;
  };

  const dispatch = async (
    policy: NotifyPolicy, alert: AlertRecord, escalation: number, atIso: string, drill: boolean,
  ): Promise<void> => {
    const channels = channelsForSeverity(policy, alert.severity);
    if (channels.length === 0) return;
    const contact = contactForEscalation(policy, escalation);
    const quiet = alert.severity === 'info' && isQuietMinute(policy, atIso);
    for (const channel of channels) {
      const base: NotifyDelivery = {
        at: atIso, alertId: alert.id, type: alert.type, severity: alert.severity,
        channelId: channel.id, kind: channel.kind, escalation,
        ...(contact === undefined ? {} : { contactId: contact.id }), outcome: 'suppressed',
      };
      if (drill) {
        recordDelivery({ ...base, outcome: 'suppressed', reason: 'drill' });
        continue;
      }
      if (quiet) {
        recordDelivery({ ...base, outcome: 'suppressed', reason: 'quiet_hours' });
        continue;
      }
      const target = channel.kind === 'sms' || channel.kind === 'voice_call'
        ? (contact?.phone ?? channel.target)
        : channel.target;
      if (channel.kind === 'webhook') {
        if (requireWebhookSignature && webhookSecret === undefined) {
          recordDelivery({ ...base, outcome: 'failed', detail: missingSecretDetail });
          continue;
        }
        const problem = await webhookGuardProblem(target, [policy.webhookAllowedHosts]);
        if (problem !== undefined) {
          recordDelivery({ ...base, outcome: 'failed', detail: problem });
          continue;
        }
      }
      const transport = options.transports?.[channel.kind] ?? defaultTransport(channel.kind);
      if (transport === undefined) {
        recordDelivery({ ...base, outcome: 'failed', detail: '未配置通道适配器' });
        continue;
      }
      const message: NotifyMessage = { at: atIso, alert, channel, contact, escalation, target };
      if (channel.kind === 'webhook') {
        await deliverWebhook(base, message, transport, 1, 1 + webhookRetries, policy.webhookAllowedHosts);
        continue;
      }
      let result: NotifyAttemptResult;
      try {
        result = normalizeAttempt(await transport(message));
      } catch (error) {
        result = { delivered: false, detail: error instanceof Error ? error.message : '通道发送失败' };
      }
      if (result.delivered) {
        recordDelivery({ ...base, outcome: 'delivered' });
      } else {
        recordDelivery({ ...base, outcome: 'failed', ...(result.detail === undefined ? {} : { detail: result.detail }) });
      }
    }
  };

  const enqueue = (work: () => Promise<void>): void => {
    const failed = (error: unknown): void => { journal.audit('notify.task_failed', { message: error instanceof Error ? error.message : String(error) }); }; // was swallowed (WU-278)
    const task: Promise<void> = work().catch(failed).finally(() => {
      pending.delete(task);
    });
    pending.add(task);
  };

  for (const entry of retryQueue?.read() ?? []) {
    if (queued.has(entry.id)) continue;
    queued.set(entry.id, entry);
    enqueue(async () => {
      const wait = entry.nextAttemptAt - Date.now();
      if (wait > 0) await sleep(wait);
      if (requireWebhookSignature && webhookSecret === undefined) {
        recordDelivery({ ...entry.base, outcome: 'failed', detail: missingSecretDetail });
        dropQueued(entry.id);
        return;
      }
      const problem = await webhookGuardProblem(
        entry.message.target, [entry.policyHosts ?? [], current.webhookAllowedHosts],
      );
      if (problem !== undefined) {
        recordDelivery({ ...entry.base, outcome: 'failed', detail: problem });
        dropQueued(entry.id);
        return;
      }
      const transport = options.transports?.webhook ?? defaultTransport('webhook');
      if (transport === undefined) {
        recordDelivery({ ...entry.base, outcome: 'failed', detail: '未配置通道适配器' });
        dropQueued(entry.id);
        return;
      }
      await deliverWebhook(
        entry.base, entry.message, transport, entry.nextAttempt, entry.maxAttempts, entry.policyHosts ?? [],
      );
    });
  }

  return {
    policy() {
      return clonePolicy(current);
    },
    updatePolicy(input) {
      const patch = input !== null && typeof input === 'object' && !Array.isArray(input)
        ? (input as Record<string, unknown>)
        : {};
      const parsed = NotifyPolicySchema.safeParse({
        channels: patch.channels ?? current.channels,
        contacts: patch.contacts ?? current.contacts,
        escalation: patch.escalation ?? current.escalation,
        quietHours: patch.quietHours ?? current.quietHours,
        webhookAllowedHosts: patch.webhookAllowedHosts ?? current.webhookAllowedHosts,
      });
      if (!parsed.success) {
        throw new Error(parsed.error.issues[0]?.message ?? '通知策略不合法');
      }
      for (const channel of parsed.data.channels) {
        if (channel.kind !== 'webhook' || channel.target === undefined) continue;
        const problem = webhookProblem(channel.target, parsed.data.webhookAllowedHosts);
        if (problem !== undefined) throw new Error(problem);
      }
      if (requireWebhookSignature && webhookSecret === undefined
        && parsed.data.channels.some((channel) => channel.kind === 'webhook' && channel.enabled)) {
        throw new Error('已强制要求 Webhook 签名，请先配置签名密钥（--webhook-secret / HEARTH_WEBHOOK_SECRET）');
      }
      current = parsed.data;
      journal.audit('notify.policy_updated', { policy: clonePolicy(current) });
      return clonePolicy(current);
    },
    deliveries(limit = 100, receipts = true) {
      const bounded = Math.max(1, Math.min(500, limit));
      const out: NotifyDelivery[] = [];
      for (const line of journal.read('audit')) {
        if (line.kind !== 'notify.delivery') continue;
        const parsed = NotifyDeliverySchema.safeParse(line.data);
        if (parsed.success) out.push(receipts ? parsed.data : NotifyDeliverySchema.omit({ responseBody: true }).parse(parsed.data));
      }
      return out.slice(-bounded);
    },
    observe(record, context) {
      if (record.suppressed) {
        states.delete(record.id);
        return;
      }
      if (record.status !== 'open') {
        // Acknowledged or closed: no further escalation for this alert.
        states.delete(record.id);
        return;
      }
      const existing = states.get(record.id);
      if (existing === undefined || existing.raisedAt !== record.raisedAt) {
        const state: AlertState = {
          firstSeenAt: context.at, raisedAt: record.raisedAt, severity: record.severity, escalation: 0, drill: context.drill,
        };
        states.set(record.id, state);
        const policy = current;
        enqueue(() => dispatch(policy, record, 0, context.at, state.drill));
        return;
      }
      if (existing.severity !== record.severity) {
        // Severity raised by the fusion engine (e.g. fall -> critical): notify once more at the current level.
        existing.severity = record.severity;
        const policy = current;
        enqueue(() => dispatch(policy, record, existing.escalation, context.at, existing.drill));
      }
    },
    async escalate(alerts, atIso, drill) {
      const atMs = Date.parse(atIso);
      if (!Number.isFinite(atMs)) return 0;
      const open = new Map(alerts.filter((alert) => !alert.suppressed && alert.status === 'open').map((alert) => [alert.id, alert]));
      for (const id of [...states.keys()]) {
        if (!open.has(id)) states.delete(id);
      }
      let fired = 0;
      for (const record of open.values()) {
        const state = states.get(record.id);
        if (state === undefined) continue;
        if (drill) state.drill = true;
        if (state.drill) continue;
        const firstMs = Date.parse(state.firstSeenAt);
        if (!Number.isFinite(firstMs)) continue;
        const elapsedMinutes = (atMs - firstMs) / 60_000;
        const policy = current;
        while (state.escalation < policy.escalation.length) {
          const step = policy.escalation[state.escalation];
          if (step === undefined || elapsedMinutes < step.afterMinutes) break;
          state.escalation += 1;
          await dispatch(policy, record, state.escalation, atIso, state.drill);
          fired += 1;
        }
      }
      return fired;
    },
    async flush() {
      while (pending.size > 0) await Promise.all([...pending]);
    },
    webhookKeyInfo() {
      return {
        configured: webhookSecret !== undefined,
        ...(webhookKeyId === undefined ? {} : { keyId: webhookKeyId }),
        ...(keyRotatedAt === undefined ? {} : { rotatedAt: keyRotatedAt }),
        ...(previousWebhookSecret === undefined ? {} : { previousConfigured: true }),
        ...(previousWebhookKeyId === undefined ? {} : { previousKeyId: previousWebhookKeyId }),
      };
    },
    setWebhookSecret(secret, keyId) {
      if (secret.trim() === '') throw new Error('Webhook 签名密钥不能为空');
      const nextKeyId = normalizeKeyId(keyId);
      const rotatedAt = new Date(now()).toISOString();
      const previous = webhookSecret === undefined
        ? undefined
        : {
          secret: typeof webhookSecret === 'string' ? webhookSecret : webhookSecret.toString('utf8'),
          ...(webhookKeyId === undefined ? {} : { keyId: webhookKeyId }),
        };
      if (options.webhookKeyFile !== undefined) {
        saveWebhookKeyFile(options.webhookKeyFile, {
          secret, ...(nextKeyId === undefined ? {} : { keyId: nextKeyId }), rotatedAt,
          ...(previous === undefined ? {} : { previous }),
        });
      }
      webhookSecret = secret;
      webhookKeyId = nextKeyId;
      keyRotatedAt = rotatedAt;
      previousWebhookSecret = previous?.secret;
      previousWebhookKeyId = previous?.keyId;
      journal.audit('notify.webhook_key_rotated', {
        ...(nextKeyId === undefined ? {} : { keyId: nextKeyId }), rotatedAt,
      });
      return this.webhookKeyInfo();
    },
    webhookKeyHistory(limit = 20) {
      return extractWebhookKeyHistory(journal, limit);
    },
    policyHistory(limit = 20) {
      const bounded = Math.max(1, Math.min(100, Number.isFinite(limit) ? Math.floor(limit) : 20));
      const out: NotifyPolicyHistoryEntry[] = [];
      for (const line of journal.read('audit')) {
        if (line.kind !== 'notify.policy_updated') continue;
        const parsed = NotifyPolicySchema.safeParse(line.data.policy);
        if (parsed.success) out.push({ at: line.at, policy: parsed.data });
      }
      return out.slice(-bounded);
    },
    /** Channel kinds this gateway can really deliver to; every other enabled kind fails with "未配置通道适配器". */
    availableChannels: () => NOTIFY_CHANNEL_KINDS.filter((kind) => (options.transports?.[kind] ?? defaultTransport(kind)) !== undefined),
    deadLetters(receipts = true) {
      return deadLetterStore?.list().map((entry) => deadLetterView(entry, maxDeadLetterReplays, receipts)) ?? [];
    },
    replayDeadLetter(id, replayOptions) {
      if (deadLetterStore === undefined) return Promise.resolve(undefined);
      return replayStoredDeadLetter({
        deadLetterStore, inFlight: deadLetterReplayInFlight, journal, maxDeadLetterReplays, recordDelivery,
        guardFailure: async (entry) => {
          if (requireWebhookSignature && webhookSecret === undefined) return missingSecretDetail;
          return webhookGuardProblem(entry.message.target, [entry.policyHosts, current.webhookAllowedHosts]);
        },
        transport: () => options.transports?.webhook ?? defaultTransport('webhook'),
        deliver: (entry, transport, replayCount) =>
          deliverWebhook(entry.base, entry.message, transport, 1, 1 + webhookRetries, entry.policyHosts, replayCount),
      }, id, replayOptions);
    },
    removeDeadLetter(id) {
      if (deadLetterStore === undefined) return false;
      const existing = deadLetterStore.get(id);
      if (existing === undefined) return false;
      deadLetterStore.remove(id);
      journal.audit('notify.dead_letter_removed', {
        id, alertId: existing.base.alertId, channelId: existing.base.channelId, escalation: existing.base.escalation,
        replayCount: existing.replayCount ?? 0,
      });
      return true;
    },
  };
}
