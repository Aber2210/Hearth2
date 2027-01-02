// F14-02 collector: one round per drill start; a loop wrap finishes the round and starts the next, and
// every finished round writes a drill.report audit line.
import type { AnomalyEvent, DrillReport } from '@hearth/protocol';
import { drillById, type Drill } from '@hearth/spec';
import { buildDrillReport, type RaisedAlert } from './drillReport.ts';
import { loadDrillReportHistory, writeDrillReportHistory } from './drillReportStore.ts';

interface Round {
  drill: Drill;
  startedAt: string;
  raised: RaisedAlert[];
  elapsedS: number;
}

/** Finished rounds kept in memory, newest first (WU-166). */
export const DRILL_REPORT_HISTORY_LIMIT = 20;

const copyReport = (report: DrillReport): DrillReport => ({
  ...report,
  falsePositiveTypes: [...report.falsePositiveTypes],
  alerts: report.alerts.map((alert) => ({ ...alert })),
});

export interface DrillReportTracker {
  /** Begin a round for the drill id just started; unknown ids stop collecting. */
  start(drillId: string): void;
  /** Keep the simulated time reached in the current round and record its raised anomaly events. */
  observe(events: readonly AnomalyEvent[], t: number): void;
  /** Finish the current round and start a fresh one for the same drill (loop wrap). */
  wrap(reason: string): DrillReport | null;
  /** Finish the current round, store its report and write drill.report. */
  finish(reason: string): DrillReport | null;
  /** Last finished report, or null before any round has ended. */
  latest(): DrillReport | null;
  /** Finished reports newest first, bounded to DRILL_REPORT_HISTORY_LIMIT copies. */
  history(): DrillReport[];
  /** Drop all finished reports (keeps an in-progress round), persist the empty history and return how many were cleared. */
  clear(): number;
  /** Drop one finished report by newest-first index (keeps an in-progress round), persist and return a copy, or null when out of range. */
  remove(index: number): DrillReport | null;
}

export function createDrillReportTracker(
  audit: (kind: string, data: Record<string, unknown>) => void,
  now: () => string,
  historyFile?: string,
): DrillReportTracker {
  let round: Round | undefined;
  const reports: DrillReport[] = [];
  if (historyFile !== undefined) {
    const loaded = loadDrillReportHistory(historyFile);
    if (loaded.status === 'ok') {
      reports.push(...loaded.reports.slice(0, DRILL_REPORT_HISTORY_LIMIT).map(copyReport));
      audit('drill.report_history_loaded', { reports: reports.length });
    } else if (loaded.status === 'corrupt') {
      audit('drill.report_history_corrupt', { reason: loaded.reason });
    }
  }
  const finish = (reason: string): DrillReport | null => {
    if (!round) return null;
    const current = round;
    round = undefined;
    const report = buildDrillReport({
      drill: current.drill,
      startedAt: current.startedAt,
      endedAt: now(),
      reason,
      elapsedS: current.elapsedS,
      raised: current.raised,
    });
    reports.unshift(report);
    if (reports.length > DRILL_REPORT_HISTORY_LIMIT) reports.length = DRILL_REPORT_HISTORY_LIMIT;
    audit('drill.report', report as unknown as Record<string, unknown>);
    if (historyFile !== undefined && !writeDrillReportHistory(historyFile, reports, report.endedAt)) {
      audit('drill.report_history_write_failed', { reports: reports.length });
    }
    return report;
  };
  return {
    start(drillId) {
      const drill = drillById(drillId);
      round = drill ? { drill, startedAt: now(), raised: [], elapsedS: 0 } : undefined;
    },
    observe(events, t) {
      if (!round) return;
      if (Number.isFinite(t) && t > round.elapsedS) round.elapsedS = t;
      for (const event of events) {
        if (event.phase === 'raised') round.raised.push({ type: event.type, t: event.t, severity: event.severity });
      }
    },
    wrap(reason) {
      const drill = round?.drill;
      const report = finish(reason);
      if (drill) round = { drill, startedAt: now(), raised: [], elapsedS: 0 };
      return report;
    },
    finish,
    latest: () => (reports[0] === undefined ? null : copyReport(reports[0])),
    history: () => reports.map(copyReport),
    clear() {
      const cleared = reports.length;
      reports.length = 0;
      if (historyFile !== undefined && !writeDrillReportHistory(historyFile, reports, now())) {
        audit('drill.report_history_write_failed', { reports: 0, op: 'clear' });
      }
      return cleared;
    },
    remove(index) {
      if (!Number.isInteger(index) || index < 0 || index >= reports.length) return null;
      const [removed] = reports.splice(index, 1);
      if (removed === undefined) return null;
      if (historyFile !== undefined && !writeDrillReportHistory(historyFile, reports, now())) {
        audit('drill.report_history_write_failed', { reports: reports.length, op: 'remove' });
      }
      return copyReport(removed);
    },
  };
}
