// The home running inside this page (F9-01, F9-05): the simulator and the fusion engine the hub uses,
// stepped by the page instead of by the hub's clock. It mirrors `apps/hub/src/driver.ts`; the alert ledger
// here is the plain one — no cooldown between returns, nothing written to disk.

import { createFusion, type AnomalyEvent, type Fusion, type FusionFrame, type Severity } from '@hearth/fusion';
import { toWireTrack, type AlertRecord, type DrillSummary } from '@hearth/protocol';
import { createSimulation, type PersonView, type Simulation } from '@hearth/sim';
import { DRILLS, drillById, type Mode, type Plan, type Scene } from '@hearth/spec';



export interface LocalStep {
  t: number;
  doors: string[];
  frame: FusionFrame;
  /** What really happened, for the overlay that shows how well it was sensed. */
  people: PersonView[];
  /** True on the step where a looping drill began again. */
  wrapped: boolean;
  finished: boolean;
}

export interface LocalHome {
  readonly mode: Mode;
  readonly drill: { id: string; seed: number; elapsedS: number } | undefined;
  setMode(mode: Mode): void;
  /** False when there is no drill of that id. A drill sets the mode its script calls for. */
  start(drillId: string, seed?: number): boolean;
  stop(): void;
  /** Advance one step; undefined when no drill is running. */
  step(): LocalStep | undefined;
}

export function createLocalHome(scene: Scene, plan: Plan): LocalHome {
  let mode: Mode = 'care';
  const fusion: Fusion = createFusion(scene, plan, { mode });
  let sim: Simulation | undefined;
  let run: { id: string; seed: number } | undefined;
  let elapsed = 0;
  let lastT = 0;
  return {
    get mode() {
      return mode;
    },
    get drill() {
      return run ? { ...run, elapsedS: elapsed } : undefined;
    },
    setMode(next: Mode): void {
      // Privacy pause mirrors the hub/fusion engine: entering forgets tracks, conditions and door events.
      if (next === 'privacy' && mode !== 'privacy') fusion.reset();
      mode = next;
      fusion.setMode(next);
    },
    start(drillId: string, seed = 1): boolean {
      if (mode === 'privacy') return false;
      const drill = drillById(drillId);
      if (!drill) return false;
      sim = createSimulation(scene, plan, drill.scenario, seed, { loop: true });
      fusion.reset();
      run = { id: drillId, seed };
      elapsed = 0;
      lastT = 0;
      mode = drill.scenario.mode;
      fusion.setMode(mode);
      return true;
    },
    stop(): void {
      sim = undefined;
      run = undefined;
      fusion.reset();
    },
    step(): LocalStep | undefined {
      if (!sim || !run) return undefined;
      const f = sim.step();
      // A looping drill starts over: yesterday's tracks must not meet today's people.
      const wrapped = f.t < lastT;
      if (wrapped) fusion.reset();
      lastT = f.t;
      elapsed = f.t;
      if (mode === 'privacy') {
        // Sensors muted: no detections, doors or real positions leave the local home while paused.
        return { t: f.t, doors: [], frame: { t: f.t, tracks: [], anomalies: [] }, people: [], wrapped, finished: sim.finished };
      }
      const frame = fusion.step(f.detections, f.t);
      return { t: f.t, doors: [...fusion.doorEvents], frame, people: f.people, wrapped, finished: sim.finished };
    },
  };
}

export const localDrills = (): DrillSummary[] =>
  DRILLS.map((d) => ({
    id: d.scenario.id,
    name: d.scenario.name,
    description: d.scenario.description,
    mode: d.scenario.mode,
    durationS: d.scenario.durationS,
    expectAlert: d.expectAlert,
  }));

const ORDER: Record<Severity, number> = { info: 0, warning: 1, severe: 2, critical: 3 };

/** Alerts of the page's own home: one record per rule and person, from raised to closed (F7-04). */
export interface Ledger {
  /** The gravest still open first, closed ones last. */
  list(): AlertRecord[];
  /** Apply what the engine said; returns the records that changed. */
  apply(events: readonly AnomalyEvent[]): AlertRecord[];
  acknowledge(id: string, t: number, by: string, note?: string): AlertRecord | undefined;
  /** Close whatever is still open, saying why. */
  endOpen(t: number, reason: string): AlertRecord[];
}

export function createLedger(): Ledger {
  const records = new Map<string, AlertRecord>();
  const list = (): AlertRecord[] =>
    [...records.values()].sort((a, b) => {
      if ((a.status === 'closed') !== (b.status === 'closed')) return a.status === 'closed' ? 1 : -1;
      if (a.status === 'closed') return (b.clearedAt ?? 0) - (a.clearedAt ?? 0);
      return ORDER[b.severity] - ORDER[a.severity] || b.raisedAt - a.raisedAt;
    });
  return {
    list,
    apply(events) {
      const changed: AlertRecord[] = [];
      for (const event of events) {
        const current = records.get(event.id);
        if (event.phase === 'raised') {
          if (current && current.status !== 'closed') continue;
          const record: AlertRecord = {
            id: event.id, type: event.type, severity: event.severity, status: 'open', recurrences: current?.recurrences ?? 0,
            raisedAt: event.t, trackId: event.trackId, pos: event.pos, roomId: event.roomId, residentId: event.residentId,
            message: event.message, evidence: [...event.evidence], modalities: [...event.modalities], advice: event.advice, suppressed: false,
          };
          if (current) record.recurrences += 1;
          records.set(event.id, record);
          changed.push(record);
        } else {
          if (!current || current.status === 'closed') continue;
          // An escalation carries its own advice; once the alert ends there is nothing left to advise.
          const next: AlertRecord = event.phase === 'escalated'
            ? { ...current, severity: event.severity, escalatedAt: event.t, message: event.message, evidence: [...event.evidence], advice: event.advice }
            : { ...current, status: 'closed', clearedAt: event.t, message: event.message, advice: undefined };
          records.set(event.id, next);
          changed.push(next);
        }
      }
      return changed;
    },
    acknowledge(id, t, by, note) {
      const current = records.get(id);
      if (!current || current.status === 'closed') return undefined;
      const next: AlertRecord = { ...current, status: 'acknowledged', acknowledgedAt: t, acknowledgedBy: by, note };
      records.set(id, next);
      return next;
    },
    endOpen(t, reason) {
      const closed: AlertRecord[] = [];
      for (const [id, record] of records) {
        if (record.status === 'closed') continue;
        const next: AlertRecord = { ...record, status: 'closed', clearedAt: t, message: `${record.message}（${reason}）` };
        records.set(id, next);
        closed.push(next);
      }
      return closed;
    },
  };
};

/** For a snapshot: the page's engine gives the same tracks the hub would put on the wire. */
export const wireTracks = (frame: FusionFrame): ReturnType<typeof toWireTrack>[] => frame.tracks.map(toWireTrack);
