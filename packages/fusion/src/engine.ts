// The fusion engine: turns what every sensor reported into tracked people and the anomalies on them (F5, F6).

import type { Modality } from '@hearth/catalog';
import type { Detection, Mode, Plan, Point, Scene } from '@hearth/spec';
import { DEFAULT_THRESHOLDS, createAnomalyMonitor, type FusionThresholds, type SensorBrief } from './anomaly.ts';
import { assignRows } from './associate.ts';
import {
  AMBIGUOUS_RATIO, ENTANGLED_M, GATE_MAX, MIN_CONFIDENCE, REVIVE_CONFIDENCE, SAME_PERSON_M, gateCost, gateSigma, inPolygon,
  inRect, reportRank, reportsAround, reportsNear, seenBy, sensorInfo, sigmaOfReport, type SensorInfo,
} from './gating.ts';
import {
  CONFIRM_HITS, CONFIRM_WITHIN_S, FORGET_AFTER_S, LOST_AFTER_S, PRECISE_SIGMA_M, RESTING_MPS, ageTrack, applyReport, createTrack,
  downSensors, identityOf, isNonHuman, makeCoarse, postureOf, sigmaOf, type Track,
} from './track.ts';
import {
  createSensorHealthMonitor, type HealthSensor, type SensorHealthThresholds, type SensorHealthView,
} from './health.ts';
import { createRoutineBaseline, type RoutineBaselineView, type RoutineThresholds } from './routine.ts';
import { neverAgoS, type AnomalyEvent, type FusionFrame, type TrackView } from './types.ts';

const MODALITY_LABEL: Record<Modality, string> = {
  rf: '射频', optical: '光学', acoustic: '声学', mechanical: '力学', electrical: '电场', structural: '结构',
};

/** Reports from a non-localising sensor with nobody in range must persist this long to count as a person. */
const ORPHAN_HOLD_S = 1.5;
/** Steps the evidence that two tracks are one person must hold (\`SAME_PERSON_M\` in gating.ts says how close). */
const SAME_PERSON_STEPS = 15;
/** Positions kept to judge whether someone has moved: one per step, 3 s at the default step. */
const TRAIL_STEPS = 30;

export interface FusionOptions {
  mode?: Mode;
  thresholds?: Partial<FusionThresholds>;
  /** Ignore low-height non-human tracks (pets) in anomaly rules; default true (F5-08). */
  suppressNonHuman?: boolean;
  /** Sensor health thresholds (F5-09), or false to turn health alerts off; on by default. */
  sensorHealth?: Partial<SensorHealthThresholds> | false;
  /** Routine baseline thresholds (F5-07, F6-11, F6-12), or false to turn learning and departures off; on by default. */
  routine?: Partial<RoutineThresholds> | false;
}

export interface Fusion {
  readonly mode: Mode;
  setMode(mode: Mode): void;
  /** Advance to time `t` with everything the sensors reported during the step. */
  step(detections: readonly Detection[], t: number): FusionFrame;
  /** Placement ids of doors that were passed on the latest step. */
  readonly doorEvents: readonly string[];
  /** Health of every placed sensor as of the latest step (F5-09). */
  sensorHealth(): SensorHealthView[];
  /** Learned routine baselines of named residents as of the latest step (F5-07). */
  routineBaseline(): RoutineBaselineView[];
  reset(): void;
}

export function createFusion(scene: Scene, plan: Plan, options: FusionOptions = {}): Fusion {
  const limits: FusionThresholds = { ...DEFAULT_THRESHOLDS, ...options.thresholds };
  const suppressNonHuman = options.suppressNonHuman ?? true;
  const sensors = new Map<string, SensorInfo>();
  for (const p of plan.placements) {
    const info = sensorInfo(scene, p);
    if (info) sensors.set(p.id, info);
  }
  const brief = (id: string): SensorBrief => {
    const tech = sensors.get(id)?.tech;
    return tech ? { name: tech.name, modality: MODALITY_LABEL[tech.modality] } : { name: '传感器', modality: '未知' };
  };
  const monitor = createAnomalyMonitor(scene, limits, brief);
  const health = options.sensorHealth === false
    ? undefined
    : createSensorHealthMonitor(
        [...sensors.values()].map((info): HealthSensor => ({
          id: info.id, name: info.tech.name, modality: MODALITY_LABEL[info.tech.modality], pos: info.pos, rateHz: info.tech.rateHz,
        })),
        options.sensorHealth ?? {},
      );
  const routine = options.routine === false ? undefined : createRoutineBaseline(scene, options.routine ?? {});
  let mode: Mode = options.mode ?? 'care';
  let tracks: Track[] = [];
  let nextId = 1;
  let lastT: number | undefined;
  /** The track that stands for the home's one resident, once that was plain enough to say. */
  let residentTrack: number | undefined;
  let doorEvents: string[] = [];
  /** Per non-localising sensor: since when it has kept reporting with nobody known in range. */
  const orphans = new Map<string, { sinceS: number; lastS: number }>();
  /** A gap in a sensor's reports this long breaks the run that would make it count as a person. */
  const ORPHAN_GAP_S = 0.6;

  const report = (tr: Track, d: Detection, t: number): void => {
    const info = sensors.get(d.sensorId);
    applyReport(
      tr, d, t, sigmaOfReport(info?.tech, d.confidence), d.kind === 'point' && info?.localises === true,
      info?.postureSkill ?? 0, info?.floorAware ?? false, info?.tech.tagged ? 3 : 1,
    );
    if (tr.state === 'lost') {
      // Back from silence on a position report: it has to prove again that someone is there, so that one stray
      // report does not bring back a person who has left.
      tr.state = 'tentative';
      tr.preciseHits = 0;
      tr.proveSinceS = t;
      tr.colocated.clear();
      tr.kf.vx = 0;
      tr.kf.vy = 0;
    }
  };

  /** Keep the track's timers current: how long it has been down, still, in bed, in a room, breathing oddly. */
  const refresh = (tr: Track, t: number, dt: number): void => {
    const posture = postureOf(tr);
    // Movement is judged by the ground covered over the last few seconds, not by the filter's velocity:
    // position noise alone reads as speed otherwise, and someone asleep is not going anywhere.
    tr.trail.push(tr.kf.x, tr.kf.y);
    if (tr.trail.length > 2 * TRAIL_STEPS) tr.trail.splice(0, tr.trail.length - 2 * TRAIL_STEPS);
    const spanS = Math.max(dt, ((tr.trail.length / 2) - 1) * dt);
    tr.speedSmooth = tr.coarse ? 0 : Math.hypot(tr.kf.x - (tr.trail[0] ?? tr.kf.x), tr.kf.y - (tr.trail[1] ?? tr.kf.y)) / spanS;
    const down = tr.heightKnown && tr.heightM < 0.4 && (posture === 'fallen' || posture === 'lying');
    // "Upright" is whatever is not a body on the floor: the moment this stops holding is the fall.
    if (!down) tr.lastUprightS = t;
    tr.downSinceS = down ? (tr.downSinceS ?? t) : undefined;
    if (tr.speedSmooth > RESTING_MPS) tr.stillSinceS = t;
    const onRest = scene.furniture.some((f) => f.lieOn && inRect(tr.kf.x, tr.kf.y, f.rect));
    if (onRest && (posture === 'lying' || posture === 'fallen')) {
      tr.inBedSinceS ??= t;
      tr.lastInBedS = t;
    } else {
      tr.inBedSinceS = undefined;
    }
    const rr = tr.vitals.rrBpm;
    const resting = rr !== undefined && tr.vitals.quality > 0.2 && tr.speedSmooth < RESTING_MPS;
    const keep = (holds: boolean, since: number | undefined): number | undefined => (holds ? (since ?? t) : undefined);
    tr.lowSinceS = keep(resting && rr < limits.apneaBpm, tr.lowSinceS);
    tr.slowSinceS = keep(resting && rr >= limits.apneaBpm && rr < limits.bradyBpm, tr.slowSinceS);
    tr.fastSinceS = keep(resting && rr > limits.tachyBpm, tr.fastSinceS);
    tr.strangerSinceS = keep(identityOf(tr) === 'stranger', tr.strangerSinceS);
    const room = scene.rooms.find((r) => inPolygon(tr.kf.x, tr.kf.y, r.polygon))?.id;
    if (room !== tr.roomId) {
      tr.roomId = room;
      tr.roomSinceS = t;
    }
  };

  const viewOf = (tr: Track, t: number): TrackView => {
    const held = (since: number | undefined): number => (since === undefined ? 0 : t - since);
    return {
      id: tr.id,
      pos: [tr.kf.x, tr.kf.y],
      vel: [tr.kf.vx, tr.kf.vy],
      speed: tr.coarse ? 0 : tr.speedSmooth,
      heightM: tr.heightKnown ? tr.heightM : 1,
      posture: postureOf(tr),
      identity: identityOf(tr),
      nonHuman: isNonHuman(tr),
      residentId: tr.residentId,
      confidence: tr.confidence,
      state: tr.state,
      sigmaM: Math.min(4, sigmaOf(tr)),
      sensors: [...tr.support.keys()],
      rrBpm: tr.vitals.rrBpm,
      hrBpm: tr.vitals.hrBpm,
      vitalQuality: tr.vitals.quality,
      inBed: tr.inBedSinceS !== undefined,
      roomId: tr.roomId,
      ageS: t - tr.bornS,
      downForS: held(tr.downSinceS),
      lowBreathingForS: held(tr.lowSinceS),
      fastBreathingForS: held(tr.fastSinceS),
      strangerForS: held(tr.strangerSinceS),
      stillForS: t - tr.stillSinceS,
      inBedForS: held(tr.inBedSinceS),
      roomForS: t - tr.roomSinceS,
      lastUprightAgoS: t - tr.lastUprightS,
      inBedAgoS: tr.lastInBedS === undefined ? neverAgoS : t - tr.lastInBedS,
      downSensors: downSensors(tr),
    };
  };

  const clearAll = (): void => {
    tracks = [];
    orphans.clear();
    residentTrack = undefined;
    lastT = undefined;
    doorEvents = [];
    monitor.reset();
    health?.reset();
    routine?.reset();
  };

  return {
    get mode() {
      return mode;
    },
    setMode(next: Mode) {
      // Privacy pause silences the engine: entering it forgets every track, condition and pending timer.
      if (next === 'privacy' && mode !== 'privacy') clearAll();
      mode = next;
    },
    get doorEvents() {
      return doorEvents;
    },
    sensorHealth() {
      return health ? health.views(lastT ?? 0) : [];
    },
    routineBaseline() {
      return routine ? routine.views() : [];
    },
    reset() {
      clearAll();
    },
    step(detections: readonly Detection[], t: number): FusionFrame {
      // Privacy pause: sensors are muted, so nothing reported can create tracks, door events or anomalies.
      if (mode === 'privacy') {
        clearAll();
        return { t, tracks: [], anomalies: [] };
      }
      const dt = lastT === undefined ? 0.1 : Math.min(1, Math.max(0.02, t - lastT));
      lastT = t;
      doorEvents = [];
      for (const tr of tracks) ageTrack(tr, t, dt);

      /** A track still proving itself that so far looks like a second reading of someone already tracked (see
       * step 3): it gets no share of the reports, so that it cannot starve the real one. */
      const isShadow = (tr: Track): boolean => {
        if (tr.state !== 'tentative') return false;
        for (const o of tracks) {
          if (o === tr || o.state === 'lost' || (tr.colocated.get(o.id) ?? 0) <= 0) continue;
          if (o.state === 'confirmed' || (o.state === 'tentative' && o.id < tr.id)) return true;
        }
        return false;
      };
      const twice = (near: Map<string, number>): boolean => [...near.values()].some((n) => n >= 2);

      // 1. Localising reports meet the tracks they belong to. They are placed in order of trustworthiness,
      //    so that a vague or faint one can never crowd out a real fix: a stray report is compatible with
      //    almost anywhere and must not be the reason a genuine one is left over as "someone new".
      const groups: Detection[][] = [[], [], [], []];
      for (const d of detections) if (d.kind === 'point') groups[reportRank(d)]!.push(d);
      const points = groups.flat();
      const at = (d: Detection): number => points.indexOf(d);
      const cost = tracks.map((tr) =>
        points.map((d) =>
          (tr.state === 'tentative' && gateSigma(d) > PRECISE_SIGMA_M) || (tr.state === 'lost' && d.confidence < REVIVE_CONFIDENCE)
            ? GATE_MAX
            : gateCost(tr, d, t),
        ),
      );
      // Who could own each report: tracks that have proved there is someone there, not a one-report outlier.
      const suitorsOf = (j: number) => {
        const ranked = cost
          .map((row, i) => ({ c: row[j] ?? GATE_MAX, tr: tracks[i] }))
          .filter((x): x is { c: number; tr: Track } => x.tr !== undefined && x.tr.state !== 'lost' && !x.tr.coarse && !isShadow(x.tr) && x.c < GATE_MAX && (x.tr.state === 'confirmed' || x.tr.preciseHits >= 2))
          .sort((x, y) => x.c - y.c);
        return ranked;
      };
      // The assignment is overruled only when another track could own the report nearly as well without
      // having one of its own that suits it better. Two people walking past each other are followed through
      // their approach this way; they are left alone, each coasting on its own velocity, only while they
      // overlap, when noise would decide which report is whose (F5-03).
      const contested = (d: Detection, owner: Track, given: Map<Track, number>): boolean => {
        const mine = cost[tracks.indexOf(owner)]?.[at(d)] ?? GATE_MAX;
        for (const s of suitorsOf(at(d))) {
          if (s.tr === owner) continue;
          if (s.c >= AMBIGUOUS_RATIO * mine) break;
          if (s.tr.state === 'confirmed' && owner.state === 'confirmed' && Math.hypot(s.tr.kf.x - owner.kf.x, s.tr.kf.y - owner.kf.y) < ENTANGLED_M) {
            return true;
          }
          const own = given.get(s.tr);
          if (own === undefined || own > s.c / AMBIGUOUS_RATIO) return true;
        }
        return false;
      };
      const taken = new Set<Detection>();
      /** The report each track was placed on this step: reports from other devices lie close to it. */
      const anchor = new Map<Track, Detection>();
      // Each group in turn, each time only for the tracks that found nothing better so far.
      for (const group of groups) {
        if (group.length === 0) continue;
        const rows = tracks.filter((tr) => !anchor.has(tr) && !isShadow(tr));
        const matrix = rows.map((tr) => group.map((d) => cost[tracks.indexOf(tr)]?.[at(d)] ?? GATE_MAX));
        const assignment = assignRows(matrix, GATE_MAX);
        /** What each track was given in this group, and at what cost. */
        const given = new Map<Track, number>();
        rows.forEach((tr, k) => {
          const c = matrix[k]?.[assignment[k] ?? -1] ?? GATE_MAX;
          if (c < GATE_MAX) given.set(tr, c);
        });
        rows.forEach((tr, k) => {
          const d = group[assignment[k] ?? -1];
          if (d === undefined || !given.has(tr)) return;
          taken.add(d);
          if (contested(d, tr, given)) return;
          anchor.set(tr, d);
          report(tr, d, t);
        });
      }
      // Second pass: one person seen by several devices leaves several reports. A report that lies close to a
      // track just placed on another device's report is that same person, not a new one, provided that track is
      // the only one so close: between two it could be either's. What is left is someone new, if it is precise
      // and certain enough to say so. Two reports from one device are two people: a device reports each person
      // once per frame.
      for (const d of [...groups[0]!, ...groups[1]!, ...groups[2]!]) {
        if (taken.has(d)) continue;
        // Judged by the device's own accuracy, not by how unsure this one report is: a stray low-confidence
        // report must not ride along on the strength of being vague.
        const reach = Math.min(2, Math.max(0.8, 4 * (sensors.get(d.sensorId)?.tech.sigmaM ?? 0.5)));
        const close = tracks.filter((tr) => anchor.has(tr) && Math.hypot(tr.kf.x - d.pos[0], tr.kf.y - d.pos[1]) <= reach);
        const owner = close.length === 1 ? close[0] : undefined;
        const first = owner === undefined ? undefined : anchor.get(owner);
        if (owner && first && first.sensorId !== d.sensorId && d.confidence >= 0.3) {
          taken.add(d);
          report(owner, d, t);
          continue;
        }
        if (d.confidence < MIN_CONFIDENCE || gateSigma(d) > PRECISE_SIGMA_M) continue;
        // Someone new only where the devices see more people than are tracked. A device reports each person
        // once per frame, so the most reports any one device gives nearby is the fewest people who are there.
        const fewest = Math.max(0, ...reportsAround(points, d.pos[0], d.pos[1]).values());
        const tracked = tracks.filter((tr) => tr.state !== 'lost' && !tr.coarse && Math.hypot(tr.kf.x - d.pos[0], tr.kf.y - d.pos[1]) < SAME_PERSON_M).length;
        if (tracked >= fewest) continue;
        const tr = createTrack(nextId++, d, t, sigmaOfReport(sensors.get(d.sensorId)?.tech, d.confidence), false);
        tracks.push(tr);
        anchor.set(tr, d);
        taken.add(d);
      }

      // 2. Reports that do not localise: attach them to the one person in the sensor's range.
      for (const d of detections) {
        if (d.kind === 'point') continue;
        if (d.kind === 'event') {
          doorEvents.push(d.sensorId);
          continue;
        }
        const info = sensors.get(d.sensorId);
        if (!info) continue;
        const shape = info.tech.coverage.type;
        const fits = (tr: Track): boolean =>
          shape === 'personal'
            ? d.residentId !== undefined && tr.residentId === d.residentId
            : shape === 'house'
              ? tr.state === 'confirmed' && !tr.coarse
              : seenBy(info, [tr.kf.x, tr.kf.y], Math.max(0.3, sigmaOf(tr)));
        // A track that has just gone silent counts too: a presence-only sensor in whose range it sits says it is still there.
        const candidates = tracks.filter((tr) => fits(tr) && (tr.state !== 'lost' || t - tr.lastHitS < FORGET_AFTER_S));
        if (candidates.length === 1 && candidates[0]) {
          // The one track in range is taken to be still there, as it was: a sensor that does not localise cannot
          // place anyone anew.
          if (candidates[0].state === 'lost') candidates[0].state = 'confirmed';
          report(candidates[0], d, t);
          orphans.delete(info.id);
          continue;
        }
        if (candidates.length > 0 || !Number.isFinite(info.reachM)) {
          orphans.delete(info.id);
          continue;
        }
        // Nobody known is in range. If it keeps happening without a gap, there is someone the localising
        // sensors have not caught; a stray report now and then is not a person.
        const run = orphans.get(info.id);
        const since = run === undefined || t - run.lastS > ORPHAN_GAP_S ? t : run.sinceS;
        orphans.set(info.id, { sinceS: since, lastS: t });
        if (t - since < ORPHAN_HOLD_S) continue;
        // A beam sensor points somewhere: the person is taken to be a little way into its field.
        const ahead = info.halfFovDeg === undefined ? 0 : Math.min(info.reachM, 2);
        const bearing = (info.yawDeg * Math.PI) / 180;
        const at: Point = [info.pos[0] + Math.cos(bearing) * ahead, info.pos[1] + Math.sin(bearing) * ahead];
        const tr = makeCoarse(nextId++, info.id, at, info.reachM, t);
        report(tr, d, t);
        tr.state = 'confirmed';
        tracks.push(tr);
        orphans.delete(info.id);
      }

      // 3. Are two tracks one person? One device reports each person once per frame, so a device reporting
      //    twice near them means two people. Otherwise two tracks fed by different devices are one person seen
      //    twice, and so are two tracks left unfed because the reports near them could not be split: a second
      //    person would have brought a second report from some device. The evidence builds while it holds.
      const shadowed = new Set<Track>();
      const fed = (tr: Track): number => [...tr.sensors.values()].reduce((x, y) => x + y, 0);
      for (let i = 0; i < tracks.length; i++) {
        const a = tracks[i];
        if (!a || a.state === 'lost' || a.coarse) continue;
        for (let j = i + 1; j < tracks.length; j++) {
          const b = tracks[j];
          if (!b || b.state === 'lost' || b.coarse) continue;
          const count = a.colocated.get(b.id) ?? 0;
          // Only one of them fed settles nothing: the crossing rule (step 1) leaves one without a report every
          // other step while they overlap.
          let next = count;
          if (Math.hypot(a.kf.x - b.kf.x, a.kf.y - b.kf.y) >= SAME_PERSON_M) next = Math.max(0, count - 1);
          else {
            const near = reportsNear(points, a, b);
            const fedA = fed(a);
            const fedB = fed(b);
            if (twice(near)) next = Math.max(0, count - 2);
            else if ((fedA > 0 && fedB > 0) || (fedA === 0 && fedB === 0 && near.size >= 2)) next = count + 1;
          }
          a.colocated.set(b.id, next);
          b.colocated.set(a.id, next);
          if (next === 0) continue;
          // The one still proving itself yields; of two such, the younger.
          if (a.state === 'tentative' && (b.state === 'confirmed' || b.id < a.id)) shadowed.add(a);
          else if (b.state === 'tentative' && (a.state === 'confirmed' || a.id < b.id)) shadowed.add(b);
        }
      }

      // 4. Life-cycle: tentative tracks must earn their place; confirmed ones survive a gap, then are forgotten.
      const kept: Track[] = [];
      const events: AnomalyEvent[] = [];
      for (const tr of tracks) {
        if (tr.state === 'tentative') {
          // A track that so far looks like a second reading of someone already tracked does not get to confirm.
          if (tr.preciseHits >= CONFIRM_HITS && !shadowed.has(tr)) tr.state = 'confirmed';
          else if (t - tr.proveSinceS > CONFIRM_WITHIN_S) continue;
        } else if (tr.state === 'confirmed' && t - tr.lastHitS > LOST_AFTER_S) {
          tr.state = 'lost';
          tr.kf.vx = 0;
          tr.kf.vy = 0;
        }
        if (tr.state === 'lost' && t - tr.lastHitS > FORGET_AFTER_S) {
          events.push(...monitor.drop(tr.id, t));
          if (routine) events.push(...routine.drop(tr.id, t));
          continue;
        }
        kept.push(tr);
      }
      // 5. Keep the better-known of two tracks that have for a while looked like one person.
      const dead = new Set<Track>();
      const absorbs = (a: Track, b: Track): boolean =>
        a.coarse && !b.coarse && a.sensor !== undefined && sensors.has(a.sensor) && seenBy(sensors.get(a.sensor)!, [b.kf.x, b.kf.y]);
      for (let i = 0; i < kept.length; i++) {
        const a = kept[i];
        if (!a || dead.has(a)) continue;
        for (let j = i + 1; j < kept.length; j++) {
          const b = kept[j];
          if (!b || dead.has(b) || a.state === 'lost' || b.state === 'lost') continue;
          if (absorbs(a, b)) {
            dead.add(a);
            break;
          }
          if (absorbs(b, a)) {
            dead.add(b);
            continue;
          }
          if ((a.colocated.get(b.id) ?? 0) < SAME_PERSON_STEPS) continue;
          const victim: Track = a.state !== b.state ? (a.state === 'tentative' ? a : b) : a.hits < b.hits ? a : b;
          dead.add(victim);
          events.push(...monitor.drop(victim.id, t));
          if (routine) events.push(...routine.drop(victim.id, t));
          if (victim === a) break;
        }
      }
      tracks = kept.filter((tr) => !dead.has(tr));
      for (const tr of tracks) refresh(tr, t, dt);
      const views = tracks.filter((tr) => tr.state !== 'lost').map((tr) => viewOf(tr, t));
      // One resident in the home and one person in it who is not known to be anyone else: naming the alert after
      // the resident is the fair reading. Nobody is named that way while the home is armed: whoever is here then
      // is a stranger until a tag says otherwise. The name stays with the track that earned it, so that someone
      // else turning up does not take it over.
      const sole = scene.residents[0];
      if (sole !== undefined && scene.residents.length === 1 && mode !== 'away') {
        if (residentTrack !== undefined && !views.some((x) => x.id === residentTrack && !x.nonHuman)) residentTrack = undefined;
        const established = views.filter((x) => x.state === 'confirmed' && !x.nonHuman);
        if (residentTrack === undefined && established.length === 1 && established[0]?.identity !== 'stranger') {
          residentTrack = established[0]?.id;
        }
        for (const x of views) if (x.id === residentTrack && !x.nonHuman && x.identity !== 'stranger') x.residentId = sole.id;
      }
      routine?.observe(views, t, dt);
      const alertTracks = suppressNonHuman ? views.filter((x) => !x.nonHuman) : views;
      const adaptiveOf = routine
        ? (x: TrackView) => routine.adaptive(x.residentId, { inBedS: limits.inBedS, immobilityS: limits.immobilityS })
        : undefined;
      events.push(...monitor.update(alertTracks, mode, t, true, adaptiveOf));
      if (routine) events.push(...routine.deviations(alertTracks, t));
      if (health) events.push(...health.step(detections, t));
      return { t, tracks: views, anomalies: events };
    },
  };
}
