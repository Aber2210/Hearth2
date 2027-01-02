// F7-01 分级：提示 / 警告 / 严重 / 紧急，每类异常落在 SRS 规定的级别上。
import assert from 'node:assert/strict';
import test from 'node:test';
import { createAnomalyMonitor, DEFAULT_THRESHOLDS, SEVERITIES, type AnomalyEvent } from '@hearth/fusion';
import { DRILLS } from '@hearth/spec';
import { demoScene, events, handPlan, play, view } from './drills.ts';

const scene = demoScene();

test('F7-01 someone unaccounted for while the home is armed is critical within seconds, and it closes when they leave', () => {
  const steps = play(scene, handPlan(scene), DRILLS[2]!, 1);
  const raised = events(steps, 'raised');
  assert.deepEqual(raised.map((e) => e.type), ['intrusion']);
  assert.equal(raised[0]?.severity, 'critical');
  assert.ok((raised[0]?.t ?? 99) < 6, `raised at ${raised[0]?.t}`);
  assert.ok(raised[0]?.message.includes('布防'));
  assert.equal(raised[0]?.residentId, undefined, 'a stranger is not named after the resident');
  const cleared = events(steps, 'cleared');
  assert.equal(cleared.length, 1);
  assert.equal(cleared[0]?.severity, 'info');
  assert.ok((cleared[0]?.t ?? 0) > 90, `cleared at ${cleared[0]?.t}`);
});

test('F7-01 severities run from a note to an emergency', () => {
  assert.deepEqual(SEVERITIES, ['info', 'warning', 'severe', 'critical']);
});

/** Run one track past a fresh monitor for `seconds`; returns everything the monitor raised. */
const raised = (make: (t: number) => ReturnType<typeof view>, seconds: number): AnomalyEvent[] => {
  const monitor = createAnomalyMonitor(scene, DEFAULT_THRESHOLDS);
  const out: AnomalyEvent[] = [];
  for (let k = 1; k <= seconds * 10; k++) out.push(...monitor.update([make(k / 10)], 'care', k / 10));
  return out.filter((e) => e.phase === 'raised');
};

test('F7-01 a fall is severe, a stranger at home in care mode is not reported, hours without movement a note', () => {
  const fall = raised((t) => view({ heightM: 0.2, posture: 'fallen', downForS: t, lastUprightAgoS: t }), 3);
  assert.deepEqual(fall.map((e) => [e.type, e.severity]), [['fall', 'severe']]);
  // SRS §5: care mode never reports strangers (changed on purpose in WU-276). The night row neither requires
  // nor forbids the warning, so night keeps it until the SRS says more.
  assert.deepEqual(raised((t) => view({ identity: 'stranger', strangerForS: t }), 3), []);
  const nightMonitor = createAnomalyMonitor(scene, DEFAULT_THRESHOLDS);
  const atNight: AnomalyEvent[] = [];
  for (let k = 1; k <= 60; k++) atNight.push(...nightMonitor.update([view({ identity: 'stranger', strangerForS: k / 10, ageS: k / 10 })], 'night', k / 10));
  const nightStranger = atNight.find((e) => e.phase === 'raised');
  assert.deepEqual([nightStranger?.type, nightStranger?.severity], ['stranger', 'warning']);
  assert.ok(nightStranger?.message.includes('陌生人'));
  const monitor = createAnomalyMonitor(scene, { ...DEFAULT_THRESHOLDS, immobilityS: 30, inBedS: 40, toiletS: 15 });
  const notes: AnomalyEvent[] = [];
  for (let k = 1; k <= 310; k++) notes.push(...monitor.update([view({ stillForS: k / 10 })], 'care', k / 10));
  assert.deepEqual(notes.filter((e) => e.phase === 'raised').map((e) => [e.type, e.severity]), [['immobility', 'info']]);
});

test('F7-01 disarming while an intrusion is raised closes that intrusion instead of dropping it silently (WU-275)', () => {
  const monitor = createAnomalyMonitor(scene, DEFAULT_THRESHOLDS);
  const stranger = (t: number): ReturnType<typeof view> => view({ identity: 'stranger', strangerForS: t, ageS: t });
  const armed: AnomalyEvent[] = [];
  for (let k = 1; k <= 150; k++) armed.push(...monitor.update([stranger(k / 10)], 'away', k / 10));
  const intrusion = armed.filter((e) => e.type === 'intrusion' && e.phase === 'raised');
  assert.equal(intrusion.length, 1, 'the stranger is an intrusion while the home is armed');
  const after: AnomalyEvent[] = [];
  for (let k = 151; k <= 150 + DEFAULT_THRESHOLDS.clearAfterS * 10 + 40; k++) after.push(...monitor.update([stranger(k / 10)], 'care', k / 10));
  const closed = after.filter((e) => e.type === 'intrusion' && e.phase === 'cleared');
  assert.deepEqual(closed.map((e) => e.id), [intrusion[0]?.id], 'disarming emits a cleared intrusion for the same track');
});

test('F7-01 away mode turns vital-sign alerts off and ends a raised fall saying the mode changed (WU-276)', () => {
  const fallen = (t: number): ReturnType<typeof view> => view({ heightM: 0.2, posture: 'fallen', downForS: t, lastUprightAgoS: t });
  const monitor = createAnomalyMonitor(scene, DEFAULT_THRESHOLDS);
  const inCare: AnomalyEvent[] = [];
  for (let k = 1; k <= 60; k++) inCare.push(...monitor.update([fallen(k / 10)], 'care', k / 10));
  const fall = inCare.find((e) => e.type === 'fall' && e.phase === 'raised');
  assert.ok(fall, 'the fall is raised in care mode');
  const away: AnomalyEvent[] = [];
  for (let k = 61; k <= 60 + DEFAULT_THRESHOLDS.clearAfterS * 10 + 40; k++) away.push(...monitor.update([fallen(k / 10)], 'away', k / 10));
  assert.deepEqual(away.filter((e) => ['fall', 'apnea', 'bradypnea', 'tachypnea'].includes(e.type) && e.phase !== 'cleared'), [], 'no vital-sign alert while the home is armed');
  const cleared = away.filter((e) => e.type === 'fall' && e.phase === 'cleared');
  assert.deepEqual(cleared.map((e) => e.id), [fall.id], 'the raised fall is ended, not left open');
  assert.match(cleared[0]?.message ?? '', /离家/, 'the clearing says the mode changed');
});
