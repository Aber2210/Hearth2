// The alert ledger (F7-04, F7-05): one record per rule and person, from raised to closed, with the duplicates
// the fusion layer cannot always avoid kept but not pushed.

import type { AnomalyEvent } from '@hearth/fusion';
import type { AlertRecord, AlertSnapshot, Snapshot, VitalTrendSeries } from '@hearth/protocol';

export interface AlertLogOptions {
  /** An alert that comes back within this long of clearing is the same alert again, not a new one. */
  cooldownS?: number;
  /** Two alerts of one kind raised this close in time and this close together in the home are one person
   * seen twice. */
  duplicateWindowS?: number;
  duplicateRadiusM?: number;
  /** How many closed alerts are kept. */
  history?: number;
  /** Scene snapshot and vital trend provider for raised/escalated alerts (F7-06, WU-285). */
  contextFor?: (record: AlertRecord) => { snapshot: AlertSnapshot; vitalTrend: VitalTrendSeries[] };
}

export interface AlertLog {
  /** Fold in what the engine said; returns every record that changed, in order. */
  apply(events: readonly AnomalyEvent[]): AlertRecord[];
  acknowledge(id: string, at: number, by: string, note?: string): AlertRecord | undefined;
  /** Close everything still open, as when the watch is stopped: returns what was closed. */
  endOpen(at: number, reason: string): AlertRecord[];
  /** Take back records read from the journal after a restart. */
  restore(records: readonly AlertRecord[]): void;
  /** Open and acknowledged first (gravest and oldest first), then the most recently closed. */
  list(): AlertRecord[];
  get(id: string): AlertRecord | undefined;
}

const rank: Record<AlertRecord['severity'], number> = { critical: 0, severe: 1, warning: 2, info: 3 };

export function createAlertLog(options: AlertLogOptions = {}): AlertLog {
  const cooldownS = options.cooldownS ?? 30;
  const windowS = options.duplicateWindowS ?? 3;
  const radiusM = options.duplicateRadiusM ?? 1.5;
  const keep = options.history ?? 200;
  const active = new Map<string, AlertRecord>();
  let closed: AlertRecord[] = [];
  /** Alerts set aside as duplicates, with their later escalations and clearings. */
  const suppressed = new Set<string>();

  const put = (record: AlertRecord): void => {
    if (record.status === 'closed') {
      active.delete(record.id);
      closed.push(record);
      if (closed.length > keep) closed = closed.slice(closed.length - keep);
    } else {
      active.set(record.id, record);
    }
  };
  const near = (a: [number, number] | undefined, b: [number, number] | undefined): boolean =>
    a !== undefined && b !== undefined && Math.hypot(a[0] - b[0], a[1] - b[1]) <= radiusM;
  const fromEvent = (e: AnomalyEvent): Omit<AlertRecord, 'status' | 'recurrences' | 'suppressed'> => ({
    id: e.id, type: e.type, severity: e.severity, raisedAt: e.t, trackId: e.trackId, pos: e.pos, roomId: e.roomId,
    residentId: e.residentId, message: e.message, evidence: e.evidence, modalities: e.modalities,
    // The advice of the event that shaped the record (F7-06); a cleared event carries none, so the card drops it.
    advice: e.advice,
  });
  const fresh = { acknowledgedAt: undefined, acknowledgedBy: undefined, note: undefined, escalatedAt: undefined };

  return {
    apply(events) {
      const changed: AlertRecord[] = [];
      for (const e of events) {
        if (suppressed.has(e.id)) {
          // A muted twin stays muted, escalation included (F7-05); only its own end releases the id.
          if (e.phase === 'cleared') suppressed.delete(e.id);
          continue;
        }
        let record = active.get(e.id);
        if (e.phase === 'raised') {
          if (record) {
            record = { ...record, recurrences: record.recurrences + 1, raisedAt: e.t, message: e.message, evidence: e.evidence, advice: e.advice };
          } else {
            const again = closed.find((r) => r.id === e.id && e.t - (r.clearedAt ?? 0) <= cooldownS);
            if (again) {
              closed = closed.filter((r) => r !== again);
              record = { ...again, ...fresh, status: 'open', recurrences: again.recurrences + 1, raisedAt: e.t, severity: e.severity, message: e.message, evidence: e.evidence, advice: e.advice };
            } else {
              const twin = [...active.values()].some((r) => r.type === e.type && Math.abs(r.raisedAt - e.t) <= windowS && near(r.pos, e.pos));
              record = { ...fromEvent(e), status: 'open', recurrences: 0, suppressed: twin };
              if (twin) {
                suppressed.add(e.id);
                record = { ...record, status: 'closed', clearedAt: e.t };
              }
            }
          }
        } else if (e.phase === 'escalated') {
          // Raised while nobody was watching, or on a track that came back: it is an alert all the same.
          record = { ...(record ?? { ...fromEvent(e), status: 'open', recurrences: 0, suppressed: false }), severity: 'critical', escalatedAt: e.t, message: e.message, evidence: e.evidence, advice: e.advice };
        } else {
          if (!record) continue;
          record = { ...record, status: 'closed', clearedAt: e.t, message: e.message, evidence: e.evidence, advice: e.advice };
        }
        if (e.phase !== 'cleared' && options.contextFor !== undefined) {
          const ctx = options.contextFor(record);
          record = { ...record, snapshot: ctx.snapshot, vitalTrend: ctx.vitalTrend };
        }
        put(record);
        changed.push(record);
      }
      return changed;
    },
    acknowledge(id, at, by, note) {
      const record = active.get(id);
      if (!record) return undefined;
      const next: AlertRecord = { ...record, status: 'acknowledged', acknowledgedAt: at, acknowledgedBy: by, note };
      put(next);
      return next;
    },
    endOpen(at, reason) {
      const closedNow = [...active.values()].map((r): AlertRecord => ({ ...r, status: 'closed', clearedAt: at, message: `${r.message}（${reason}）` }));
      for (const record of closedNow) put(record);
      return closedNow;
    },
    restore(records) {
      for (const record of records) put(record);
    },
    list() {
      const open = [...active.values()].sort((a, b) => rank[a.severity] - rank[b.severity] || a.raisedAt - b.raisedAt);
      return [...open, ...closed.slice().reverse()];
    },
    get(id) {
      return active.get(id) ?? closed.find((r) => r.id === id);
    },
  };
}

interface VitalPoint { t: number; rr?: number; hr?: number }

/** Alert log wired to a bounded per-track vital ring buffer and current track positions (F7-06, WU-285). */
export function createHubAlertContext(nowIso: () => string): {
  alerts: AlertLog;
  sample<T extends Snapshot['tracks']>(t: number, tracks: T): T;
  ingest(events: readonly AnomalyEvent[]): readonly AnomalyEvent[];
} {
  const maxPoints = 60;
  const windowS = 600;
  const history = new Map<number, VitalPoint[]>();
  let latestTracks: Snapshot['tracks'] = [];
  let lastT = 0;

  const sample = <T extends Snapshot['tracks']>(t: number, tracks: T): T => {
    lastT = t;
    latestTracks = tracks.map((tr) => ({ ...tr, pos: [tr.pos[0], tr.pos[1]] }));
    for (const tr of tracks) {
      const rr = tr.rrBpm !== undefined && Number.isFinite(tr.rrBpm) ? tr.rrBpm : undefined;
      const hr = tr.hrBpm !== undefined && Number.isFinite(tr.hrBpm) ? tr.hrBpm : undefined;
      const buf = (history.get(tr.id) ?? []).filter((entry) => t - entry.t <= windowS);
      const point: VitalPoint = { t, ...(rr === undefined ? {} : { rr }), ...(hr === undefined ? {} : { hr }) };
      const last = buf.at(-1);
      if (last !== undefined && last.t === t) buf[buf.length - 1] = point;
      else buf.push(point);
      history.set(tr.id, buf.slice(-maxPoints));
    }
    return tracks;
  };

  const contextFor = (record: AlertRecord): { snapshot: AlertSnapshot; vitalTrend: VitalTrendSeries[] } => {
    const snapshot = {
      takenAt: nowIso(),
      t: lastT,
      tracks: latestTracks.slice(0, 16).map((tr) => ({
        trackId: tr.id,
        ...(tr.roomId === undefined ? {} : { roomId: tr.roomId }),
        x: tr.pos[0], y: tr.pos[1], posture: tr.posture, inBed: tr.inBed,
      })),
    };
    const vitalTrend: VitalTrendSeries[] = [];
    const buf = record.trackId === undefined ? [] : (history.get(record.trackId) ?? []);
    const rrPoints = buf.filter((p) => p.rr !== undefined).map((p) => ({ t: p.t, value: p.rr as number }));
    const hrPoints = buf.filter((p) => p.hr !== undefined).map((p) => ({ t: p.t, value: p.hr as number }));
    if (rrPoints.length > 0) vitalTrend.push({ metric: 'rrBpm', points: rrPoints.slice(-maxPoints) });
    if (hrPoints.length > 0) vitalTrend.push({ metric: 'hrBpm', points: hrPoints.slice(-maxPoints) });
    return { snapshot, vitalTrend };
  };

  return {
    alerts: createAlertLog({ contextFor }),
    sample,
    ingest(events) {
      sample(lastT, latestTracks);
      return events;
    },
  };
}
