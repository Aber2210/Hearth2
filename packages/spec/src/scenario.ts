// Scenario = a rehearsal script for the digital twin: who moves, how, and what their body does.
import { z } from 'zod';
import { Point, type Scene } from './scene.ts';
import { Posture } from './detection.ts';

export const MODES = ['care', 'away', 'night', 'privacy', 'drill'] as const;
export const Mode = z.enum(MODES);
export type Mode = z.infer<typeof Mode>;

const positive = z.number().positive();
const rate = z.number().min(0);

export const Segment = z.object({
  durationS: positive,
  /** Walk to this point at a natural pace; omit to stay put. */
  to: Point.optional(),
  /** Posture held during the segment; omit to keep the previous one. */
  posture: Posture.optional(),
  /** The segment starts with a fall into `posture`. */
  fall: z.boolean().default(false),
  rrBpm: rate.optional(),
  hrBpm: rate.optional(),
});
export type Segment = z.infer<typeof Segment>;

export const ACTOR_KINDS = ['human', 'pet'] as const;
export const ActorKind = z.enum(ACTOR_KINDS);
export type ActorKind = z.infer<typeof ActorKind>;

export const Actor = z.object({
  id: z.string(),
  name: z.string(),
  color: z.string(),
  /** Human residents/visitors or a household pet (F5-08). */
  kind: ActorKind.default('human'),
  heightM: positive.default(1.7),
  /** Omitted for strangers. */
  residentId: z.string().optional(),
  start: Point,
  startPosture: Posture,
  segments: z.array(Segment).default([]),
});
export type Actor = z.infer<typeof Actor>;

/** Timed changes to the home during a scenario: a door opens, an appliance switches on/off. */
export const ScenarioEvent = z.discriminatedUnion('kind', [
  z.object({
    atS: z.number().min(0),
    kind: z.literal('opening'),
    openingId: z.string(),
    state: z.enum(['open', 'closed']),
  }),
  z.object({
    atS: z.number().min(0),
    kind: z.literal('interference'),
    interferenceId: z.string(),
    /** 0 turns the source off; 1 is full strength. */
    strength: z.number().min(0).max(1),
  }),
]);
export type ScenarioEvent = z.infer<typeof ScenarioEvent>;

export const Scenario = z.object({
  schemaVersion: z.literal(1),
  id: z.string(),
  name: z.string(),
  description: z.string(),
  mode: Mode,
  durationS: positive,
  actors: z.array(Actor).default([]),
  events: z.array(ScenarioEvent).default([]),
});
export type Scenario = z.infer<typeof Scenario>;

/** Apply one timed event to a (usually cloned) scene; throws when it names something the home does not have. */
export function applyScenarioEvent(scene: Scene, event: ScenarioEvent): void {
  if (event.kind === 'opening') {
    const wall = scene.walls.find((w) => w.opening?.id === event.openingId);
    if (!wall?.opening) throw new Error(`unknown opening ${event.openingId}`);
    wall.opening = { ...wall.opening, state: event.state };
    return;
  }
  const source = scene.interference.find((s) => s.id === event.interferenceId);
  if (!source) throw new Error(`unknown interference ${event.interferenceId}`);
  source.strength = event.strength;
}

/** Fail early when a scenario's events reference unknown ids, before a simulation starts. */
export function validateScenarioEvents(scene: Scene, events: readonly ScenarioEvent[]): void {
  for (const event of events) {
    if (event.kind === 'opening') {
      if (!scene.walls.some((w) => w.opening?.id === event.openingId)) throw new Error(`unknown opening ${event.openingId}`);
    } else if (!scene.interference.some((s) => s.id === event.interferenceId)) {
      throw new Error(`unknown interference ${event.interferenceId}`);
    }
  }
}
