// One tracked person: a motion estimate, what is known about posture, identity and vitals, and a life-cycle.

import type { Detection, Point } from '@hearth/spec';
import { IDENTITIES, POSTURES, type Identity, type Posture } from '@hearth/spec';
import { createKalman, positionSigma, predict, update, type Kalman } from './kalman.ts';
import type { TrackState } from './types.ts';
import { createVitals, pushVital, summariseVitals, type Vitals } from './vitals.ts';

/** Votes decay with this time constant: a person changes posture far more slowly than sensors report. */
const VOTE_TAU_S = 1.2;
/** Seconds a track lives without any report once confirmed. */
export const LOST_AFTER_S = 3;
/** A lost track is kept this long in case the person is picked up again. */
export const FORGET_AFTER_S = 10;
/** A tentative track must gather this many reports within `CONFIRM_WITHIN_S` to become real. */
export const CONFIRM_HITS = 4;
export const CONFIRM_WITHIN_S = 2.5;
/** Readings are averaged over this short window: the rule that acts on them holds for seconds already. */
const VITAL_WINDOW_S = 3.5;
/** A report no more uncertain than this can start a track and count towards confirming one. */
export const PRECISE_SIGMA_M = 1.2;
/** Ground covered per second, over the last few seconds, above which someone counts as moving. Below it a
 * person counts as resting, for breathing rules, and as still, for the rules about not moving for hours. */
export const RESTING_MPS = 0.2;
/** Reports older than this no longer count as supporting what the person is doing now. */
const SUPPORT_WINDOW_S = 2.5;
/** A target that stays below this and never shows sustained upright height is non-human (pet, F5-08). */
export const NON_HUMAN_MAX_HEIGHT_M = 0.55;
/** Smoothed body height that counts as sustained upright-human evidence. */
const HUMAN_UPRIGHT_HEIGHT_M = 0.75;
const HUMAN_UPRIGHT_HITS = 15;

const zeroVotes = <T extends string>(keys: readonly T[]): Record<T, number> => {
  const out = {} as Record<T, number>;
  for (const k of keys) out[k] = 0;
  return out;
};

export interface Track {
  id: number;
  kf: Kalman;
  state: TrackState;
  /** Known only from sensors that do not localise: the position is a guess near one of them. */
  coarse: boolean;
  hits: number;
  bornS: number;
  /** Since when the track has been trying to prove itself: at birth, and again after a silence. */
  proveSinceS: number;
  lastHitS: number;
  /** When the person was last upright or moving: a fall needs a "before". */
  lastUprightS: number;
  confidence: number;
  heightM: number;
  /** Consecutive floor-aware reports at human-upright height, and whether that ever held long enough (F5-08). */
  uprightStreak: number;
  uprightEver: boolean;
  /** Whether any sensor that can tell floor from furniture has reported. */
  heightKnown: boolean;
  postureVotes: Record<Posture, number>;
  identityVotes: Record<Identity, number>;
  residentId?: string;
  vitals: Vitals;
  /** Most recent step each sensor reported on, and whether that report showed a body near the floor. */
  support: Map<string, { t: number; down: boolean }>;
  /** Reports received this step, per sensor: how many, which is what tells two people from one seen twice. */
  sensors: Map<string, number>;
  /** Reports accurate enough to start a track, and when the position was last measured directly. */
  preciseHits: number;
  lastLocalS: number;
  /** Per other track: steps of evidence that it is the same person seen twice (see the engine). */
  colocated: Map<number, number>;
  /** The non-localising sensor that gave rise to a coarse track, and how far it reaches. */
  sensor?: string;
  reachM: number;
  // Timers, each the time its condition started, or undefined while it does not hold.
  downSinceS?: number;
  lowSinceS?: number;
  slowSinceS?: number;
  fastSinceS?: number;
  strangerSinceS?: number;
  stillSinceS: number;
  /** Ground covered per second over the last few seconds: sensor noise alone does not read as movement. */
  speedSmooth: number;
  /** Recent positions, x and y per step, oldest first. */
  trail: number[];
  inBedSinceS?: number;
  lastInBedS?: number;
  roomId?: string;
  roomSinceS: number;
}

export function createTrack(id: number, d: Detection, t: number, sigma: number, coarse: boolean): Track {
  return {
    id,
    kf: createKalman(d.pos[0], d.pos[1], sigma),
    state: 'tentative',
    coarse,
    hits: 0,
    preciseHits: 0,
    lastLocalS: t,
    colocated: new Map(),
    bornS: t,
    proveSinceS: t,
    lastHitS: t,
    lastUprightS: t,
    confidence: 0,
    heightM: 1,
    uprightStreak: 0,
    uprightEver: false,
    heightKnown: false,
    postureVotes: zeroVotes(POSTURES),
    identityVotes: zeroVotes(IDENTITIES),
    vitals: createVitals(),
    support: new Map(),
    sensors: new Map(),
    reachM: Number.POSITIVE_INFINITY,
    stillSinceS: t,
    speedSmooth: 0,
    trail: [d.pos[0], d.pos[1]],
    roomSinceS: t,
  };
}

/** Fold one report into the track: position when the sensor localises, and always posture, identity and vitals. */
export function applyReport(
  tr: Track,
  d: Detection,
  t: number,
  sigma: number,
  localises: boolean,
  postureSkill: number,
  floorAware: boolean,
  tagWeight: number,
): void {
  if (localises) {
    update(tr.kf, d.pos[0], d.pos[1], sigma);
    tr.coarse = false;
    tr.lastLocalS = t;
    if (sigma <= PRECISE_SIGMA_M) tr.preciseHits++;
  } else {
    // A sensor that does not localise says "somewhere in my range": the track stays where it was last placed
    // instead of coasting on a velocity nobody has confirmed.
    tr.kf.vx *= 0.7;
    tr.kf.vy *= 0.7;
  }
  tr.hits++;
  tr.lastHitS = t;
  tr.confidence = tr.confidence * 0.6 + d.confidence * 0.4;
  tr.sensors.set(d.sensorId, (tr.sensors.get(d.sensorId) ?? 0) + 1);

  if (postureSkill > 0) {
    // A sensor that cannot classify postures always says "standing"; that carries little weight.
    const weight = d.confidence * (d.posture === 'standing' && postureSkill < 1.5 ? 0.15 : 1);
    tr.postureVotes[d.posture] = (tr.postureVotes[d.posture] ?? 0) + weight;
  }
  if (d.identity !== 'unknown') {
    tr.identityVotes[d.identity] = (tr.identityVotes[d.identity] ?? 0) + d.confidence * tagWeight;
    if (d.identity === 'resident' && d.residentId !== undefined) tr.residentId = d.residentId;
  }
  if (floorAware) {
    if (!tr.heightKnown) {
      tr.heightM = d.heightM;
    } else {
      // One report that contradicts the height so far (a stray one says "standing, 1 m") moves it only a little:
      // whether someone is on the floor must not flip on a single frame.
      const gain = Math.abs(d.heightM - tr.heightM) > 0.3 ? 0.1 : 0.3;
      tr.heightM = tr.heightM * (1 - gain) + d.heightM * gain;
    }
    if (tr.heightM >= HUMAN_UPRIGHT_HEIGHT_M) {
      tr.uprightStreak++;
      if (tr.uprightStreak >= HUMAN_UPRIGHT_HITS) tr.uprightEver = true;
    } else {
      tr.uprightStreak = 0;
    }
    tr.heightKnown = true;
  }
  if (d.vital !== undefined && d.vital.rrBpm !== undefined) {
    pushVital(tr.vitals, { t, rrBpm: d.vital.rrBpm, hrBpm: d.vital.hrBpm, quality: d.vital.quality }, VITAL_WINDOW_S);
  }
  const down = floorAware && (d.heightM < 0.4 || ((d.posture === 'lying' || d.posture === 'fallen') && postureSkill >= 1.5));
  tr.support.set(d.sensorId, { t, down });
}

/** Age the votes and drop stale support. */
export function ageTrack(tr: Track, t: number, dt: number): void {
  predict(tr.kf, dt);
  const decay = Math.exp(-dt / VOTE_TAU_S);
  for (const p of POSTURES) tr.postureVotes[p] *= decay;
  for (const i of IDENTITIES) tr.identityVotes[i] *= decay;
  for (const [sensor, s] of tr.support) {
    if (t - s.t > SUPPORT_WINDOW_S) tr.support.delete(sensor);
  }
  tr.sensors.clear();
  summariseVitals(tr.vitals, 2);
}

/** The posture with the most votes, with the body height breaking ties when it clearly disagrees. */
export function postureOf(tr: Track): Posture {
  const down = (tr.postureVotes.fallen ?? 0) + (tr.postureVotes.lying ?? 0);
  if (tr.heightKnown && tr.heightM < 0.4 && down > 0.2) {
    return (tr.postureVotes.fallen ?? 0) >= (tr.postureVotes.lying ?? 0) ? 'fallen' : 'lying';
  }
  let best: Posture = 'standing';
  for (const p of POSTURES) {
    if ((tr.postureVotes[p] ?? 0) > (tr.postureVotes[best] ?? 0)) best = p;
  }
  return best;
}

export function identityOf(tr: Track): Identity {
  let best: Identity = 'unknown';
  for (const i of IDENTITIES) {
    if ((tr.identityVotes[i] ?? 0) > (tr.identityVotes[best] ?? 0)) best = i;
  }
  return (tr.identityVotes[best] ?? 0) >= 0.5 ? best : 'unknown';
}

export const sigmaOf = (tr: Track): number => (tr.coarse ? 2 : Math.min(3, positionSigma(tr.kf)));

/** A floor-aware track that has always stayed below human body height is a non-human target (pet, F5-08). */
export function isNonHuman(tr: Track): boolean {
  return tr.heightKnown && tr.heightM < NON_HUMAN_MAX_HEIGHT_M && !tr.uprightEver;
}

export function makeCoarse(id: number, sensor: string, pos: Point, reachM: number, t: number): Track {
  const tr = createTrack(id, { t, sensorId: sensor, techId: '', kind: 'blob', pos, heightM: 1, posture: 'standing', identity: 'unknown', confidence: 0.5 }, t, 2, true);
  tr.sensor = sensor;
  tr.reachM = reachM;
  return tr;
}

/** Sensors whose latest report showed a body near the floor. */
export const downSensors = (tr: Track): string[] => [...tr.support].filter(([, s]) => s.down).map(([id]) => id);
