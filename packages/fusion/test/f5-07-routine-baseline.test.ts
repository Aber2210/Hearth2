// F5-07 routine baseline learning, F6-12 adaptive thresholds from it, and F6-11 routine departures:
// a named resident's week of in-bed/active slots forms a baseline; thresholds then scale with it; being in bed
// in a normally active slot or up in a normally sleeping slot long enough raises routine-deviation.
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DEFAULT_ROUTINE_THRESHOLDS, DEFAULT_THRESHOLDS, createAnomalyMonitor, createFusion, createRoutineBaseline,
  type AnomalyEvent, type RoutineBaseline, type RoutineThresholds,
} from '@hearth/fusion';
import type { Detection } from '@hearth/spec';
import { demoScene, handPlan, point, view } from './drills.ts';

const scene = demoScene();
const plan = handPlan(scene);
const RESIDENT = scene.residents[0]!.id;

const short: Partial<RoutineThresholds> = { dayS: 100, slotS: 10, baselineDays: 7, minDayS: 5, minSlotS: 2 };

interface Profile {
  inBed: (slot: number, within: number) => boolean;
  active?: (slot: number, within: number) => boolean;
}

/** One logical day is 100 s with ten 10 s slots; `slot` is where the step falls. */
function learn(routine: RoutineBaseline, profile: Profile, days = 7, fromDay = 0): void {
  for (let d = fromDay; d < fromDay + days; d++) {
    for (let k = 0; k < 100; k++) {
      const slot = Math.floor(k / 10);
      const within = k % 10;
      const inBed = profile.inBed(slot, within);
      const speed = !inBed && (profile.active?.(slot, within) ?? false) ? 0.4 : 0;
      routine.observe([view({ id: 1, residentId: RESIDENT, inBed, speed })], d * 100 + k + 0.5, 1);
    }
  }
}

const routineEvents = (events: readonly AnomalyEvent[]): AnomalyEvent[] =>
  events.filter((e) => e.type === 'routine-deviation');

test('F5-07 baseline forms after seven complete observed days, slot by slot', () => {
  assert.deepEqual(DEFAULT_ROUTINE_THRESHOLDS, {
    slotS: 1800, dayS: 86400, baselineDays: 7, minDayS: 1800, minSlotS: 60,
    activeSlotMaxInBedShare: 0.2, sleepSlotMinInBedShare: 0.75, deviationHoldS: 1800, clearAfterS: 3,
    referenceInBedShare: 0.33, referenceActiveShare: 0.15, minScale: 0.5, maxScale: 2,
  });
  // Slots 0-1 in bed, 2-4 moving, 5-9 resting out of bed.
  const profile: Profile = { inBed: (slot) => slot <= 1, active: (slot) => slot >= 2 && slot <= 4 };
  const routine = createRoutineBaseline(scene, short);
  learn(routine, profile, 6);
  const early = routine.views()[0];
  assert.equal(early?.residentId, RESIDENT);
  assert.equal(early?.days, 5, 'six days recorded, the day in progress is not counted yet');
  assert.equal(early?.ready, false);
  assert.equal(early?.restScale, undefined);
  assert.equal(early?.activityScale, undefined);
  assert.equal(routine.adaptive(RESIDENT, { inBedS: 1000, immobilityS: 1000 }), undefined);
  assert.equal(early?.slots.length, 10);
  assert.equal(early?.slots[0]?.fromS, 0);

  learn(routine, profile, 1, 6);
  // Day 7 starts: the seven completed days (0-6) now form the baseline.
  routine.observe([view({ id: 1, residentId: RESIDENT, inBed: true, speed: 0 })], 700.5, 1);
  const b = routine.views()[0];
  assert.equal(b?.days, 7);
  assert.equal(b?.ready, true);
  assert.equal(b?.slots[0]?.samplesS, 70);
  assert.equal(b?.slots[0]?.inBedShare, 1);
  assert.equal(b?.slots[0]?.activeShare, 0);
  assert.equal(b?.slots[2]?.inBedShare, 0);
  assert.equal(b?.slots[2]?.activeShare, 1);
  assert.equal(b?.slots[9]?.inBedShare, 0);
  assert.ok(Math.abs((b?.slots[9]?.samplesS ?? 0) - 70) < 1e-9);
  assert.ok(Math.abs((b?.meanInBedShare ?? 0) - 0.2) < 1e-9);
  assert.ok(Math.abs((b?.meanActiveShare ?? 0) - 0.3) < 1e-9);
  assert.ok(Math.abs((b?.restScale ?? 0) - 0.2 / 0.33) < 1e-9);
  assert.equal(b?.activityScale, 0.5);

  // A day seen for less than minDayS does not count as an observed day.
  const sparse = createRoutineBaseline(scene, short);
  for (let k = 0; k < 4; k++) sparse.observe([view({ residentId: RESIDENT, inBed: true })], k + 0.5, 1);
  sparse.observe([view({ residentId: RESIDENT, inBed: false })], 100.5, 1);
  assert.equal(sparse.views()[0]?.days, 0, 'day 0 held only 4 s < minDayS');

  // The window keeps baselineDays days before the current one: two unseen days lapse readiness.
  const lapse = createRoutineBaseline(scene, short);
  learn(lapse, profile, 8);
  lapse.observe([view({ id: 1, residentId: RESIDENT, inBed: true })], 800.5, 1);
  assert.equal(lapse.views()[0]?.days, 7);
  assert.equal(lapse.views()[0]?.ready, true);
  lapse.observe([view({ id: 1, residentId: RESIDENT, inBed: true })], 1000.5, 1);
  const lapsed = lapse.views()[0];
  assert.equal(lapsed?.days, 5, 'days 0-2 were pruned and 8-9 were not observed');
  assert.equal(lapsed?.ready, false);
  assert.equal(lapse.adaptive(RESIDENT, { inBedS: 1000, immobilityS: 1000 }), undefined);

  // Reset forgets the baseline (privacy pause / engine reset).
  lapse.reset();
  assert.deepEqual(lapse.views(), []);
});

test('F6-12 adaptive thresholds scale with the resident baseline (both directions)', () => {
  const profile: Profile = { inBed: (slot) => slot <= 1, active: (slot) => slot >= 2 && slot <= 4 };
  const active = createRoutineBaseline(scene, short);
  learn(active, profile, 7);
  active.observe([view({ id: 1, residentId: RESIDENT, inBed: true })], 700.5, 1);
  const a = active.views()[0];
  assert.ok(Math.abs((a?.restScale ?? 0) - 0.2 / 0.33) < 1e-9);
  assert.equal(a?.activityScale, 0.5, 'moving 30% of the time halves the immobility limit');
  assert.deepEqual(active.adaptive(RESIDENT, { inBedS: 5000, immobilityS: 5000 }), {
    inBedS: Math.round(5000 * (0.2 / 0.33)), immobilityS: 2500,
  });
  assert.equal(active.adaptive(undefined, { inBedS: 5000, immobilityS: 5000 }), undefined);
  assert.equal(active.adaptive('r-other', { inBedS: 5000, immobilityS: 5000 }), undefined);

  // Mostly in bed (60%) and seldom moving (10%): both limits stretch, clamped at maxScale 2.
  const restfulProfile: Profile = { inBed: (slot) => slot <= 5, active: (slot) => slot === 6 };
  const restful = createRoutineBaseline(scene, short);
  learn(restful, restfulProfile, 7);
  restful.observe([view({ id: 1, residentId: RESIDENT, inBed: true })], 700.5, 1);
  const r = restful.views()[0];
  assert.ok(Math.abs((r?.restScale ?? 0) - 0.6 / 0.33) < 1e-9);
  assert.ok(Math.abs((r?.activityScale ?? 0) - 1.5) < 1e-9);
  assert.deepEqual(restful.adaptive(RESIDENT, { inBedS: 5000, immobilityS: 5000 }), {
    inBedS: Math.round(5000 * (0.6 / 0.33)), immobilityS: 7500,
  });
  const clamped = createRoutineBaseline(scene, { ...short, maxScale: 1.2 });
  learn(clamped, restfulProfile, 7);
  clamped.observe([view({ id: 1, residentId: RESIDENT, inBed: true })], 700.5, 1);
  assert.equal(clamped.views()[0]?.activityScale, 1.2);
  assert.equal(clamped.views()[0]?.restScale, 1.2);

  // The anomaly monitor applies the per-person limits to in-bed-too-long and immobility.
  const adaptiveOf = (track: { residentId?: string }) =>
    active.adaptive(track.residentId, { inBedS: 5000, immobilityS: 5000 });
  const scaled = createAnomalyMonitor(scene, { ...DEFAULT_THRESHOLDS, inBedS: 5000, immobilityS: 5000 });
  const plain = createAnomalyMonitor(scene, { ...DEFAULT_THRESHOLDS, inBedS: 5000, immobilityS: 5000 });
  const lying = view({ id: 1, residentId: RESIDENT, inBed: true, inBedForS: 4000, posture: 'lying' });
  const still = view({ id: 2, residentId: RESIDENT, inBed: false, stillForS: 2600 });
  const raised = scaled.update([lying, still], 'care', 5, true, adaptiveOf).filter((e) => e.phase === 'raised');
  assert.deepEqual(raised.map((e) => e.type).sort(), ['immobility', 'in-bed-too-long']);
  assert.ok(raised.find((e) => e.type === 'in-bed-too-long')?.evidence.some((line) => line.includes('1 小时')));
  assert.ok(raised.find((e) => e.type === 'immobility')?.evidence.some((line) => line.includes('42 分钟')));
  assert.deepEqual(plain.update([lying, still], 'care', 5).filter((e) => e.phase === 'raised'), [], 'base limits hold longer');
});

/** Seven days: slot 0 in bed (sleep), 1-4 up and still, slot 5 half in bed (neutral), 6-9 up and still. */
function threeDayProfile(routine: RoutineBaseline): void {
  learn(routine, { inBed: (slot, within) => slot === 0 || (slot === 5 && within < 5) }, 7);
}

test('F6-11 bed through a normally active slot raises routine-deviation, clears after getting up; neutral slots stay quiet', () => {
  const routine = createRoutineBaseline(scene, { ...short, deviationHoldS: 4, clearAfterS: 1 });
  threeDayProfile(routine);
  const events: AnomalyEvent[] = [];
  const track = view({ id: 1, residentId: RESIDENT, inBed: true, pos: [2, 4], roomId: 'living' });
  // Day 7, slot 1 (t = 710..719): baseline in-bed share there is 0.
  for (let t = 710; t < 714; t++) events.push(...routine.deviations([track], t));
  assert.deepEqual(routineEvents(events), [], 'held 3 s < deviationHoldS 4 s');
  events.push(...routine.deviations([track], 714));
  const raised = routineEvents(events).filter((e) => e.phase === 'raised');
  assert.equal(raised.length, 1);
  const alert = raised[0];
  assert.equal(alert?.id, 'routine-deviation:bed:1');
  assert.equal(alert?.severity, 'info');
  assert.equal(alert?.trackId, 1);
  assert.equal(alert?.residentId, RESIDENT);
  assert.equal(alert?.roomId, 'living');
  assert.deepEqual(alert?.pos, [2, 4]);
  assert.deepEqual(alert?.modalities, []);
  assert.ok(alert?.message.includes('李奶奶') && alert.message.includes('通常活动时段') && alert.message.includes('持续在床'));
  assert.ok(alert?.evidence.some((line) => line.includes('在床占比 0%') && line.includes('已连续在床 4 秒')));
  assert.ok(alert?.evidence.some((line) => line.includes('7 天窗口') && line.includes('70 秒')));

  events.push(...routine.deviations([track], 715));
  assert.equal(routineEvents(events).filter((e) => e.phase === 'raised').length, 1, 'no repeat while it holds');
  // Out of bed again: the departure stops and clears after clearAfterS.
  const up = view({ id: 1, residentId: RESIDENT, inBed: false, pos: [2, 4], roomId: 'living' });
  assert.deepEqual(routineEvents(routine.deviations([up], 717)), []);
  const cleared = routineEvents(routine.deviations([up], 718)).filter((e) => e.phase === 'cleared');
  assert.equal(cleared.length, 1);
  assert.equal(cleared[0]?.id, 'routine-deviation:bed:1');
  assert.ok(cleared[0]?.message.includes('作息恢复与个人基线一致'));
  assert.equal(cleared[0]?.evidence[0], '持续 3 秒', 'raised at 714, condition gone at 717');

  // Slot 5 is neutral (half in bed in the baseline): neither in bed nor up raises anything.
  const quiet: AnomalyEvent[] = [];
  for (let t = 850; t < 858; t++) quiet.push(...routine.deviations([track], t));
  for (let t = 860; t < 868; t++) quiet.push(...routine.deviations([up], t));
  assert.deepEqual(routineEvents(quiet), []);
});

test('F6-11 being up through a normally sleeping slot raises routine-deviation and clears back in bed; drop closes it', () => {
  const routine = createRoutineBaseline(scene, { ...short, deviationHoldS: 4, clearAfterS: 1 });
  threeDayProfile(routine);
  const up = view({ id: 2, residentId: RESIDENT, inBed: false, speed: 0 });
  const events: AnomalyEvent[] = [];
  // Day 7, slot 0 (t = 700..709): the baseline has the resident in bed the whole slot.
  for (let t = 700; t < 704; t++) events.push(...routine.deviations([up], t));
  assert.deepEqual(routineEvents(events), []);
  events.push(...routine.deviations([up], 704));
  const raised = routineEvents(events);
  assert.equal(raised.length, 1);
  assert.equal(raised[0]?.id, 'routine-deviation:awake:2');
  assert.equal(raised[0]?.type, 'routine-deviation');
  assert.equal(raised[0]?.severity, 'info');
  assert.ok(raised[0]?.message.includes('李奶奶') && raised[0].message.includes('通常睡眠时段') && raised[0].message.includes('持续未在床'));
  assert.ok(raised[0]?.evidence.some((line) => line.includes('在床占比 100%') && line.includes('已连续未在床 4 秒')));
  const inBed = view({ id: 2, residentId: RESIDENT, inBed: true });
  assert.deepEqual(routineEvents(routine.deviations([inBed], 705)), []);
  const cleared = routineEvents(routine.deviations([inBed], 706));
  assert.equal(cleared.length, 1);
  assert.equal(cleared[0]?.phase, 'cleared');
  assert.equal(cleared[0]?.id, 'routine-deviation:awake:2');
  assert.equal(cleared[0]?.evidence[0], '持续 1 秒', 'raised at 704, back in bed at 705');

  // Another night after day 7 is observed too (so the 7-day window stays full on day 8).
  const nightProfile = { inBed: (slot: number, within: number) => slot === 0 || (slot === 5 && within < 5) };
  learn(routine, nightProfile, 1, 7);
  const night2 = view({ id: 3, residentId: RESIDENT, inBed: false });
  assert.deepEqual(routineEvents(routine.deviations([night2], 800)), []);
  assert.equal(routineEvents(routine.deviations([night2], 804)).filter((e) => e.phase === 'raised').length, 1);
  const dropped = routine.drop(3, 805);
  assert.equal(dropped.length, 1);
  assert.equal(dropped[0]?.phase, 'cleared');
  assert.equal(dropped[0]?.id, 'routine-deviation:awake:3');
  assert.equal(dropped[0]?.message, '已看不到该人员，告警自动结束');
  assert.deepEqual(routine.drop(3, 806), [], 'already closed');
  assert.deepEqual(routineEvents(routine.deviations([], 807)), []);

  // Without a formed baseline (only six completed days) no departure is raised.
  const young = createRoutineBaseline(scene, { ...short, deviationHoldS: 4, clearAfterS: 1 });
  learn(young, { inBed: (slot, within) => slot === 0 || (slot === 5 && within < 5) }, 6);
  const none: AnomalyEvent[] = [];
  for (let t = 600; t < 612; t++) none.push(...young.deviations([view({ id: 4, residentId: RESIDENT, inBed: false })], t));
  assert.deepEqual(routineEvents(none), []);
});

test('F5-07/F6-11 engine learns the sole resident end to end and raises routine-deviation on day 7', () => {
  const thresholds: Partial<RoutineThresholds> = {
    dayS: 140, slotS: 20, baselineDays: 7, minDayS: 5, minSlotS: 2, deviationHoldS: 4, clearAfterS: 1,
  };
  const fusion = createFusion(scene, plan, { mode: 'care', routine: thresholds });
  const lying = (t: number): Detection => point('radar-bedroom', [5.2, 1.5], { t, posture: 'lying', heightM: 0.6 });
  const standing = (t: number): Detection => point('radar-bedroom', [5.2, 2.9], { t });
  const events: AnomalyEvent[] = [];
  // Days 0-6: lying in bed in slot 0 (0..20 s of each day), standing elsewhere.
  for (let i = 1; i <= 1959; i++) {
    const t = i * 0.5;
    const slot = Math.floor((t % 140) / 20);
    events.push(...fusion.step([slot === 0 ? lying(t) : standing(t)], t).anomalies);
  }
  const early = fusion.routineBaseline()[0];
  assert.equal(early?.residentId, RESIDENT);
  assert.equal(early?.days, 6);
  assert.equal(early?.ready, false);
  assert.deepEqual(routineEvents(events), []);

  // Day 7 begins; the seven completed days form the baseline.
  events.push(...fusion.step([lying(980)], 980).anomalies);
  const base = fusion.routineBaseline()[0];
  assert.equal(base?.ready, true);
  assert.equal(base?.days, 7);
  assert.equal(base?.slots.length, 7);
  assert.ok((base?.slots[0]?.inBedShare ?? 0) > 0.75, `slot 0 in-bed share ${base?.slots[0]?.inBedShare}`);
  assert.ok((base?.slots[1]?.inBedShare ?? 1) <= 0.2, `slot 1 in-bed share ${base?.slots[1]?.inBedShare}`);
  assert.equal(base?.activityScale, 2, 'standing still all week stretches the immobility limit');

  // Staying in bed through slot 1 (normally up) for deviationHoldS raises the departure.
  for (let i = 1961; i <= 2020; i++) {
    const t = i * 0.5;
    events.push(...fusion.step([lying(t)], t).anomalies);
  }
  const raised = routineEvents(events).filter((e) => e.phase === 'raised');
  assert.equal(raised.length, 1);
  assert.ok(raised[0]?.id.startsWith('routine-deviation:bed:'));
  assert.equal(raised[0]?.severity, 'info');
  assert.ok(raised[0]?.message.includes('李奶奶') && raised[0].message.includes('通常活动时段') && raised[0].message.includes('持续在床'));
  assert.ok((raised[0]?.t ?? 0) >= 1004 && (raised[0]?.t ?? 0) <= 1004.5, `raised at ${raised[0]?.t}`);

  // Reset / privacy forgets the learned baseline, and routine: false turns learning and departures off.
  fusion.reset();
  assert.deepEqual(fusion.routineBaseline(), []);
  const off = createFusion(scene, plan, { mode: 'care', routine: false });
  const offEvents: AnomalyEvent[] = [];
  for (let i = 1; i <= 40; i++) offEvents.push(...off.step([lying(i * 0.5)], i * 0.5).anomalies);
  assert.deepEqual(off.routineBaseline(), []);
  assert.deepEqual(routineEvents(offEvents), []);
  off.setMode('privacy');
  assert.deepEqual(off.routineBaseline(), []);
});
