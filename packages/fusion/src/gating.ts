// The geometry of association: which reports a track may take, and how much a device's report is worth (F5-03).

import { getTech, type TechType } from '@hearth/catalog';
import type { Detection, Plan, Point, Rect, Scene } from '@hearth/spec';
import { PRECISE_SIGMA_M, sigmaOf, type Track } from './track.ts';

/** Cost above which a report and a track are not paired (a 3σ gate, squared and scaled). */
export const GATE_MAX = 9;
/** A report belongs to the track the assignment chose when every other candidate owner's claim is at least this
 * much weaker. */
export const AMBIGUOUS_RATIO = 2;
/** A report further than this from a track is not theirs, however unsure the track has become: someone that far
 * away is someone else, or a stray report. */
export const MAX_GATE_M = 3;
/** Tracks closer than this are crossing: no report near them can be told apart, whichever looks nearer. */
export const ENTANGLED_M = 0.9;
/** How close two tracks (and the reports that could be theirs) must be to be told apart, before they are taken
 * for one person seen twice. */
export const SAME_PERSON_M = 1.5;
/** A report less certain than this may follow a known person but never start a track. */
export const MIN_CONFIDENCE = 0.4;
/** How much dearer a track still proving itself finds every report. One device reports each person once per
 * frame, so when an unproven track and an established one compete for a single report they are usually the
 * same person; a real second person comes with a second report and is fed either way. */
export const TENTATIVE_PENALTY = 3;
/** Reviving a track that has gone silent takes less: it is already known where that person was. */
export const REVIVE_CONFIDENCE = 0.3;
/** And the faint report has to be this close to where the person was last seen. */
export const REVIVE_RADIUS_M = 2.5;
/** Silence no longer than this still counts against a track's gate: beyond it the person could be anywhere. */
export const MAX_GAP_S = 3;

export const inRect = (x: number, y: number, r: Rect): boolean =>
  x >= r[0] - 0.25 && x <= r[0] + r[2] + 0.25 && y >= r[1] - 0.25 && y <= r[1] + r[3] + 0.25;

export function inPolygon(x: number, y: number, poly: readonly Point[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i];
    const b = poly[j];
    if (!a || !b) continue;
    if (a[1] > y !== b[1] > y && x < ((b[0] - a[0]) * (y - a[1])) / (b[1] - a[1]) + a[0]) inside = !inside;
  }
  return inside;
}

export interface SensorInfo {
  id: string;
  tech: TechType;
  pos: Point;
  /** How far from the sensor a person can be and still be what it reports on. */
  reachM: number;
  halfFovDeg?: number;
  yawDeg: number;
  region?: Rect;
  localises: boolean;
  postureSkill: number;
  floorAware: boolean;
}

export function sensorInfo(scene: Scene, placement: Plan['placements'][number]): SensorInfo | undefined {
  const tech = getTech(placement.techId);
  if (!tech) return undefined;
  const c = tech.coverage;
  // Quality falls off from the nominal range to the maximum, and a device keeps reporting, faintly, almost to
  // the end: a report from just past the nominal range is still about the person it is nearest to.
  const reachM =
    c.type === 'link' ? 3
    : c.type === 'zone' ? 1.2
    : c.type === 'portal' ? 1.5
    : c.type === 'personal' || c.type === 'house' ? Number.POSITIVE_INFINITY
    : c.maxRangeM;
  return {
    id: placement.id,
    tech,
    pos: placement.pos,
    reachM,
    halfFovDeg: c.type === 'cone' ? c.fovDeg / 2 : undefined,
    yawDeg: placement.yawDeg,
    region: placement.region ?? scene.furniture.find((f) => f.id === placement.furnitureId)?.rect,
    localises: (tech.caps.localization ?? 0) >= 2 && tech.sigmaM !== undefined,
    postureSkill: Math.max(tech.caps.posture ?? 0, tech.caps.fall ?? 0),
    floorAware: (tech.caps.posture ?? 0) > 0 || (tech.caps.fall ?? 0) >= 2,
  };
}

/** Whether a person at `pos` is somewhere this sensor could be reporting on; `slack` widens the view for an
 * uncertain position. */
export function seenBy(s: SensorInfo, pos: Point, slack = 0): boolean {
  const shape = s.tech.coverage.type;
  if (shape === 'personal' || shape === 'house') return true;
  const dx = pos[0] - s.pos[0];
  const dy = pos[1] - s.pos[1];
  const d = Math.hypot(dx, dy);
  if (s.region) {
    if (inRect(pos[0], pos[1], s.region)) return true;
    if (shape === 'zone') return false;
  }
  if (d > s.reachM + slack) return false;
  if (s.halfFovDeg !== undefined && d > 0.3) {
    const bearing = (Math.atan2(dy, dx) * 180) / Math.PI;
    const off = Math.abs(((bearing - s.yawDeg + 540) % 360) - 180);
    if (off > s.halfFovDeg + 20 + ((Math.asin(Math.min(1, slack / d)) * 180) / Math.PI)) return false;
  }
  return true;
}

/** How unsure a report is, as the filter sees it: a faint report moves the estimate little. */
export const sigmaOfReport = (tech: TechType | undefined, confidence: number): number =>
  Math.min(4, Math.max(0.05, ((tech?.sigmaM ?? 1) * 1.2) / Math.max(0.3, confidence)));
/** How unsure a report is for telling tracks apart: below ordinary confidence it gains no right to be vague. */
export const gateSigma = (d: Detection): number =>
  Math.min(4, Math.max(0.05, ((getTech(d.techId)?.sigmaM ?? 1) * 1.2) / Math.max(0.6, d.confidence)));
/** 0 = precise and certain, 3 = vague and faint: the order in which reports are matched to tracks. */
export const reportRank = (d: Detection): number =>
  (d.confidence < MIN_CONFIDENCE ? 2 : 0) + (gateSigma(d) > PRECISE_SIGMA_M ? 1 : 0);

/** Squared distance from track to report in gate units; `GATE_MAX` when the report cannot be theirs. */
export function gateCost(tr: Track, d: Detection, t: number): number {
  const reportSigma = gateSigma(d);
  // A track still proving itself has no claim to a wide gate: with one report behind it, its grown
  // uncertainty must not let it reach out for reports that belong to someone already tracked.
  const trackSigma = tr.state === 'tentative' ? Math.min(sigmaOf(tr), reportSigma) : sigmaOf(tr);
  const spread = Math.hypot(reportSigma, trackSigma);
  const gap = Math.min(MAX_GAP_S, Math.max(0, t - tr.lastHitS));
  let gate = 3 * spread + 0.6 * gap;
  gate = Math.min(gate, MAX_GATE_M);
  if (tr.coarse) gate = Math.min(gate, tr.reachM);
  if (tr.state === 'lost') gate = Math.min(gate, REVIVE_RADIUS_M);
  let cost = ((Math.hypot(d.pos[0] - tr.kf.x, d.pos[1] - tr.kf.y) / gate) ** 2) * GATE_MAX;
  // A track still proving itself yields to an established one competing for the same report.
  if (tr.state === 'tentative') cost *= TENTATIVE_PENALTY;
  return cost >= GATE_MAX ? GATE_MAX : cost;
}

/** Reports per device lying close to a place: a device reporting twice means two people are there. */
export function reportsAround(points: readonly Detection[], x: number, y: number): Map<string, number> {
  const near = new Map<string, number>();
  for (const p of points) {
    if (Math.hypot(x - p.pos[0], y - p.pos[1]) < SAME_PERSON_M) near.set(p.sensorId, (near.get(p.sensorId) ?? 0) + 1);
  }
  return near;
}

/** The same over the reports close to any of a group of tracks. */
export function reportsNear(points: readonly Detection[], ...group: readonly Track[]): Map<string, number> {
  const near = new Map<string, number>();
  for (const p of points) {
    if (!group.some((tr) => Math.hypot(tr.kf.x - p.pos[0], tr.kf.y - p.pos[1]) < SAME_PERSON_M)) continue;
    near.set(p.sensorId, (near.get(p.sensorId) ?? 0) + 1);
  }
  return near;
}
