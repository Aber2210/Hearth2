// F14-02: summarize one drill round into recall, false positives and simulated-time alert latency.
import type { AnomalyType, Severity } from '@hearth/fusion';
import { DrillReportSchema, type DrillReport } from '@hearth/protocol';
import type { Drill } from '@hearth/spec';

export interface RaisedAlert {
  type: AnomalyType;
  /** Simulated drill time of the raise. */
  t: number;
  severity: Severity;
}

export interface DrillReportInput {
  drill: Drill;
  startedAt: string;
  endedAt: string;
  reason: string;
  elapsedS: number;
  raised: readonly RaisedAlert[];
}

/** Build the validated report for one round; alerts are grouped by type and sorted by first raise. */
export function buildDrillReport(input: DrillReportInput): DrillReport {
  const expected = input.drill.expectAlert;
  const byType = new Map<AnomalyType, { type: AnomalyType; count: number; firstAtS: number; severity: Severity }>();
  for (const event of input.raised) {
    const current = byType.get(event.type);
    if (!current) {
      byType.set(event.type, { type: event.type, count: 1, firstAtS: event.t, severity: event.severity });
    } else {
      current.count += 1;
      if (event.t < current.firstAtS) current.firstAtS = event.t;
    }
  }
  const alerts = [...byType.values()].sort((a, b) => a.firstAtS - b.firstAtS || a.type.localeCompare(b.type));
  const expectedAlerts = expected === 'none' ? [] : alerts.filter((alert) => alert.type === expected);
  const falseAlerts = alerts.filter((alert) => alert.type !== expected);
  const expectedRaises = expectedAlerts.reduce((sum, alert) => sum + alert.count, 0);
  const falsePositives = falseAlerts.reduce((sum, alert) => sum + alert.count, 0);
  const recall = expected === 'none' ? null : expectedRaises > 0 ? 1 : 0;
  const latencyS = expected === 'none' ? null : expectedAlerts[0]?.firstAtS ?? null;
  const pass = expected === 'none' ? falsePositives === 0 : expectedRaises > 0 && falsePositives === 0;
  return DrillReportSchema.parse({
    drillId: input.drill.scenario.id,
    name: input.drill.scenario.name,
    mode: input.drill.scenario.mode,
    expectAlert: expected,
    startedAt: input.startedAt,
    endedAt: input.endedAt,
    reason: input.reason,
    durationS: input.drill.scenario.durationS,
    elapsedS: Math.max(0, Number.isFinite(input.elapsedS) ? input.elapsedS : 0),
    expectedRaises,
    falsePositives,
    falsePositiveTypes: [...new Set(falseAlerts.map((alert) => alert.type))].sort(),
    recall,
    latencyS,
    pass,
    alerts,
  });
}
