// Fixtures shared by the fusion tests: the one-bedroom home, hand-made sensor plans, a drill played through the
// simulator into a fresh fusion engine, and a track as the anomaly rules see it.
import { createFusion, neverAgoS, type AnomalyPhase, type FusionFrame, type FusionOptions, type TrackView } from '@hearth/fusion';
import { createSimulation, type PersonView } from '@hearth/sim';
import {
  DRILLS, Plan, oneBedroomScene, requirementTemplate, type Detection, type Plan as PlanType, type Point, type Rect, type Scene,
} from '@hearth/spec';

export type Drill = (typeof DRILLS)[number];

export interface Step {
  t: number;
  /** Where the people really are. */
  truth: PersonView[];
  detections: Detection[];
  frame: FusionFrame;
}

/** The one-bedroom home with every requirement switched on and a ¥5000 budget, as the demos use it. */
export const demoScene = (): Scene => {
  const base = oneBedroomScene();
  return { ...base, requirements: requirementTemplate(base, 'both'), constraints: { ...base.constraints, budgetCny: 5000 } };
};

/** What the tests say about a sensor when they place one by hand; the plan schema fills in the rest. */
interface PlacementInput {
  id: string;
  techId: string;
  mount: string;
  pos: Point;
  heightM: number;
  yawDeg: number;
  tiltDeg: number;
  costCny: number;
  region?: Rect;
}

const wrap = (scene: Scene, placements: PlacementInput[]): PlanType =>
  Plan.parse({
    schemaVersion: 1, sceneId: scene.id, seed: 0, totalCostCny: 0, overallScore: 0,
    privacy: { meanIntrusion: 2, violations: [] }, modalityDiversity: 3, elapsedMs: 0,
    placements, bom: [], requirements: [], warnings: [], coverage: [],
  });

const radar = (id: string, pos: Point, yawDeg: number): PlacementInput => ({ id, techId: 'mmwave-fmcw', mount: 'wall', pos, heightM: 2.3, yawDeg, tiltDeg: 40, costCny: 965 });

/** A hand-made plan: a radar each for the living room and the bedroom, a mat in the bathroom, a PIR on the
 * hallway wall and a contact on the door. The kitchen lies outside the radars' view on purpose. */
export function handPlan(scene: Scene): PlanType {
  return wrap(scene, [
    radar('radar-living', [1.35, 6.45], -90),
    radar('radar-bedroom', [5.25, 0.15], 90),
    { id: 'mat-bathroom', techId: 'pressure-floor', mount: 'floor', pos: [4.35, 5.7], heightM: 0, yawDeg: 0, tiltDeg: 0, region: [3.6, 4.8, 1.5, 1.8], costCny: 496 },
    { id: 'pir-hallway', techId: 'pir', mount: 'wall', pos: [3.45, 4.243], heightM: 2.2, yawDeg: 180, tiltDeg: 25, costCny: 40 },
    { id: 'door-entry', techId: 'door-contact', mount: 'portal', pos: [1.2, 6.6], heightM: 1.2, yawDeg: 0, tiltDeg: 0, costCny: 41 },
  ]);
}

/** Two radars looking into the bedroom from opposite walls, so that someone in bed is reported twice. */
export function twinRadarPlan(scene: Scene): PlanType {
  return wrap(scene, [radar('radar-bed-east', [6.75, 0.45], 180), radar('radar-bed-west', [3.75, 2.25], 0)]);
}

export function noSensors(scene: Scene): PlanType {
  return wrap(scene, []);
}

/** Play a drill to its end; every step keeps the truth, the reports and what the engine made of them. */
export function play(scene: Scene, p: PlanType, drill: Drill, seed = 1, options: FusionOptions = {}): Step[] {
  const sim = createSimulation(scene, p, drill.scenario, seed, { loop: false });
  const fusion = createFusion(scene, p, { mode: drill.scenario.mode, ...options });
  const out: Step[] = [];
  while (!sim.finished) {
    const f = sim.step();
    out.push({ t: f.t, truth: f.people, detections: f.detections, frame: fusion.step(f.detections, f.t) });
  }
  return out;
};

export const confirmed = (step: Step): TrackView[] => step.frame.tracks.filter((x) => x.state === 'confirmed');

export const events = (steps: readonly Step[], phase?: AnomalyPhase) =>
  steps.flatMap((s) => s.frame.anomalies).filter((e) => phase === undefined || e.phase === phase);

/** A radar's position report, by default a certain one about someone standing. */
export const point = (sensorId: string, pos: Point, extra: Partial<Detection> = {}): Detection => ({
  t: 0, sensorId, techId: 'mmwave-fmcw', kind: 'point', pos, heightM: 1, posture: 'standing', identity: 'unknown', confidence: 0.9, ...extra,
});

/** A confirmed track as the anomaly rules see it; `held` drives the timers the rules hold against. */
export function view(overrides: Partial<TrackView> & { id?: number } = {}): TrackView {
  return {
    id: 1, pos: [2, 4], vel: [0, 0], speed: 0, heightM: 1, posture: 'standing', identity: 'unknown', nonHuman: false, residentId: undefined,
    confidence: 0.9, state: 'confirmed', sigmaM: 0.3, sensors: [], rrBpm: undefined, hrBpm: undefined, vitalQuality: 0,
    inBed: false, roomId: undefined, ageS: 10, downForS: 0, lowBreathingForS: 0, fastBreathingForS: 0, strangerForS: 0,
    stillForS: 0, inBedForS: 0, roomForS: 10, lastUprightAgoS: 0, inBedAgoS: neverAgoS, downSensors: [], ...overrides,
  };
}
