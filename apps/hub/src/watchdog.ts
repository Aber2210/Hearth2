// In-process watchdog (F13-01 / NFR-R1): measures event-loop lag and clock-tick silence, calls a bounded
// recovery hook once per stall episode and exposes its counters for diagnostics. Process-level supervision is
// outside this module: a crash needs an external service manager to restart the process.

export type WatchdogStallReason = 'event_loop_lag' | 'tick_stalled';

export interface WatchdogStall {
  reason: WatchdogStallReason;
  /** Delayed milliseconds for event-loop lag, or tick age for a starved clock. */
  elapsedMs: number;
  tickAgeMs?: number;
}

export interface WatchdogOptions {
  /** Elapsed delay above `checkEveryMs` (or tick silence) that counts as a stall; default 10_000 ms. */
  stallMs?: number;
  /** Liveness check period; default 1_000 ms. Recovery runs as soon as a delayed check is observed. */
  checkEveryMs?: number;
  /** Also flag a clock-driven tick that has not beaten for `stallMs` (when the hub clock is enabled). */
  watchTicks?: boolean;
  now?: () => number;
  /** Schedule periodic checks and return a cancel function; defaults to an unref'd setInterval. */
  schedule?: (fn: () => void, ms: number) => () => void;
  onStall: (stall: WatchdogStall) => void;
}

export interface WatchdogSnapshot {
  enabled: true;
  stallMs: number;
  checkEveryMs: number;
  lagMs: number;
  maxLagMs: number;
  stalled: boolean;
  recoveries: number;
  lastStallReason?: WatchdogStallReason;
  lastStallMs?: number;
  tickAgeMs?: number;
  checks: number;
}

export interface Watchdog {
  /** Called when the hub's clock step (or tick) ran. */
  beat(): void;
  /** Run one liveness check; exposed for deterministic tests. */
  check(): void;
  snapshot(): WatchdogSnapshot;
  stop(): void;
}

export const DEFAULT_WATCHDOG_STALL_MS = 10_000;
export const DEFAULT_WATCHDOG_CHECK_MS = 1_000;

const positiveInt = (value: number | undefined, fallback: number): number =>
  typeof value === 'number' && Number.isFinite(value) ? Math.max(1, Math.floor(value)) : fallback;

export function createWatchdog(options: WatchdogOptions): Watchdog {
  const stallMs = positiveInt(options.stallMs, DEFAULT_WATCHDOG_STALL_MS);
  const checkEveryMs = positiveInt(options.checkEveryMs, DEFAULT_WATCHDOG_CHECK_MS);
  const watchTicks = options.watchTicks === true;
  const now = options.now ?? (() => Date.now());
  let lastCheck = now();
  let lastBeat = lastCheck;
  let lagMs = 0;
  let maxLagMs = 0;
  let stalled = false;
  let recoveries = 0;
  let checks = 0;
  let lastStallReason: WatchdogStallReason | undefined;
  let lastStallMs: number | undefined;
  let stopped = false;

  const snapshot = (): WatchdogSnapshot => ({
    enabled: true,
    stallMs,
    checkEveryMs,
    lagMs,
    maxLagMs,
    stalled,
    recoveries,
    checks,
    ...(lastStallReason === undefined ? {} : { lastStallReason }),
    ...(lastStallMs === undefined ? {} : { lastStallMs }),
    ...(watchTicks ? { tickAgeMs: Math.max(0, Math.round(now() - lastBeat)) } : {}),
  });

  const check = (): void => {
    if (stopped) return;
    const at = now();
    const elapsed = Math.max(0, at - lastCheck);
    lastCheck = at;
    checks += 1;
    lagMs = Math.max(0, Math.round(elapsed - checkEveryMs));
    maxLagMs = Math.max(maxLagMs, lagMs);
    const tickAgeMs = Math.max(0, at - lastBeat);
    let reason: WatchdogStallReason | undefined;
    let detected = 0;
    if (elapsed - checkEveryMs > stallMs) {
      reason = 'event_loop_lag';
      detected = lagMs;
    } else if (watchTicks && tickAgeMs > stallMs) {
      reason = 'tick_stalled';
      detected = Math.round(tickAgeMs);
    }
    if (reason !== undefined) {
      if (!stalled) {
        stalled = true;
        recoveries += 1;
        lastStallReason = reason;
        lastStallMs = detected;
        options.onStall({ reason, elapsedMs: detected, ...(watchTicks ? { tickAgeMs: Math.round(tickAgeMs) } : {}) });
      }
    } else if (stalled && elapsed <= checkEveryMs * 2) {
      stalled = false;
    }
  };

  const cancel = options.schedule !== undefined
    ? options.schedule(check, checkEveryMs)
    : (() => {
      const timer = setInterval(check, checkEveryMs);
      timer.unref?.();
      return () => clearInterval(timer);
    })();

  return {
    beat() {
      lastBeat = now();
    },
    check,
    snapshot,
    stop() {
      stopped = true;
      cancel();
    },
  };
}
