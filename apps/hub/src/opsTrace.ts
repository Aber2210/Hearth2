// Request tracing helpers for local observability (F13-04): safe trace ids and a bounded in-memory span log.

export interface RequestSpan {
  traceId: string;
  method: string;
  path: string;
  status: number;
  startedAt: string;
  durationMs: number;
}

export interface TraceStore {
  readonly maxEntries: number;
  record(span: RequestSpan): void;
  /** Oldest-to-newest slice of at most `limit` stored spans after skipping the newest `offset` matching `query` spans (copy). */
  list(limit: number, offset?: number, query?: string): RequestSpan[];
  /** Number of stored spans matching the trimmed case-insensitive keyword (blank counts all). */
  matched(query?: string): number;
  /** Total spans ever recorded by this store. */
  recorded(): number;
  /** Spans currently held in memory. */
  stored(): number;
}

export const DEFAULT_TRACE_LOG_ENTRIES = 200;
export const TRACE_ID_HEADER = 'x-hearth-trace-id';
const TRACE_ID_PATTERN = /^[A-Za-z0-9_-]{8,64}$/;

export function normalizeTraceLogEntries(maxEntries: number | undefined): number {
  return maxEntries !== undefined && Number.isFinite(maxEntries)
    ? Math.max(1, Math.min(10_000, Math.floor(maxEntries)))
    : DEFAULT_TRACE_LOG_ENTRIES;
}

/** Keep a caller-supplied trace id when it is safe, otherwise generate a new one. */
export function resolveTraceId(header: string | string[] | undefined, generate: () => string): string {
  const raw = Array.isArray(header) ? header[0] : header;
  if (typeof raw === 'string' && TRACE_ID_PATTERN.test(raw)) return raw;
  return generate();
}

const traceSearchText = (span: RequestSpan): string =>
  `${span.startedAt} ${span.method} ${span.path} ${span.status} ${span.durationMs} ${span.traceId}`.toLowerCase();

/** Whole trimmed keyword, case-insensitive substring match over span fields (blank matches all). */
export function traceSpanMatches(span: RequestSpan, query: string): boolean {
  const needle = query.trim().toLowerCase();
  return needle === '' || traceSearchText(span).includes(needle);
}

export function createTraceStore(maxEntries?: number): TraceStore {
  const cap = normalizeTraceLogEntries(maxEntries);
  const spans: RequestSpan[] = [];
  let total = 0;
  return {
    maxEntries: cap,
    record(span) {
      total += 1;
      spans.push(span);
      if (spans.length > cap) spans.splice(0, spans.length - cap);
    },
    list(limit, offset = 0, query = '') {
      const count = Number.isFinite(limit) ? Math.max(0, Math.floor(limit)) : 0;
      const skip = Number.isFinite(offset) ? Math.max(0, Math.floor(offset)) : 0;
      const filtered = (query ?? '').trim() === '' ? spans : spans.filter((span) => traceSpanMatches(span, query));
      const end = Math.max(0, filtered.length - skip);
      return filtered.slice(Math.max(0, end - count), end);
    },
    matched: (query = '') => ((query ?? '').trim() === '' ? spans.length : spans.filter((span) => traceSpanMatches(span, query)).length),
    recorded: () => total,
    stored: () => spans.length,
  };
}
