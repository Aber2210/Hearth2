// Options accepted by createHub (split out so server.ts stays within the source line budget).
import type { Plan, RetentionPolicyValue, Scene } from '@hearth/spec';
import type { SmartDeviceConfig, SmartRule } from '@hearth/protocol';
import type { AccountConfig } from './auth.ts';
import type { NotifyTransports } from './notify.ts';
import type { RateLimitOptions } from './rateLimit.ts';
import type { PrivacySwitch } from './privacySwitch.ts';
import type { RuntimeThresholdsPatch } from './runtimeConfig.ts';

export interface HubOptions {
  scene: Scene;
  plan: Plan;
  /** Where the journal is kept. */
  dataDir: string;
  /** Viewers must present this in their hello. Unset: anyone who can reach the hub may watch (development only). */
  token?: string;
  /** Port; 0 picks a free one. */
  port?: number;
  /** Interface: defaults to loopback (127.0.0.1) unless explicitly set; external listen requires host/--host. */
  host?: string;
  /** A state message every this many steps of 0.1 s. */
  stateEverySteps?: number;
  /** Physical privacy switch latch (F12-06); pressing it silences monitoring without the network. */
  privacySwitch?: PrivacySwitch;
  /** In-process watchdog thresholds (F13-01); default 10 s stall / 1 s checks; `false` disables it. */
  watchdog?: { stallMs?: number; checkEveryMs?: number } | false;
  /** Keep stepping in real time. Off: call `tick`. */
  clock?: boolean;
  /** Serve the built web app from here when there is one. */
  webDir?: string;
  /** Enable HTTPS/WSS with the given PEM certificate and key (NFR-S2 / F12-02). */
  tls?: { cert: string | Buffer; key: string | Buffer; passphrase?: string };
  /** Initial retention policy before any persisted audit override (F12-07). */
  retention?: Partial<RetentionPolicyValue>;
  /** Injectable ISO clock for consent/retention expiry tests. */
  now?: () => string;
  /** Multi-account credentials with roles and optional TOTP secrets (F12-03); mutually exclusive with token. */
  accounts?: readonly AccountConfig[];
  /** TOTP session lifetime and login failure lockout (F12-03); defaults 8 h / 5 failures / 5 min / 5 min. */
  auth?: { sessionTtlMs?: number; maxFailures?: number; failureWindowMs?: number; lockoutMs?: number };
  /** 32-byte key (hex or base64url) encrypting TOTP secrets in credentials.json (F12-03). */
  credentialsKey?: string;
  /** Previous 32-byte keys (hex or base64url) used only to decrypt existing TOTP secrets at startup. */
  credentialsOldKeys?: readonly (string | Buffer)[];
  /** Outbound relay tunnel for end-to-end encrypted remote viewing (F12-02). */
  relay?: { url: string; channel: string; key?: string; reconnectMs?: number; handshakeMemory?: number };
  /** How often to enforce retention automatically, in ms; default 1 hour, 0 disables the timer. */
  purgeEveryMs?: number;
  /** Interval (ms) for re-checking consent expiry without new ledger writes; default 60 000, 0 disables (WU-285). */
  consentCheckEveryMs?: number;
  /** Optional replay log size cap in bytes (WU-060; default 64 MiB, 0 disables). */
  replayMaxBytes?: number;
  /** Optional shared secret signing replay rewrite anchors with HMAC-SHA256 (WU-116); empty disables. */
  replayAnchorKey?: string;
  /** Optional PKCS8 PEM Ed25519 private key signing replay anchors (WU-140; exclusive with replayAnchorKey). */
  replayAnchorPrivateKey?: string;
  /** HMAC key that signed replay anchors before a rotation; anchors it signed stay verifiable (WU-278). */
  replayPreviousAnchorKey?: string;
  /** PKCS8 PEM Ed25519 private key that signed replay anchors before a rotation; only its public half is kept (WU-278). */
  replayPreviousAnchorPrivateKey?: string;
  /** Non-sliding previous-key grace TTL in ms before any current-key cutover anchor exists (WU-285; default 24 h). */
  replayPreviousAnchorKeyTtlMs?: number;
  /** Optional max age in ms of the active replay.jsonl before new runs roll it into replay-archive-*.jsonl (WU-127; default 0 disables). */
  replayArchiveMaxAgeMs?: number;
  /** Write rolled replay archive segments as gzip .jsonl.gz (WU-130; default false keeps plain .jsonl). */
  replayArchiveCompress?: boolean;
  /** Keep at most this many newest archive segments, pruning older ones with a `prune` anchor (WU-136; default 0 disables). */
  replayArchiveRetainCount?: number;
  /** Prune archives whose archive anchor is at least this many ms old (WU-137; default 0 disables). */
  replayArchiveRetainAgeMs?: number;
  /** Evict oldest archives while their total bytes exceed this cap, keeping the newest (WU-137; default 0 disables). */
  replayArchiveRetainMaxBytes?: number;
  /** Runtime adaptation threshold overrides (WU-134); omitted fields keep the planner defaults. */
  runtimeThresholds?: RuntimeThresholdsPatch;
  /** Persist learned runtime adaptation baselines and open advisories across restarts (WU-135; default false). */
  persistRuntimeAdaptation?: boolean;
  /** API request rate limit per source IP (WU-072); defaults 600 requests / 60 s; `false` disables. */
  rateLimit?: RateLimitOptions | false;
  /** API login (`POST /api/session`) rate limit per source IP (WU-097); defaults 30 / 60 s; `false` disables. */
  loginRateLimit?: RateLimitOptions | false;
  /** Authenticated API request rate limit per account id (WU-097); defaults 300 / 60 s; `false` disables. */
  accountRateLimit?: RateLimitOptions | false;
  /** Authenticated account write-action rate limit after RBAC allows it (WU-101); defaults 120 / 60 s; `false` disables. */
  writeRateLimit?: RateLimitOptions | false;
  /** Per-connection WebSocket inbound message limit (WU-073); defaults 120 messages / 10 s; `false` disables. */
  wsRateLimit?: { maxMessages?: number; windowMs?: number } | false;
  /** Alert notification transports and escalation timer (F7-02/03); `tickMs: 0` disables the timer. */
  notifications?: {
    transports?: NotifyTransports; tickMs?: number; fetch?: typeof fetch; allowPrivateTargets?: boolean;
    webhookSecret?: string | Buffer; webhookKeyId?: string; webhookAllowedHosts?: readonly string[];
    webhookRetries?: number; webhookRetryDelayMs?: number; requireWebhookSignature?: boolean;
    maxDeadLetterReplays?: number;
    /** Require a matching JSON receiver ack for webhook 2xx responses (WU-084; default false). */
    requireWebhookAck?: boolean;
    /** How often (ms) to auto-replay due dead letters (WU-083; default/0 disables; min 50 ms). */
    autoReplayIntervalMs?: number;
  };
  /** Smart-home linkage rules and simulated actuator devices (F15-01, WU-152); omitted disables rules. */
  smartHome?: HubSmartHomeOptions;
}

/** Devices, rules and drill policy for the built-in virtual smart-home driver (F15-01, WU-152). */
export interface HubSmartHomeOptions {
  devices?: readonly SmartDeviceConfig[];
  rules?: readonly SmartRule[];
  /** Fire rules for alerts raised while a drill runs (simulated actuators only; default false). */
  allowDuringDrills?: boolean;
  /** Persist device states, effective rules and recent executions to the data directory (default true; WU-154). */
  persist?: boolean;
}
