// Relay option, status and counter types plus default limits (F12-02). Split out of relay.ts so the
// implementation stays within the 500-line source budget; relay.ts re-exports everything declared here.

import type { RelayShapingOptions } from './relayShaper.ts';

/** Close code used when a relay connection exceeds its inbound frame limit (WU-076). */
export const RELAY_CLOSE_RATE_LIMITED = 4429;
/** Default global connection cap across all channels (WU-095; `false` disables). */
export const DEFAULT_RELAY_MAX_CONNECTIONS = 64;
/** Default global channel cap (WU-095; `false` disables). */
export const DEFAULT_RELAY_MAX_CHANNELS = 32;
/** Default all-connections inbound frame quota per window (WU-095; `false` disables). */
export const DEFAULT_RELAY_GLOBAL_RATE_LIMIT_MAX = 6000;
/** Default per-channel inbound frame quota per window (WU-099; `false` disables). */
export const DEFAULT_RELAY_CHANNEL_RATE_LIMIT_MAX = 3000;
/** Default single inbound frame byte limit (WU-100; 256 KiB; `false` leaves the ws default). */
export const DEFAULT_RELAY_MAX_FRAME_BYTES = 256 * 1024;
/** Default per-connection inbound bytes per window (WU-100; 8 MiB / 60 s). */
export const DEFAULT_RELAY_RATE_LIMIT_MAX_BYTES = 8 * 1024 * 1024;
/** Default per-channel inbound bytes per window (WU-100; 32 MiB / 60 s). */
export const DEFAULT_RELAY_CHANNEL_RATE_LIMIT_MAX_BYTES = 32 * 1024 * 1024;
/** Default all-connections inbound bytes per window (WU-100; 64 MiB / 60 s). */
export const DEFAULT_RELAY_GLOBAL_RATE_LIMIT_MAX_BYTES = 64 * 1024 * 1024;
/** Default per-connection outbound (egress) frames per window (WU-121; 600 frames / 60 s). */
export const DEFAULT_RELAY_EGRESS_LIMIT_MAX = 600;
/** Default per-connection outbound (egress) bytes per window (WU-121; 8 MiB / 60 s). */
export const DEFAULT_RELAY_EGRESS_LIMIT_MAX_BYTES = 8 * 1024 * 1024;
/** Default per-channel outbound (egress) frames per window (WU-123; 3000 frames / 60 s). */
export const DEFAULT_RELAY_CHANNEL_EGRESS_LIMIT_MAX = 3000;
/** Default per-channel outbound (egress) bytes per window (WU-123; 32 MiB / 60 s). */
export const DEFAULT_RELAY_CHANNEL_EGRESS_LIMIT_MAX_BYTES = 32 * 1024 * 1024;
/** Default all-connections outbound (egress) frames per window (WU-123; 6000 frames / 60 s). */
export const DEFAULT_RELAY_GLOBAL_EGRESS_LIMIT_MAX = 6000;
/** Default all-connections outbound (egress) bytes per window (WU-123; 64 MiB / 60 s). */
export const DEFAULT_RELAY_GLOBAL_EGRESS_LIMIT_MAX_BYTES = 64 * 1024 * 1024;
/** Default per-account inbound frames per window (WU-141; 1200 frames / 60 s). */
export const DEFAULT_RELAY_ACCOUNT_RATE_LIMIT_MAX = 1200;
/** Default per-account inbound bytes per window (WU-141; 16 MiB / 60 s). */
export const DEFAULT_RELAY_ACCOUNT_RATE_LIMIT_MAX_BYTES = 16 * 1024 * 1024;
/** Default per-account outbound (egress) frames per window (WU-141; 2400 frames / 60 s). */
export const DEFAULT_RELAY_ACCOUNT_EGRESS_LIMIT_MAX = 2400;
/** Default per-account outbound (egress) bytes per window (WU-141; 32 MiB / 60 s). */
export const DEFAULT_RELAY_ACCOUNT_EGRESS_LIMIT_MAX_BYTES = 32 * 1024 * 1024;
/** Default per-role (hub or viewer) inbound frames per window (WU-141; 3600 frames / 60 s). */
export const DEFAULT_RELAY_ROLE_RATE_LIMIT_MAX = 3600;
/** Default per-role inbound bytes per window (WU-141; 48 MiB / 60 s). */
export const DEFAULT_RELAY_ROLE_RATE_LIMIT_MAX_BYTES = 48 * 1024 * 1024;
/** Default per-role (target hub or viewer) outbound (egress) frames per window (WU-141; 3600 frames / 60 s). */
export const DEFAULT_RELAY_ROLE_EGRESS_LIMIT_MAX = 3600;
/** Default per-role outbound (egress) bytes per window (WU-141; 48 MiB / 60 s). */
export const DEFAULT_RELAY_ROLE_EGRESS_LIMIT_MAX_BYTES = 48 * 1024 * 1024;

export interface RelayRateLimitOptions {
  /** Maximum inbound frames per fixed window (default depends on scope; clamped to >= 1). */
  maxMessages?: number;
  /** Maximum inbound bytes per fixed window (default depends on scope; clamped to >= 1). */
  maxBytes?: number;
  /** Fixed window length in ms (default 60,000; clamped to >= 1000). */
  windowMs?: number;
}

/** Token-bound relay account (WU-141); tokens are presented in the existing `key` query parameter. */
export interface RelayAccount {
  /** Opaque account id (1–64 chars of [A-Za-z0-9_-]); never logged or returned by `/status`. */
  id: string;
  /** Role this account may connect as; a token is accepted only for its role. */
  role: 'hub' | 'viewer';
  /** Non-empty bearer token, unique across all accounts (compared with timingSafeEqual). */
  token: string;
}

export interface RelayOptions {
  /** 0 picks a free port. */
  port?: number;
  /** Defaults to this machine alone. */
  host?: string;
  /** Optional shared key both hub and viewer must present (relay-level gating, not viewer auth). */
  key?: string;
  /** Role-scoped preshared key for hub connections (WU-117); overrides `key` for hubs, falls back to it when omitted. */
  hubKey?: string;
  /** Role-scoped preshared key for viewer connections (WU-117); overrides `key` for viewers, falls back to it when omitted. */
  viewerKey?: string;
  /** Token-bound accounts (WU-141); a matching account token in `key` binds the connection to that account. Roles with accounts require a token or their role key. */
  accounts?: readonly RelayAccount[];
  /** Observability hook for every forwarded frame; still opaque, nothing is decrypted. */
  onForward?: (from: 'hub' | 'viewer', data: string) => void;
  /** Per-connection inbound frame limit (WU-076); defaults 600 frames / 60 s; `false` disables. */
  rateLimit?: RelayRateLimitOptions | false;
  /** Global WebSocket connection cap across all channels; default 64 (clamped >= 1); `false` disables. */
  maxConnections?: number | false;
  /** Global channel cap; default 32 (clamped >= 1); `false` disables. */
  maxChannels?: number | false;
  /** All-connections inbound frame quota per fixed window (default 6000 frames / 60 s); `false` disables. */
  globalRateLimit?: RelayRateLimitOptions | false;
  /** Per-channel inbound frame/byte quota shared by hub and viewer per fixed window (default 3000 / 32 MiB per 60 s); `false` disables. */
  channelRateLimit?: RelayRateLimitOptions | false;
  /** Per-role (hub or viewer) inbound frame/byte quota across all connections of that role (WU-141; default 3600 / 48 MiB per 60 s); `false` disables. */
  roleRateLimit?: RelayRateLimitOptions | false;
  /** Per-account inbound frame/byte quota shared across all connections of one account (WU-141; default 1200 / 16 MiB per 60 s); `false` disables. */
  accountRateLimit?: RelayRateLimitOptions | false;
  /** Per-receiving-connection outbound (egress) frame/byte quota per fixed window (WU-121; default 600 / 8 MiB per 60 s); `false` disables. */
  egressLimit?: RelayRateLimitOptions | false;
  /** Per-channel outbound frame/byte quota shared by hub and viewer per fixed window (WU-123; default 3000 / 32 MiB per 60 s); `false` disables. */
  channelEgressLimit?: RelayRateLimitOptions | false;
  /** All-connections outbound frame/byte quota per fixed window (WU-123; default 6000 / 64 MiB per 60 s); `false` disables. */
  globalEgressLimit?: RelayRateLimitOptions | false;
  /** Per-role (target hub or viewer) outbound frame/byte quota delivered to that role (WU-141; default 3600 / 48 MiB per 60 s); `false` disables. */
  roleEgressLimit?: RelayRateLimitOptions | false;
  /** Per-account outbound frame/byte quota delivered to that account's connections (WU-141; default 2400 / 32 MiB per 60 s); `false` disables. */
  accountEgressLimit?: RelayRateLimitOptions | false;
  /** Single inbound frame byte limit (default 256 KiB, clamped >= 1); `false` leaves the ws default payload limit. */
  maxFrameBytes?: number | false;
  /** Optional per-receiving-connection token-bucket egress shaping with bounded FIFO queue and sender backpressure (WU-132); default off. */
  egressShaping?: RelayShapingOptions | false;
  /** Observability hook fired when a connection is closed for exceeding the frame limit. */
  onRateLimited?: (role: 'hub' | 'viewer', channel: string) => void;
}

export interface RelayStatus {
  channel: string;
  hub: boolean;
  viewer: boolean;
}

/** Relay counters (WU-117 onward): counts only, never channel names, account ids, keys/tokens or payloads. */
export interface RelayStats {
  /** Open WebSocket connections (hub + viewer). */
  connections: number;
  /** Channels currently tracked (including empty/closed pairs not yet cleaned). */
  channels: number;
  hubConnections: number;
  viewerConnections: number;
  /** Open connections bound to a relay account token (WU-141). */
  accountConnections: number;
  /** Rejected upgrades: wrong/missing key (401). */
  rejectedAuth: number;
  /** Rejected upgrades: bad path, channel or role (404/400). */
  rejectedProtocol: number;
  /** Rejected upgrades: connection or channel cap (503). */
  rejectedLimit: number;
  /** Inbound frames dropped by per-connection/channel/global quotas (4429 close). */
  rateLimitedFrames: number;
  /** Inbound frames/bytes denied by per-role quotas (WU-141; also counted in rateLimitedFrames). */
  roleLimitedFrames: number;
  roleLimitedBytes: number;
  /** Inbound frames/bytes denied by per-account quotas (WU-141; also counted in rateLimitedFrames). */
  accountLimitedFrames: number;
  accountLimitedBytes: number;
  /** Outbound frames denied by a receiving connection's egress quota (not forwarded; target closed 4429). */
  egressLimitedFrames: number;
  /** Outbound payload bytes denied by a receiving connection's egress quota. */
  egressLimitedBytes: number;
  /** Outbound frames/bytes denied by per-role egress quotas (WU-141; also counted in egressLimitedFrames/Bytes). */
  roleEgressLimitedFrames: number;
  roleEgressLimitedBytes: number;
  /** Outbound frames/bytes denied by per-account egress quotas (WU-141; also counted in egressLimitedFrames/Bytes). */
  accountEgressLimitedFrames: number;
  accountEgressLimitedBytes: number;
  /** Outbound frames/bytes refused by the egress shaping queue (target closed 4429). */
  shapingOverflowFrames: number;
  shapingOverflowBytes: number;
  /** Times a sender socket was paused by shaping backpressure (WU-132). */
  shapingPauseCount: number;
  /** Frames forwarded to an open peer. */
  forwardedFrames: number;
  forwardedBytes: number;
}
