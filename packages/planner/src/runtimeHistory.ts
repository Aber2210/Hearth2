// Bounded history of runtime advisories (WU-150): remembers raised and cleared degradation cycles without
// touching the planner's active advice, and keeps its own copies so callers cannot mutate runtime state.
import {
  RUNTIME_HISTORY_LIMIT, type RuntimeAdvisory, type RuntimeAdvisoryHistory, type RuntimeSuggestion,
} from './runtimeSnapshot.ts';

const copySuggestion = (suggestion: RuntimeSuggestion): RuntimeSuggestion => ({
  ...suggestion,
  ...(suggestion.pos === undefined ? {} : { pos: [suggestion.pos[0], suggestion.pos[1]] as [number, number] }),
});

const copyEntry = (entry: RuntimeAdvisoryHistory): RuntimeAdvisoryHistory => ({
  ...entry,
  suggestions: entry.suggestions.map(copySuggestion),
});

export interface RuntimeHistoryLog {
  /** Record a freshly raised advisory at the head of the history. */
  raised(advisory: RuntimeAdvisory, zoneId: string, zoneName: string, t: number): void;
  /** Mark the open history entry of a zone as cleared. */
  cleared(id: string, zoneId: string, clearedAt: number, clearedQuality: number): void;
  /** Copies of all known cycles, newest first. */
  entries(): RuntimeAdvisoryHistory[];
  /** Replace the log from a restored snapshot (undefined clears it). */
  replace(entries: readonly RuntimeAdvisoryHistory[] | undefined): void;
  /** Remove one cycle by newest-first index and return its copy, or null when out of range (WU-192). */
  remove(index: number): RuntimeAdvisoryHistory | null;
  clear(): void;
}

export function createRuntimeHistoryLog(limit = RUNTIME_HISTORY_LIMIT): RuntimeHistoryLog {
  let entries: RuntimeAdvisoryHistory[] = [];
  return {
    raised(advisory, zoneId, zoneName, t) {
      entries.unshift(copyEntry({
        id: advisory.id, type: 'zone-degraded', zoneId, zoneName, raisedAt: t,
        baseline: advisory.baseline, quality: advisory.quality, dropRatio: advisory.dropRatio,
        reports: advisory.reports, suggestions: advisory.suggestions.map(copySuggestion),
      }));
      if (entries.length > limit) entries.length = limit;
    },
    cleared(id, zoneId, clearedAt, clearedQuality) {
      const open = entries.find((entry) => entry.id === id && entry.zoneId === zoneId && entry.clearedAt === undefined);
      if (!open) return;
      open.clearedAt = clearedAt;
      open.clearedQuality = clearedQuality;
    },
    entries() {
      return entries.map(copyEntry);
    },
    replace(next) {
      entries = (next ?? []).map(copyEntry);
    },
    remove(index) {
      if (!Number.isInteger(index) || index < 0 || index >= entries.length) return null;
      const [removed] = entries.splice(index, 1);
      return removed === undefined ? null : copyEntry(removed);
    },
    clear() {
      entries = [];
    },
  };
}
