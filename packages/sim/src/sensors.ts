// Sensor models: what each placed device reports about the people around it, with the errors real devices have.
import { getTech, type TechType } from '@hearth/catalog';
import { evaluateLink, PORTAL_RADIUS_M, QUALITY_FLOOR, type PhysicsContext } from '@hearth/physics';
import type { Detection, Identity, Placement, Plan, Point, Posture, Scene, VitalReading } from '@hearth/spec';
import { meanVitals, type PersonState } from './people.ts';
import { createRng, hashSeed, type Rng } from './rng.ts';

type Motion = 'moving' | 'still' | 'lying';

/** Above this speed a person counts as moving. */
export const MOTION_THRESHOLD_MPS = 0.15;
/** Seconds of true breathing and heart rate that one vital-sign estimate averages over. */
export const VITAL_WINDOW_S = 2;
/** Seconds between two vital-sign estimates from one device. */
const VITAL_PERIOD_S = 1;
/** Below this a link is not worth reporting: out of range, behind a wall, or inside a stricter privacy zone. */
const USABLE_FLOOR = 0.12;
/** False reports per second where nothing interferes, and the most that nearby interference can add. */
const FALSE_RATE = 0.004;
const FALSE_RATE_NOISY = 0.03;

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);

export interface SimSensor {
  placement: Placement;
  tech: TechType;
  /** The other end of a link: the router for WiFi sensing. */
  partner?: Point;
  rng: Rng;
  /** Seconds until the next frame. */
  countdownS: number;
  /** False reports per second at this spot. */
  falseRate: number;
  /** Whether someone was inside a portal's radius on the previous frame: door events are edge-triggered. */
  occupied: boolean;
}

/** Share of time a worn tag is actually worn, for the tagged technology in a plan (1 when the plan has none). */
export function tagAdherenceOf(plan: Plan): number {
  let adherence = 1;
  for (const p of plan.placements) {
    const tech = getTech(p.techId);
    if (tech?.tagged) adherence = Math.min(adherence, tech.adherence);
  }
  return adherence;
}

export function createSensors(scene: Scene, plan: Plan, seed: number): SimSensor[] {
  const router = scene.interference.find((s) => s.kind === 'wifi-ap')?.pos;
  const out: SimSensor[] = [];
  plan.placements.forEach((placement, i) => {
    const tech = getTech(placement.techId);
    if (!tech) return;
    const noisy = scene.interference.filter((s) => Math.hypot(s.pos[0] - placement.pos[0], s.pos[1] - placement.pos[1]) <= s.radiusM).length;
    out.push({
      placement,
      tech,
      partner: placement.mount === 'link-rx' ? router : undefined,
      rng: createRng(hashSeed(seed, placement.id, i)),
      // Frames start staggered so the devices do not all report on the same step.
      countdownS: (i * 0.037) % 0.2,
      falseRate: FALSE_RATE + Math.min(1, noisy / 2) * (FALSE_RATE_NOISY - FALSE_RATE),
      occupied: false,
    });
  });
  return out;
}

const motionOf = (p: PersonState): Motion =>
  p.speed > MOTION_THRESHOLD_MPS ? 'moving' : p.posture === 'lying' || p.posture === 'fallen' ? 'lying' : 'still';

/** The posture a device reports: right most of the time when it is good at postures, never more than it could know. */
function reportPosture(tech: TechType, posture: Posture, usable: number, rng: Rng): Posture {
  const onFloor = posture === 'lying' || posture === 'fallen';
  // A device that can spot falls can tell a body on the floor even where it cannot classify other postures.
  const skill = Math.max(tech.caps.posture ?? 0, onFloor ? (tech.caps.fall ?? 0) : 0) * usable;
  if (skill < 1.5) return 'standing';
  if (rng.chance(Math.min(0.97, 0.45 + 0.11 * skill))) return posture;
  const confused: Record<Posture, Posture> = {
    standing: 'sitting',
    sitting: rng.chance(0.5) ? 'standing' : 'lying',
    lying: rng.chance(0.5) ? 'fallen' : 'sitting',
    fallen: rng.chance(0.35) ? 'lying' : 'sitting',
  };
  return confused[posture];
}

function reportIdentity(tech: TechType, person: PersonState, usable: number, rng: Rng): Identity {
  if (tech.tagged) return person.residentId === undefined ? 'unknown' : 'resident';
  const skill = (tech.caps.identification ?? 0) * usable;
  if (skill < 2.5) return 'unknown';
  // Telling a resident by gait, or a stranger as unfamiliar, is right about four times in five at best.
  if (!rng.chance(Math.min(0.9, 0.4 + 0.1 * skill))) return 'unknown';
  return person.residentId === undefined ? 'stranger' : 'resident';
}

function reportVitals(tech: TechType, person: PersonState, usable: number, rng: Rng, dt: number): VitalReading | undefined {
  const err = tech.vitalsErr;
  if (err === undefined) return undefined;
  const skill = (tech.caps.breathing ?? 0) * usable;
  if (skill < 1.5) return undefined;
  const truth = meanVitals(person, VITAL_WINDOW_S, dt);
  const heart = err.hrBpm !== undefined && (tech.caps.heartRate ?? 0) * usable >= 1.5;
  return {
    rrBpm: Math.max(0, truth.rrBpm + rng.normal() * err.rrBpm),
    hrBpm: heart && err.hrBpm !== undefined ? Math.max(0, truth.hrBpm + rng.normal() * err.hrBpm) : undefined,
    quality: clamp01(skill / 4),
  };
}

function sensePerson(ctx: PhysicsContext, s: SimSensor, person: PersonState, t: number, dt: number, interval: number): Detection | undefined {
  const tech = s.tech;
  // Tagged technology only sees the person carrying its tag, and only while it is worn.
  if (tech.tagged && (!person.wearing || person.residentId === undefined)) return undefined;
  const motion = motionOf(person);
  const link = evaluateLink(ctx, s.placement, tech, { x: person.pos[0], y: person.pos[1], h: person.heightM }, s.partner);
  const usable = link.q * tech.detects[motion];
  if (usable < USABLE_FLOOR) return undefined;
  const rng = s.rng;
  if (!rng.chance(clamp01(usable * (0.55 + 0.09 * (tech.caps.presence ?? 2))))) return undefined;

  const shape = tech.coverage.type;
  const localises = (tech.caps.localization ?? 0) >= 2 && tech.sigmaM !== undefined;
  const [sx, sy] = s.placement.pos;
  let pos: Point = [sx, sy];
  let kind: Detection['kind'] = shape === 'zone' ? 'zone' : 'blob';
  if (localises) {
    const spread = (tech.sigmaM ?? 1) * (1.6 - link.q) * (motion === 'moving' ? 1.3 : 1);
    pos = [person.pos[0] + rng.normal() * spread, person.pos[1] + rng.normal() * spread];
    kind = 'point';
  } else if (shape === 'personal') {
    // A worn device has no fix of its own; this is roughly where the home's network would put it.
    pos = [person.pos[0] + rng.normal() * 1.5, person.pos[1] + rng.normal() * 1.5];
  }
  const knowsFloor = (tech.caps.posture ?? 0) > 0 || (tech.caps.fall ?? 0) >= 2;
  const posture = reportPosture(tech, person.posture, usable, rng);
  const identity = reportIdentity(tech, person, usable, rng);
  const vitalDue = t % VITAL_PERIOD_S < interval;
  return {
    t,
    sensorId: s.placement.id,
    techId: tech.id,
    kind,
    pos,
    heightM: knowsFloor ? Math.max(0.05, person.heightM + rng.normal() * (0.05 + 0.25 * (1 - link.q))) : 1,
    posture,
    identity,
    residentId: tech.tagged && identity === 'resident' ? person.residentId : undefined,
    confidence: clamp01(usable * rng.range(0.85, 1)),
    vital: motion === 'moving' || !vitalDue ? undefined : reportVitals(tech, person, usable, rng, dt),
  };
}

/** A false report: something a device mistakes for a person, somewhere it could legitimately see one. */
function phantom(ctx: PhysicsContext, s: SimSensor, t: number): Detection | undefined {
  const tech = s.tech;
  const c = tech.coverage;
  const [sx, sy] = s.placement.pos;
  const region = s.placement.region;
  let pos: Point = [sx, sy];
  if (c.type === 'zone') {
    if (!region) return undefined;
    pos = [region[0] + region[2] * s.rng.next(), region[1] + region[3] * s.rng.next()];
  } else if ('nominalRangeM' in c) {
    let found = false;
    for (let attempt = 0; attempt < 4 && !found; attempt++) {
      const angle = s.rng.range(0, 2 * Math.PI);
      const d = s.rng.range(0.5, c.nominalRangeM);
      const candidate: Point = [sx + Math.cos(angle) * d, sy + Math.sin(angle) * d];
      if (evaluateLink(ctx, s.placement, tech, { x: candidate[0], y: candidate[1], h: 1 }, s.partner).q >= QUALITY_FLOOR) {
        pos = candidate;
        found = true;
      }
    }
    if (!found) return undefined;
  } else {
    // Links, tags and whole-home meters have no spot to put a phantom.
    return undefined;
  }
  return {
    t, sensorId: s.placement.id, techId: tech.id, kind: (tech.caps.localization ?? 0) >= 2 ? 'point' : 'blob',
    pos, heightM: 1, posture: 'standing', identity: 'unknown', confidence: s.rng.range(0.3, 0.6),
  };
}

/** One step of every sensor: the detections they produce are appended to `out`. `t` is the time at the end of the step. */
export function observe(ctx: PhysicsContext, sensors: readonly SimSensor[], people: readonly PersonState[], t: number, dt: number, out: Detection[]): void {
  for (const s of sensors) {
    s.countdownS -= dt;
    if (s.countdownS > 1e-9) continue;
    // A device faster than the step rate reports once per step.
    const interval = Math.max(dt, 1 / s.tech.rateHz);
    s.countdownS += interval;

    if (s.tech.coverage.type === 'portal') {
      const [px, py] = s.placement.pos;
      const occupied = people.some((p) => p.speed > MOTION_THRESHOLD_MPS && Math.hypot(p.pos[0] - px, p.pos[1] - py) <= PORTAL_RADIUS_M);
      if (occupied && !s.occupied) {
        out.push({
          t, sensorId: s.placement.id, techId: s.tech.id, kind: 'event', pos: [px, py], heightM: s.placement.heightM,
          posture: 'standing', identity: 'unknown', confidence: 1,
        });
      }
      s.occupied = occupied;
      continue;
    }
    for (const person of people) {
      const d = sensePerson(ctx, s, person, t, dt, interval);
      if (d) out.push(d);
    }
    if (s.rng.next() < 1 - Math.exp(-s.falseRate * interval)) {
      const p = phantom(ctx, s, t);
      if (p) out.push(p);
    }
  }
}
