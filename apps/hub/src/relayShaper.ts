// Outbound relay shaping (WU-132): a continuous token bucket per receiving connection with a bounded FIFO
// queue and hysteresis backpressure signals; clock and scheduler are injectable for deterministic tests.

export interface RelayShapingOptions {
  /** Sustained egress bytes per second per receiving connection (default 64 KiB/s; clamped >= 1). */
  bytesPerSecond?: number;
  /** Token bucket burst capacity in bytes (default 16 KiB; clamped >= 1). */
  burstBytes?: number;
  /** Maximum queued bytes before overflow (default 256 KiB; clamped >= 1). */
  maxQueueBytes?: number;
  /** Maximum queued frames before overflow (default 512; clamped >= 1). */
  maxQueueFrames?: number;
  /** Queue bytes that pause the sender (default half of maxQueueBytes; clamped 1..maxQueueBytes). */
  pauseAtBytes?: number;
  /** Queue bytes that resume a paused sender (default half of pauseAtBytes; clamped 0..pauseAtBytes-1). */
  resumeAtBytes?: number;
  /** Clock in milliseconds (default Date.now). */
  now?: () => number;
  /** One-shot timer returning a cancel function (default setTimeout / clearTimeout). */
  schedule?: (callback: () => void, ms: number) => () => void;
}

export interface RelayShaperCallbacks {
  /** Deliver one frame of `bytes` bytes; called in FIFO order once enough tokens are available. */
  send(data: string, bytes: number): void;
  /** Called when a frame cannot be queued (queue byte/frame cap); the frame is not sent. */
  onOverflow?(bytes: number): void;
  /** Called once when queued bytes reach pauseAtBytes (sender should pause reading). */
  onPause?(): void;
  /** Called once when a paused queue drains to resumeAtBytes or is cleared. */
  onResume?(): void;
}

export interface RelayShaper {
  /** Send immediately if idle and tokens suffice, else queue; false when the bounded queue would overflow. */
  enqueue(data: string, bytes: number): boolean;
  readonly queuedFrames: number;
  readonly queuedBytes: number;
  readonly paused: boolean;
  /** Drop queued frames, cancel the pending timer and resume a paused sender. */
  clear(): void;
}

export const DEFAULT_RELAY_SHAPING_BYTES_PER_SECOND = 64 * 1024;
export const DEFAULT_RELAY_SHAPING_BURST_BYTES = 16 * 1024;
export const DEFAULT_RELAY_SHAPING_MAX_QUEUE_BYTES = 256 * 1024;
export const DEFAULT_RELAY_SHAPING_MAX_QUEUE_FRAMES = 512;

interface QueuedFrame {
  data: string;
  bytes: number;
}

const positiveInt = (raw: number | undefined, fallback: number): number =>
  raw !== undefined && Number.isFinite(raw) && raw > 0 ? Math.max(1, Math.floor(raw)) : fallback;

export function createRelayShaper(options: RelayShapingOptions, callbacks: RelayShaperCallbacks): RelayShaper {
  const bytesPerSecond = positiveInt(options.bytesPerSecond, DEFAULT_RELAY_SHAPING_BYTES_PER_SECOND);
  const burstBytes = positiveInt(options.burstBytes, DEFAULT_RELAY_SHAPING_BURST_BYTES);
  const maxQueueBytes = positiveInt(options.maxQueueBytes, DEFAULT_RELAY_SHAPING_MAX_QUEUE_BYTES);
  const maxQueueFrames = positiveInt(options.maxQueueFrames, DEFAULT_RELAY_SHAPING_MAX_QUEUE_FRAMES);
  const pauseAtBytes = options.pauseAtBytes !== undefined && Number.isFinite(options.pauseAtBytes) && options.pauseAtBytes > 0
    ? Math.min(maxQueueBytes, Math.max(1, Math.floor(options.pauseAtBytes)))
    : Math.max(1, Math.floor(maxQueueBytes / 2));
  const resumeRaw = options.resumeAtBytes !== undefined && Number.isFinite(options.resumeAtBytes) && options.resumeAtBytes >= 0
    ? Math.floor(options.resumeAtBytes)
    : Math.floor(pauseAtBytes / 2);
  const resumeAtBytes = Math.min(pauseAtBytes - 1, Math.max(0, resumeRaw));
  const now = options.now ?? Date.now;
  const schedule = options.schedule ?? ((callback: () => void, ms: number): (() => void) => {
    const timer = setTimeout(callback, ms);
    return () => clearTimeout(timer);
  });

  const queue: QueuedFrame[] = [];
  let queuedBytes = 0;
  let tokens = burstBytes;
  let lastRefillMs = now();
  let cancelTimer: (() => void) | undefined;
  let paused = false;

  const refill = (): void => {
    const at = now();
    if (Number.isFinite(at)) {
      const elapsed = Math.max(0, at - lastRefillMs);
      if (elapsed > 0) {
        tokens += (elapsed * bytesPerSecond) / 1000;
        lastRefillMs = at;
      }
    }
    const capacity = Math.max(burstBytes, queue[0]?.bytes ?? 0);
    tokens = Math.max(0, Math.min(capacity, tokens));
  };
  const updateBackpressure = (): void => {
    if (!paused && queuedBytes >= pauseAtBytes) {
      paused = true;
      callbacks.onPause?.();
    } else if (paused && queuedBytes <= resumeAtBytes) {
      paused = false;
      callbacks.onResume?.();
    }
  };
  const cancel = (): void => {
    if (cancelTimer === undefined) return;
    cancelTimer();
    cancelTimer = undefined;
  };
  const scheduleNext = (): void => {
    cancel();
    const head = queue[0];
    if (head === undefined) return;
    const need = Math.max(0, head.bytes - tokens);
    const waitMs = need <= 0 ? 1 : Math.max(1, Math.ceil((need * 1000) / bytesPerSecond));
    cancelTimer = schedule(() => {
      cancelTimer = undefined;
      pump();
    }, waitMs);
  };
  const pump = (): void => {
    refill();
    for (;;) {
      const head = queue[0];
      if (head === undefined) break;
      if (tokens + 1e-9 < head.bytes) break;
      queue.shift();
      queuedBytes -= head.bytes;
      tokens = Math.max(0, tokens - head.bytes);
      callbacks.send(head.data, head.bytes);
    }
    updateBackpressure();
    scheduleNext();
  };

  return {
    enqueue(data, bytes) {
      const cost = Number.isFinite(bytes) && bytes > 0 ? Math.ceil(bytes) : 0;
      refill();
      if (queue.length === 0 && cost <= tokens + 1e-9) {
        tokens = Math.max(0, tokens - cost);
        callbacks.send(data, cost);
        return true;
      }
      if (queue.length + 1 > maxQueueFrames || queuedBytes + cost > maxQueueBytes) {
        callbacks.onOverflow?.(cost);
        return false;
      }
      queue.push({ data, bytes: cost });
      queuedBytes += cost;
      updateBackpressure();
      scheduleNext();
      return true;
    },
    get queuedFrames() {
      return queue.length;
    },
    get queuedBytes() {
      return queuedBytes;
    },
    get paused() {
      return paused;
    },
    clear() {
      cancel();
      queue.length = 0;
      queuedBytes = 0;
      lastRefillMs = now();
      if (paused) {
        paused = false;
        callbacks.onResume?.();
      }
    },
  };
}
