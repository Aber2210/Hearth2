// Public notification service types (extracted from notify.ts in WU-062 to keep the service implementation in budget).

import type {
  AlertRecord, NotifyChannel, NotifyChannelKind, NotifyContact, NotifyDeadLetterView, NotifyDelivery, NotifyPolicy,
  NotifyPolicyHistoryEntry, NotifyWebhookKeyHistoryEntry, NotifyWebhookKeyInfo,
} from '@hearth/protocol';
import type { Journal } from './journal.ts';
import type { AddressLookup } from './webhookGuard.ts';

export interface NotifyMessage {
  at: string;
  alert: AlertRecord;
  channel: NotifyChannel;
  contact: NotifyContact | undefined;
  escalation: number;
  target: string | undefined;
}

export interface NotifyAttemptResult {
  delivered: boolean;
  detail?: string;
  /** HTTP status returned by the webhook endpoint for this attempt (WU-053). */
  responseStatus?: number;
  /** Bounded response body snippet returned by the webhook endpoint (WU-056). */
  responseBody?: string;
}

export type NotifyTransport = (message: NotifyMessage) => boolean | NotifyAttemptResult | Promise<boolean | NotifyAttemptResult>;
export type NotifyTransports = Partial<Record<NotifyChannelKind, NotifyTransport>>;

export interface NotifyOptions {
  journal: Journal;
  transports?: NotifyTransports;
  /** Injectable fetch for webhook tests; defaults to global fetch. */
  fetch?: typeof fetch;
  /** Allow webhook targets on loopback/private/reserved addresses (local development only; default false). */
  allowPrivateTargets?: boolean;
  /** Injectable DNS lookup for webhook SSRF checks (tests); defaults to node:dns/promises. */
  lookup?: AddressLookup;
  /** Optional HMAC-SHA256 secret; when set, webhook POSTs carry x-hearth-signature: sha256=<hex> over the raw body. */
  webhookSecret?: string | Buffer;
  /** Optional key identifier (1–64 of A-Za-z0-9._-) sent as x-hearth-key-id when a webhook secret is configured (WU-059). */
  webhookKeyId?: string;
  /** Optional webhook host allowlist: exact hosts or "*.example.com" (base domain and subdomains, case-insensitive). */
  webhookAllowedHosts?: readonly string[];
  /** Extra webhook delivery attempts after the first failure (0–5, default 0). */
  webhookRetries?: number;
  /** Base retry backoff in ms; attempt N waits base * 2^(N-1) (default 500, 0 disables waiting). */
  webhookRetryDelayMs?: number;
  /** Injectable sleep for webhook retry tests; defaults to setTimeout. */
  sleep?: (ms: number) => Promise<void>;
  /** Optional JSON file for persisting pending webhook retries across restarts (WU-053). */
  retryQueueFile?: string;
  /** Optional JSON file for exhausted webhook deliveries that can be replayed manually (WU-062). */
  deadLettersFile?: string;
  /** Maximum manual replays per dead letter (0–100, default 3; 0 disables manual replay; WU-070). */
  maxDeadLetterReplays?: number;
  /** Optional persisted runtime webhook signing key file (WU-066); when present it overrides webhookSecret/webhookKeyId. */
  webhookKeyFile?: string;
  /** Clock in ms for webhook signature timestamps (tests); defaults to Date.now. */
  now?: () => number;
  /** Nonce generator for webhook request signing (tests); defaults to 16 random bytes as hex. */
  webhookNonce?: () => string;
  /** When true, enabled webhook channels require a signing secret for policy updates and delivery (WU-054). */
  requireWebhookSignature?: boolean;
  /** When true, a webhook 2xx response must carry a JSON `{ ack: true, deliveryId }` matching the sent deliveryId (WU-084). */
  requireWebhookAck?: boolean;
}

export interface NotifyService {
  policy(): NotifyPolicy;
  /** Merge a partial policy, validate it, and persist via `notify.policy_updated`; throws when invalid. */
  updatePolicy(input: unknown): NotifyPolicy;
  /** Recent delivery records from the audit journal, oldest first; without the response snippet unless `receipts`. */
  deliveries(limit?: number, receipts?: boolean): NotifyDelivery[];
  /** Feed a changed alert record; initial notifications are dispatched (or suppressed for drills/quiet hours). */
  observe(record: AlertRecord, context: { drill: boolean; at: string }): void;
  /** Fire due escalation steps for unacknowledged open alerts; returns how many steps fired. */
  escalate(alerts: readonly AlertRecord[], atIso: string, drill: boolean): Promise<number>;
  /** Wait for all queued dispatches to finish. */
  flush(): Promise<void>;
  /** Recent valid notify.policy_updated audit entries, oldest first (newest last, limit 1–100). */
  policyHistory(limit?: number): NotifyPolicyHistoryEntry[];
  /** Metadata about the active webhook signing key (never the secret). */
  webhookKeyInfo(): NotifyWebhookKeyInfo;
  /** Rotate the active webhook signing key at runtime, persist it when configured, and audit metadata only. */
  setWebhookSecret(secret: string, keyId?: string): NotifyWebhookKeyInfo;
  /** Recent valid webhook key rotation audit entries, oldest first (newest last, limit 1–100). */
  webhookKeyHistory(limit?: number): NotifyWebhookKeyHistoryEntry[];
  /** Exhausted webhook deliveries available for manual replay (oldest first). */
  /** Channel kinds with a transport on this gateway; every other enabled kind fails with "未配置通道适配器". */
  availableChannels(): NotifyChannelKind[];
  /** Exhausted webhook deliveries available for manual replay (oldest first); without the response snippet unless `receipts`. */
  deadLetters(receipts?: boolean): NotifyDeadLetterView[];
  /** Replay one dead-lettered delivery under current policy/guard options; `options.auto` marks scheduled replays in the audit (WU-083); undefined when not found; blocked at the replay cap without consuming a replay. */
  replayDeadLetter(id: string, options?: { auto?: boolean; drill?: boolean }): Promise<boolean | undefined>;
  /** Remove one dead-lettered delivery without replaying it and audit the removal; false when not found. */
  removeDeadLetter(id: string): boolean;
}
