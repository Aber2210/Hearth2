// The simulated home (F4-02, F14): a drill played through the digital twin into the fusion engine, one step
// at a time. The driver keeps no clock of its own, so that a timer drives it in service and a loop drives it
// in tests.

import { createFusion, type Fusion, type FusionFrame } from '@hearth/fusion';
import { createRuntimeAdaptation, type RuntimeAdaptationSnapshot, type RuntimeAdvisory, type RuntimeAdvisoryHistory, type RuntimeZoneView } from '@hearth/planner';
import type { RuntimeMapRecord } from '@hearth/protocol';
import { createSimulation, type Simulation } from '@hearth/sim';
import { drillById, type Mode, type Plan, type Scene } from '@hearth/spec';
import type { RuntimeThresholdsPatch } from './runtimeConfig.ts';

export interface DrillRun {
  id: string;
  seed: number;
  elapsedS: number;
}

export interface DriverStep {
  t: number;
  frame: FusionFrame;
  doors: readonly string[];
  /** Zone quality advisories closed on this step (F3-07); none while privacy-paused. */
  advisories: readonly RuntimeAdvisory[];
  /** True on the step where a looping drill began again. */
  wrapped: boolean;
  finished: boolean;
}

export interface Driver {
  readonly mode: Mode;
  readonly drill: DrillRun | undefined;
  setMode(mode: Mode): void;
  /** False when there is no drill of that id. A drill sets the mode its script calls for. */
  start(drillId: string, seed?: number): boolean;
  stop(): void;
  /** Per-room runtime adaptation views (F3-07); reset to learning when the drill stops, wraps or pauses. */
  runtimeViews(): RuntimeZoneView[];
  /** Open zone degradation advisories (F3-07); cleared advisories are removed. */
  runtimeAdvisories(): RuntimeAdvisory[];
  /** Raised/cleared advisory history, newest first (F3-07 / WU-150). */
  runtimeHistory(): RuntimeAdvisoryHistory[];
  /** Clear recorded advisory history only; baselines and open advisories stay (WU-157). */
  clearRuntimeHistory(): void;
  /** Remove one advisory-history cycle by newest-first index (WU-192); null when out of range. */
  removeRuntimeHistory(index: number): RuntimeAdvisoryHistory | null;
  /** Room floor plan and entries (metres) for the runtime suggestion map (WU-139). */
  runtimeMap(): RuntimeMapRecord;
  /** Serializable copy of the runtime adaptation state for persistence (WU-135). */
  runtimeSnapshot(): RuntimeAdaptationSnapshot;
  /** Restore a snapshot from an earlier process; invalid or mismatched input is rejected untouched. */
  restoreRuntimeSnapshot(snapshot: unknown): boolean;
  /** Advance one step (0.1 s); undefined when no drill is running. */
  step(): DriverStep | undefined;
}

export interface DriverOptions {
  loop?: boolean;
  /** Runtime adaptation threshold overrides (WU-134); omitted fields keep the planner defaults. */
  runtimeThresholds?: RuntimeThresholdsPatch;
}

export function createDriver(scene: Scene, plan: Plan, options: DriverOptions = {}): Driver {
  const loop = options.loop ?? true;
  let mode: Mode = 'care';
  const fusion: Fusion = createFusion(scene, plan, { mode });
  const runtime = createRuntimeAdaptation(scene, plan, options.runtimeThresholds ?? {});
  let sim: Simulation | undefined;
  let run: DrillRun | undefined;
  let lastT = 0;
  const runtimeMap = (): RuntimeMapRecord => ({
    size: [scene.size[0], scene.size[1]],
    rooms: scene.rooms.map((room) => ({
      id: room.id, name: room.name,
      polygon: room.polygon.map(([x, y]) => [x, y] as [number, number]),
    })),
    entries: scene.entries.map(([x, y]) => [x, y] as [number, number]),
  });
  return {
    get mode() {
      return mode;
    },
    get drill() {
      return run;
    },
    setMode(next: Mode): void {
      if (next === 'privacy' && mode !== 'privacy') runtime.reset();
      mode = next;
      fusion.setMode(next);
    },
    start(drillId: string, seed = 1): boolean {
      const drill = drillById(drillId);
      if (!drill) return false;
      sim = createSimulation(scene, plan, drill.scenario, seed, { loop });
      fusion.reset();
      runtime.reset();
      run = { id: drillId, seed, elapsedS: 0 };
      lastT = 0;
      mode = drill.scenario.mode;
      fusion.setMode(mode);
      return true;
    },
    stop(): void {
      sim = undefined;
      run = undefined;
      fusion.reset();
      runtime.reset();
    },
    runtimeViews(): RuntimeZoneView[] {
      return runtime.views();
    },
    runtimeAdvisories(): RuntimeAdvisory[] {
      return runtime.advisories();
    },
    runtimeHistory(): RuntimeAdvisoryHistory[] {
      return runtime.history();
    },
    clearRuntimeHistory(): void {
      runtime.clearHistory();
    },
    removeRuntimeHistory(index: number): RuntimeAdvisoryHistory | null {
      return runtime.removeHistory(index);
    },
    runtimeMap,
    runtimeSnapshot(): RuntimeAdaptationSnapshot {
      return runtime.snapshot();
    },
    restoreRuntimeSnapshot(snapshot: unknown): boolean {
      return runtime.restore(snapshot);
    },
    step(): DriverStep | undefined {
      if (!sim || !run) return undefined;
      const f = sim.step();
      // A looping drill starts over: yesterday's tracks must not meet today's people.
      const wrapped = f.t < lastT;
      if (wrapped) {
        fusion.reset();
        runtime.reset();
      }
      lastT = f.t;
      run = { id: run.id, seed: run.seed, elapsedS: f.t };
      const frame = fusion.step(f.detections, f.t);
      // Privacy pause mutes sensors: nothing about where people are may feed quality learning either.
      const advisories = mode === 'privacy' ? [] : runtime.observe(f.detections, f.t, sim.scene);
      return { t: f.t, frame, doors: fusion.doorEvents, advisories, wrapped, finished: sim.finished };
    },
  };
}
