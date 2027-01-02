// Routine baseline learning (F5-07), per-resident adaptive thresholds (F6-12) and routine departures (F6-11):
// what each named resident's days usually look like, slot by slot, and when a day strays from that habit.

import type { Scene } from '@hearth/spec';
import { RESTING_MPS } from './track.ts';
import type { AnomalyEvent, TrackView } from './types.ts';

export interface RoutineThresholds {
  /** Length of one time-of-day slot in seconds (default 1800 = 30 min). */
  slotS: number;
  /** Length of a logical day in seconds (default 86400). */
  dayS: number;
  /** Observed days needed in the window before the baseline is formed (default 7). */
  baselineDays: number;
  /** Observed seconds in a day for it to count as an observed day (default 1800 s). */
  minDayS: number;
  /** Observed seconds in a slot across the window before its shares are trusted (default 60 s). */
  minSlotS: number;
  /** Slot in-bed share at or below which the resident is normally up (default 0.2). */
  activeSlotMaxInBedShare: number;
  /** Slot in-bed share at or above which the resident is normally asleep (default 0.75). */
  sleepSlotMinInBedShare: number;
  /** Continuous departure from the slot's habit before a departure is raised (default 1800 s). */
  deviationHoldS: number;
  /** A raised departure clears this long after it stops holding (default 3 s). */
  clearAfterS: number;
  /** Whole-window in-bed share the default in-bed limit is scaled against (default 0.33). */
  referenceInBedShare: number;
  /** Whole-window moving share the default immobility limit is scaled against (default 0.15). */
  referenceActiveShare: number;
  /** Bounds on both threshold scales (default 0.5 and 2). */
  minScale: number;
  maxScale: number;
}

export const DEFAULT_ROUTINE_THRESHOLDS: RoutineThresholds = {
  slotS: 1800,
  dayS: 86400,
  baselineDays: 7,
  minDayS: 1800,
  minSlotS: 60,
  activeSlotMaxInBedShare: 0.2,
  sleepSlotMinInBedShare: 0.75,
  deviationHoldS: 1800,
  clearAfterS: 3,
  referenceInBedShare: 0.33,
  referenceActiveShare: 0.15,
  minScale: 0.5,
  maxScale: 2,
};

export interface RoutineSlotView {
  slot: number;
  /** Start of this slot in seconds of the logical day. */
  fromS: number;
  /** Observed seconds in this slot across the observed days. */
  samplesS: number;
  /** Share of the observed time in bed; undefined when the slot has too few samples. */
  inBedShare?: number;
  /** Share of the observed time moving; undefined when the slot has too few samples. */
  activeShare?: number;
}

export interface RoutineBaselineView {
  residentId: string;
  /** Observed days in the window (each with at least `minDayS` seen). */
  days: number;
  /** True once the window holds at least `baselineDays` observed days. */
  ready: boolean;
  slots: RoutineSlotView[];
  meanInBedShare?: number;
  meanActiveShare?: number;
  /** Whole-window in-bed scale and moving scale applied to the default limits when ready. */
  restScale?: number;
  activityScale?: number;
}

export interface RoutineAdaptiveThresholds {
  inBedS: number;
  immobilityS: number;
}

export interface RoutineBaseline {
  /** Learn from this step's tracks; `dt` is the seconds this step stands for. */
  observe(tracks: readonly TrackView[], t: number, dt: number): void;
  /** Departures from the learned habits on this step (F6-11). */
  deviations(tracks: readonly TrackView[], t: number): AnomalyEvent[];
  /** A track is gone for good: close its open departures, saying so. */
  drop(trackId: number, t: number): AnomalyEvent[];
  /** Scaled per-resident limits; undefined until the baseline is formed (F6-12). */
  adaptive(residentId: string | undefined, base: RoutineAdaptiveThresholds): RoutineAdaptiveThresholds | undefined;
  /** Baseline summaries for every resident seen in the window. */
  views(): RoutineBaselineView[];
  /** Forget everything learned and every open departure (privacy pause, reset). */
  reset(): void;
}

interface DayRecord {
  present: Float64Array;
  inBed: Float64Array;
  active: Float64Array;
  totalS: number;
}

interface Summary {
  days: number;
  present: Float64Array;
  inBed: Float64Array;
  active: Float64Array;
  totalPresent: number;
  meanInBedShare?: number;
  meanActiveShare?: number;
  restScale?: number;
  activityScale?: number;
}

interface ResidentRecord {
  id: string;
  days: Map<number, DayRecord>;
  cache?: Summary;
  cacheDay?: number;
}

interface Condition {
  sinceT?: number;
  raisedT?: number;
  goneSinceT?: number;
  name?: string;
  trackId?: number;
  pos?: [number, number];
  roomId?: string;
  residentId?: string;
}

interface Detail {
  x: TrackView;
  name: string;
  share: number;
  samplesS: number;
  days: number;
}

const num = (v: number | undefined, fallback: number): number => (v !== undefined && Number.isFinite(v) ? v : fallback);
const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);
const hhmm = (s: number): string => {
  const total = Math.max(0, Math.floor(s / 60));
  return `${String(Math.floor(total / 60) % 24).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
};

export function createRoutineBaseline(scene: Scene, thresholds: Partial<RoutineThresholds> = {}): RoutineBaseline {
  const D = DEFAULT_ROUTINE_THRESHOLDS;
  const slotS = Math.max(1, num(thresholds.slotS, D.slotS));
  const dayS = Math.max(slotS, num(thresholds.dayS, D.dayS));
  const slots = Math.max(1, Math.floor(dayS / slotS));
  const baselineDays = Math.max(1, Math.floor(num(thresholds.baselineDays, D.baselineDays)));
  const minScale = Math.max(0, num(thresholds.minScale, D.minScale));
  const maxScale = Math.max(minScale, num(thresholds.maxScale, D.maxScale));
  const limits: RoutineThresholds = {
    slotS,
    dayS,
    baselineDays,
    minDayS: Math.max(0, num(thresholds.minDayS, D.minDayS)),
    minSlotS: Math.max(0, num(thresholds.minSlotS, D.minSlotS)),
    activeSlotMaxInBedShare: clamp(num(thresholds.activeSlotMaxInBedShare, D.activeSlotMaxInBedShare), 0, 1),
    sleepSlotMinInBedShare: clamp(num(thresholds.sleepSlotMinInBedShare, D.sleepSlotMinInBedShare), 0, 1),
    deviationHoldS: Math.max(0, num(thresholds.deviationHoldS, D.deviationHoldS)),
    clearAfterS: Math.max(0, num(thresholds.clearAfterS, D.clearAfterS)),
    referenceInBedShare: Math.max(0, num(thresholds.referenceInBedShare, D.referenceInBedShare)),
    referenceActiveShare: Math.max(0, num(thresholds.referenceActiveShare, D.referenceActiveShare)),
    minScale,
    maxScale,
  };

  const residents = new Map<string, ResidentRecord>();
  const conditions = new Map<string, Condition>();
  let lastT: number | undefined;

  const dayOf = (t: number): number => Math.floor(t / limits.dayS);
  const slotOf = (t: number): number => {
    const tod = ((t % limits.dayS) + limits.dayS) % limits.dayS;
    return Math.min(slots - 1, Math.floor(tod / limits.slotS));
  };

  const prune = (rec: ResidentRecord, day: number): void => {
    for (const d of [...rec.days.keys()]) {
      if (day - d > baselineDays) {
        rec.days.delete(d);
        rec.cache = undefined;
      }
    }
  };
  const pruneAll = (day: number): void => {
    for (const rec of residents.values()) prune(rec, day);
  };

  /** Shares come from completed days only: the day in progress is being judged against them, not added to them. */
  const summarize = (rec: ResidentRecord, currentDay: number | undefined): Summary => {
    const empty = (): Summary => ({
      days: 0, present: new Float64Array(slots), inBed: new Float64Array(slots), active: new Float64Array(slots), totalPresent: 0,
    });
    if (currentDay === undefined) return empty();
    if (rec.cache && rec.cacheDay === currentDay) return rec.cache;
    const present = new Float64Array(slots);
    const inBed = new Float64Array(slots);
    const active = new Float64Array(slots);
    let days = 0;
    for (const [day, d] of rec.days) {
      if (day === currentDay || d.totalS < limits.minDayS) continue;
      days += 1;
      for (let i = 0; i < slots; i++) {
        present[i] = (present[i] ?? 0) + (d.present[i] ?? 0);
        inBed[i] = (inBed[i] ?? 0) + (d.inBed[i] ?? 0);
        active[i] = (active[i] ?? 0) + (d.active[i] ?? 0);
      }
    }
    let totalPresent = 0;
    let totalInBed = 0;
    let totalActive = 0;
    for (let i = 0; i < slots; i++) {
      totalPresent += present[i] ?? 0;
      totalInBed += inBed[i] ?? 0;
      totalActive += active[i] ?? 0;
    }
    const out: Summary = { days, present, inBed, active, totalPresent };
    if (totalPresent > 0) {
      const meanInBed = totalInBed / totalPresent;
      const meanActive = totalActive / totalPresent;
      out.meanInBedShare = meanInBed;
      out.meanActiveShare = meanActive;
      const refIn = limits.referenceInBedShare > 0 ? limits.referenceInBedShare : 1;
      const refAct = limits.referenceActiveShare > 0 ? limits.referenceActiveShare : 1;
      out.restScale = clamp(meanInBed / refIn, limits.minScale, limits.maxScale);
      out.activityScale = clamp(refAct / Math.max(0.02, meanActive), limits.minScale, limits.maxScale);
    }
    rec.cache = out;
    rec.cacheDay = currentDay;
    return out;
  };

  const nameOf = (residentId: string | undefined): string =>
    (residentId !== undefined ? scene.residents.find((r) => r.id === residentId)?.name : undefined) ?? '有人';

  const roll = (id: string, kind: 'bed' | 'awake', t: number, detail?: Detail): AnomalyEvent[] => {
    const c = conditions.get(id) ?? {};
    if (detail) {
      c.goneSinceT = undefined;
      c.sinceT ??= t;
      c.name = detail.name;
      c.trackId = detail.x.id;
      const pos: [number, number] = [detail.x.pos[0], detail.x.pos[1]];
      c.pos = pos;
      c.roomId = detail.x.roomId;
      c.residentId = detail.x.residentId;
      const held = t - c.sinceT;
      if (c.raisedT === undefined && held >= limits.deviationHoldS) {
        c.raisedT = t;
        conditions.set(id, c);
        const fromS = slotOf(t) * limits.slotS;
        const windowText = `${hhmm(fromS)}–${hhmm(Math.min(limits.dayS, fromS + limits.slotS))}`;
        const when = kind === 'bed' ? '通常活动时段' : '通常睡眠时段';
        const doing = kind === 'bed' ? '持续在床' : '持续未在床';
        const rule = kind === 'bed'
          ? `个人基线下该时段在床占比 ${Math.round(detail.share * 100)}%（≤ ${Math.round(limits.activeSlotMaxInBedShare * 100)}%），已连续在床 ${Math.round(held)} 秒（阈值 ${Math.round(limits.deviationHoldS)} 秒）`
          : `个人基线下该时段在床占比 ${Math.round(detail.share * 100)}%（≥ ${Math.round(limits.sleepSlotMinInBedShare * 100)}%），已连续未在床 ${Math.round(held)} 秒（阈值 ${Math.round(limits.deviationHoldS)} 秒）`;
        return [{
          id, type: 'routine-deviation', severity: 'info', phase: 'raised', t,
          trackId: c.trackId, pos, roomId: c.roomId, residentId: c.residentId,
          message: `${detail.name}在${when}（${windowText}）${doing}`,
          evidence: [`规则：${rule}`, `基线：${detail.days} 天窗口、该时段累计在场 ${Math.round(detail.samplesS)} 秒`],
          modalities: [],
          advice: '打电话问问近况；连续几天偏离再做记录或咨询医生',
        }];
      }
      conditions.set(id, c);
      return [];
    }
    if (c.raisedT === undefined) {
      conditions.delete(id);
      return [];
    }
    c.goneSinceT ??= t;
    if (t - c.goneSinceT < limits.clearAfterS) {
      conditions.set(id, c);
      return [];
    }
    conditions.delete(id);
    return [{
      id, type: 'routine-deviation', severity: 'info', phase: 'cleared', t,
      trackId: c.trackId, pos: c.pos, roomId: c.roomId, residentId: c.residentId,
      message: `${c.name ?? '有人'}作息恢复与个人基线一致`,
      evidence: [`持续 ${Math.round(c.goneSinceT - (c.raisedT ?? c.goneSinceT))} 秒`], modalities: [],
    }];
  };

  return {
    reset(): void {
      residents.clear();
      conditions.clear();
      lastT = undefined;
    },

    observe(tracks: readonly TrackView[], t: number, dt: number): void {
      if (!(dt > 0) || !Number.isFinite(dt) || !Number.isFinite(t)) return;
      lastT = t;
      const day = dayOf(t);
      const slot = slotOf(t);
      pruneAll(day);
      const seen = new Set<string>();
      for (const x of tracks) {
        if (x.state !== 'confirmed' || x.nonHuman) continue;
        const id = x.residentId;
        if (id === undefined || seen.has(id)) continue;
        seen.add(id);
        let rec = residents.get(id);
        if (!rec) {
          rec = { id, days: new Map() };
          residents.set(id, rec);
        }
        let d = rec.days.get(day);
        if (!d) {
          d = {
            present: new Float64Array(slots), inBed: new Float64Array(slots), active: new Float64Array(slots), totalS: 0,
          };
          rec.days.set(day, d);
        }
        d.present[slot] = (d.present[slot] ?? 0) + dt;
        d.totalS += dt;
        if (x.inBed) d.inBed[slot] = (d.inBed[slot] ?? 0) + dt;
        else if (x.speed > RESTING_MPS) d.active[slot] = (d.active[slot] ?? 0) + dt;
        rec.cache = undefined;
      }
    },

    deviations(tracks: readonly TrackView[], t: number): AnomalyEvent[] {
      lastT = t;
      pruneAll(dayOf(t));
      const slot = slotOf(t);
      const out: AnomalyEvent[] = [];
      const activeIds = new Set<string>();
      for (const x of tracks) {
        if (x.state !== 'confirmed' || x.nonHuman || x.residentId === undefined) continue;
        const rec = residents.get(x.residentId);
        if (!rec) continue;
        const s = summarize(rec, dayOf(t));
        if (s.days < limits.baselineDays) continue;
        const samples = s.present[slot] ?? 0;
        if (samples <= 0 || samples < limits.minSlotS) continue;
        const share = (s.inBed[slot] ?? 0) / samples;
        if (x.inBed && share <= limits.activeSlotMaxInBedShare) {
          const id = `routine-deviation:bed:${x.id}`;
          activeIds.add(id);
          out.push(...roll(id, 'bed', t, { x, name: nameOf(x.residentId), share, samplesS: samples, days: s.days }));
        } else if (!x.inBed && share >= limits.sleepSlotMinInBedShare) {
          const id = `routine-deviation:awake:${x.id}`;
          activeIds.add(id);
          out.push(...roll(id, 'awake', t, { x, name: nameOf(x.residentId), share, samplesS: samples, days: s.days }));
        }
      }
      for (const id of [...conditions.keys()]) {
        if (activeIds.has(id)) continue;
        out.push(...roll(id, id.startsWith('routine-deviation:bed:') ? 'bed' : 'awake', t));
      }
      return out;
    },

    drop(trackId: number, t: number): AnomalyEvent[] {
      const out: AnomalyEvent[] = [];
      const suffix = `:${trackId}`;
      for (const [id, c] of conditions) {
        if (!id.endsWith(suffix) || c.raisedT === undefined) continue;
        conditions.delete(id);
        out.push({
          id, type: 'routine-deviation', severity: 'info', phase: 'cleared', t,
          trackId: c.trackId, pos: c.pos, roomId: c.roomId, residentId: c.residentId,
          message: '已看不到该人员，告警自动结束', evidence: ['目标离开监测范围'], modalities: [],
        });
      }
      return out;
    },

    adaptive(residentId, base): RoutineAdaptiveThresholds | undefined {
      if (residentId === undefined) return undefined;
      const rec = residents.get(residentId);
      if (!rec) return undefined;
      const s = summarize(rec, lastT === undefined ? undefined : dayOf(lastT));
      if (s.days < limits.baselineDays || s.restScale === undefined || s.activityScale === undefined) return undefined;
      return {
        inBedS: Math.max(1, Math.round(base.inBedS * s.restScale)),
        immobilityS: Math.max(1, Math.round(base.immobilityS * s.activityScale)),
      };
    },

    views(): RoutineBaselineView[] {
      const currentDay = lastT === undefined ? undefined : dayOf(lastT);
      if (currentDay !== undefined) pruneAll(currentDay);
      return [...residents.values()].map((rec) => {
        const s = summarize(rec, currentDay);
        const ready = s.days >= limits.baselineDays;
        const slotsView: RoutineSlotView[] = [];
        for (let slot = 0; slot < slots; slot++) {
          const samplesS = s.present[slot] ?? 0;
          const usable = samplesS > 0 && samplesS >= limits.minSlotS;
          slotsView.push({
            slot, fromS: slot * limits.slotS, samplesS,
            inBedShare: usable ? (s.inBed[slot] ?? 0) / samplesS : undefined,
            activeShare: usable ? (s.active[slot] ?? 0) / samplesS : undefined,
          });
        }
        return {
          residentId: rec.id, days: s.days, ready, slots: slotsView,
          meanInBedShare: s.meanInBedShare, meanActiveShare: s.meanActiveShare,
          restScale: ready ? s.restScale : undefined, activityScale: ready ? s.activityScale : undefined,
        };
      });
    },
  };
}
