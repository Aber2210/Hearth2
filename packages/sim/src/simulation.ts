// The digital twin: a scene, a sensor plan and a script, stepped forward in fixed increments.
import { buildContext, type PhysicsContext } from '@hearth/physics';
import { applyScenarioEvent, Scene, validateScenarioEvents, type Detection, type Plan, type Scenario } from '@hearth/spec';
import { createPeople, stepPeople, viewOf, type PersonView } from './people.ts';
import { createRng, hashSeed } from './rng.ts';
import { createSensors, observe, tagAdherenceOf, type SimSensor } from './sensors.ts';

/** Fixed step: the twin advances in whole steps whatever the wall clock does, so a seed replays exactly. */
export const DT_S = 0.1;
/** Most steps one call to `advance()` will run, so a stalled page cannot ask for minutes at once. */
const MAX_STEPS_PER_CALL = 600;

export interface SimFrame {
  /** Seconds since the scenario (last) started. */
  t: number;
  /** Ground truth at the end of the step, for evaluation and for the "what really happened" overlay. */
  people: PersonView[];
  /** Everything every sensor reported during the step. */
  detections: Detection[];
}

export interface SimOptions {
  /** Start the script over when it ends (default true), for an endless demonstration. */
  loop?: boolean;
  /** Grid used to route people around furniture (default 0.25 m). */
  cellM?: number;
}

export interface Simulation {
  readonly scene: Scene;
  readonly scenario: Scenario;
  readonly context: PhysicsContext;
  readonly sensors: readonly SimSensor[];
  /** Scenario time reached so far, in seconds. */
  readonly timeS: number;
  readonly finished: boolean;
  /** Advance one step. */
  step(): SimFrame;
  /** Advance by whole steps until `seconds` have passed; returns the last frame. */
  advance(seconds: number): SimFrame;
  /** Put everyone back at the start of the script. */
  reset(): void;
}

const cloneScene = (scene: Scene): Scene => Scene.parse(JSON.parse(JSON.stringify(scene)) as unknown);

export function createSimulation(scene: Scene, plan: Plan, scenario: Scenario, seed = 1, options: SimOptions = {}): Simulation {
  const loop = options.loop ?? true;
  const cellM = options.cellM ?? 0.25;
  validateScenarioEvents(scene, scenario.events);
  const baseScene = cloneScene(scene);
  let liveScene = cloneScene(baseScene);
  let context = buildContext(liveScene, cellM);
  const rng = createRng(hashSeed(seed, scenario.id));
  const sensors = createSensors(scene, plan, hashSeed(seed, 'sensors'));
  const adherence = tagAdherenceOf(plan);
  // Stable order: by time, then by declaration order.
  const scheduled = scenario.events.map((event, order) => ({ event, order })).sort((a, b) => a.event.atS - b.event.atS || a.order - b.order);
  let eventAt = 0;
  let people = createPeople(scenario, adherence, rng);
  let steps = 0;
  let finished = false;

  const applyDue = (t: number): void => {
    let changed = false;
    while (eventAt < scheduled.length && scheduled[eventAt]!.event.atS <= t + 1e-9) {
      applyScenarioEvent(liveScene, scheduled[eventAt]!.event);
      eventAt++;
      changed = true;
    }
    if (changed) context = buildContext(liveScene, cellM);
  };

  const reset = (): void => {
    liveScene = cloneScene(baseScene);
    context = buildContext(liveScene, cellM);
    eventAt = 0;
    people = createPeople(scenario, adherence, rng);
    steps = 0;
    finished = false;
  };

  const step = (): SimFrame => {
    if (finished) return { t: steps * DT_S, people: people.map(viewOf), detections: [] };
    const t = steps * DT_S;
    applyDue(t);
    stepPeople(people, scenario, context.grid, scene.entries, t, DT_S, rng);
    const detections: Detection[] = [];
    observe(context, sensors, people, t + DT_S, DT_S, detections);
    steps++;
    const frame: SimFrame = { t: steps * DT_S, people: people.map(viewOf), detections };
    if (steps * DT_S >= scenario.durationS - 1e-9) {
      if (loop) {
        reset();
      } else {
        finished = true;
      }
    }
    return frame;
  };

  return {
    get scene() {
      return liveScene;
    },
    scenario,
    get context() {
      return context;
    },
    sensors,
    get timeS() {
      return steps * DT_S;
    },
    get finished() {
      return finished;
    },
    step,
    advance(seconds: number): SimFrame {
      const count = Math.min(MAX_STEPS_PER_CALL, Math.max(1, Math.round(seconds / DT_S)));
      let frame = step();
      for (let i = 1; i < count; i++) frame = step();
      return frame;
    },
    reset,
  };
}
