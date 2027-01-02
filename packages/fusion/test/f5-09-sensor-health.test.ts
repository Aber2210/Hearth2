// F5-09 sensor health management: a sensor that falls silent after reporting raises a sensor-offline alert and
// closes when it reports again; a sensor flooding frames or sending malformed reports raises sensor-abnormal
// (and clears once its stream is healthy again); never-seen sensors stay quiet and health can be turned off.
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DEFAULT_HEALTH_THRESHOLDS, createFusion, createSensorHealthMonitor, isMalformedReport,
  type AnomalyEvent, type SensorHealthThresholds,
} from '@hearth/fusion';
import type { Detection } from '@hearth/spec';
import { demoScene, handPlan, point } from './drills.ts';

const scene = demoScene();
const plan = handPlan(scene);
const health = (events: readonly AnomalyEvent[]): AnomalyEvent[] =>
  events.filter((e) => e.type === 'sensor-offline' || e.type === 'sensor-abnormal');

test('F5-09 defaults and malformed-report judgement', () => {
  assert.deepEqual(DEFAULT_HEALTH_THRESHOLDS, {
    offlineAfterS: 600, windowS: 60, maxFrameRateFactor: 3, maxInvalidRatio: 0.5,
    minSamples: 5, holdS: 5, clearAfterS: 3,
  });
  const good = point('radar-living', [1.8, 5.8]);
  assert.equal(isMalformedReport(good), false);
  assert.equal(isMalformedReport({ ...good, pos: [Number.NaN, 5.8] }), true, 'non-finite position');
  assert.equal(isMalformedReport({ ...good, confidence: 1.2 }), true, 'confidence above 1');
  assert.equal(isMalformedReport({ ...good, confidence: -0.1 }), true, 'negative confidence');
  assert.equal(isMalformedReport({ ...good, heightM: 4 }), true, 'body point above 3 m');
  assert.equal(isMalformedReport({ ...good, vital: { quality: 2 } }), true, 'vital quality above 1');
  assert.equal(isMalformedReport({ ...good, vital: { rrBpm: -3, quality: 0.5 } }), true, 'negative breathing rate');
  // A monitor with no sensors, clamped thresholds and a reset stays well-behaved.
  const monitor = createSensorHealthMonitor([], { windowS: 0, holdS: -5, maxInvalidRatio: 3 });
  assert.deepEqual(monitor.step([good], 0.1), []);
  assert.deepEqual(monitor.views(0.1), []);
  monitor.reset();
});

test('F5-09 a sensor that stops reporting raises sensor-offline after the threshold and clears on recovery', () => {
  const fusion = createFusion(scene, plan, { mode: 'care', sensorHealth: { offlineAfterS: 10, clearAfterS: 2 } });
  const events: AnomalyEvent[] = [];
  const feed = (t: number, detections: Detection[]): void => {
    events.push(...fusion.step(detections, t).anomalies);
  };
  // Three seconds of steady radar reports (10 Hz), then silence.
  for (let k = 1; k <= 30; k++) feed(k / 10, [point('radar-living', [1.8, 5.8], { t: k / 10 })]);
  for (let k = 31; k <= 130; k++) feed(k / 10, []);
  const raised = health(events).filter((e) => e.phase === 'raised');
  assert.equal(raised.length, 1, 'only the sensor that had reported can go offline');
  const alert = raised[0];
  assert.equal(alert?.type, 'sensor-offline');
  assert.equal(alert?.id, 'sensor-offline:radar-living');
  assert.equal(alert?.severity, 'warning');
  assert.equal(alert?.t, 13, 'ten seconds after the last report at t = 3');
  assert.deepEqual(alert?.pos, [1.35, 6.45], 'the alert points at the sensor placement');
  assert.equal(alert?.trackId, undefined);
  assert.deepEqual(alert?.modalities, []);
  assert.ok(alert?.message.includes('毫米波 FMCW 雷达') && alert.message.includes('失联'));
  assert.ok(alert?.evidence.some((line) => line.includes('10 秒')), 'evidence names the silence threshold');
  // Sensors that never reported are not called offline.
  assert.ok(events.every((e) => !e.id.startsWith('sensor-') || e.id === 'sensor-offline:radar-living'));
  const before = fusion.sensorHealth();
  const radarView = before.find((v) => v.id === 'radar-living');
  assert.equal(radarView?.state, 'offline');
  assert.equal(radarView?.lastReportAgoS, 10);
  assert.ok((radarView?.frameRateHz ?? 0) > 0, 'its earlier frames are still inside the default 60 s window');
  const never = before.find((v) => v.id === 'pir-hallway');
  assert.equal(never?.state, 'ok');
  assert.equal(never?.lastReportAgoS, undefined);
  assert.equal(never?.frameRateHz, 0);

  // The sensor reports again: the alert clears once the condition has been gone for clearAfterS.
  for (let k = 131; k <= 170; k++) feed(k / 10, [point('radar-living', [1.8, 5.8], { t: k / 10 })]);
  const cleared = health(events).filter((e) => e.phase === 'cleared');
  assert.equal(cleared.length, 1);
  assert.equal(cleared[0]?.id, 'sensor-offline:radar-living');
  assert.equal(cleared[0]?.severity, 'info');
  assert.ok((cleared[0]?.t ?? 0) >= 15.1 && (cleared[0]?.t ?? 0) <= 15.3, `cleared at ${cleared[0]?.t}`);
  assert.ok(cleared[0]?.message.includes('已恢复上报'));
  assert.ok(cleared[0]?.evidence[0]?.includes('持续'));
  assert.equal(fusion.sensorHealth().find((v) => v.id === 'radar-living')?.state, 'ok');
});

test('F5-09 a sensor flooding frames raises sensor-abnormal and clears when its rate falls back', () => {
  const thresholds: Partial<SensorHealthThresholds> = { windowS: 4, maxFrameRateFactor: 2, holdS: 1, clearAfterS: 1 };
  const fusion = createFusion(scene, plan, { mode: 'care', sensorHealth: thresholds });
  const events: AnomalyEvent[] = [];
  // pir-hallway has a nominal 5 Hz; the test step runs every 0.05 s so a report per step is 20 frames/s.
  const blob = (t: number): Detection => ({ ...point('pir-hallway', [2.2, 5.2], { t }), techId: 'pir', kind: 'blob', confidence: 0.8 });
  for (let k = 1; k <= 60; k++) events.push(...fusion.step([blob(k / 20)], k / 20).anomalies);
  const raised = health(events).filter((e) => e.phase === 'raised');
  assert.equal(raised.length, 1);
  const alert = raised[0];
  assert.equal(alert?.type, 'sensor-abnormal');
  assert.equal(alert?.id, 'sensor-abnormal:pir-hallway');
  assert.equal(alert?.severity, 'warning');
  assert.ok((alert?.t ?? 0) >= 1.5 && (alert?.t ?? 0) <= 1.7, `raised at ${alert?.t} after holdS`);
  assert.ok(alert?.message.includes('被动红外') && alert.message.includes('上报过于频繁'));
  assert.ok(alert?.evidence.some((line) => line.includes('标称 5 Hz 的 2 倍')));
  const view = fusion.sensorHealth().find((v) => v.id === 'pir-hallway');
  assert.equal(view?.state, 'abnormal');
  assert.ok((view?.frameRateHz ?? 0) > 15);

  // Stop reporting: the window drains, the condition clears and the alert closes.
  for (let k = 61; k <= 180; k++) events.push(...fusion.step([], k / 20).anomalies);
  const cleared = health(events).filter((e) => e.phase === 'cleared');
  assert.equal(cleared.length, 1);
  assert.equal(cleared[0]?.type, 'sensor-abnormal');
  assert.ok((cleared[0]?.t ?? 0) > 4 && (cleared[0]?.t ?? 0) < 10, `cleared at ${cleared[0]?.t}`);
  assert.ok(cleared[0]?.message.includes('恢复正常'));
  assert.equal(fusion.sensorHealth().find((v) => v.id === 'pir-hallway')?.state, 'ok');
  assert.equal(events.filter((e) => e.type === 'sensor-offline').length, 0, 'silence shorter than offlineAfterS is not offline');
});

test('F5-09 mostly malformed reports raise sensor-abnormal; a healthy stream keeps quiet', () => {
  const thresholds: Partial<SensorHealthThresholds> = {
    windowS: 4, maxFrameRateFactor: 100, holdS: 1, clearAfterS: 1, minSamples: 5,
  };
  const fusion = createFusion(scene, plan, { mode: 'care', sensorHealth: thresholds });
  const events: AnomalyEvent[] = [];
  // door-entry is a portal: reports are door events (no tracks), at 10 frames/s here while its nominal rate is
  // 2 Hz, but the frame-rate rule is widened so only the malformed share is judged.
  const event = (t: number, confidence: number): Detection => ({
    ...point('door-entry', [1.2, 6.6], { t }), techId: 'door-contact', kind: 'event', confidence,
  });
  for (let k = 1; k <= 12; k++) {
    const t = k / 10;
    events.push(...fusion.step([event(t, 1), event(t, 1.5), event(t, 1.5), event(t, 1.5)], t).anomalies);
  }
  const raised = health(events).filter((e) => e.phase === 'raised');
  assert.equal(raised.length, 1);
  const alert = raised[0];
  assert.equal(alert?.type, 'sensor-abnormal');
  assert.equal(alert?.id, 'sensor-abnormal:door-entry');
  assert.equal(alert?.severity, 'warning');
  assert.ok((alert?.t ?? 0) >= 1.1 && (alert?.t ?? 0) <= 1.4, `raised at ${alert?.t}`);
  assert.ok(alert?.message.includes('门窗磁') && alert.message.includes('异常数据过多'));
  assert.ok(alert?.evidence.some((line) => line.includes('异常数据占比') && line.includes('超过阈值 50%')), 'three of four reports are malformed');
  assert.equal(fusion.sensorHealth().find((v) => v.id === 'door-entry')?.invalidRatio, 0.75);

  // Only valid reports from now on: the malformed share falls and the alert clears.
  for (let k = 13; k <= 90; k++) {
    const t = k / 10;
    events.push(...fusion.step([event(t, 1)], t).anomalies);
  }
  const cleared = health(events).filter((e) => e.phase === 'cleared');
  assert.equal(cleared.length, 1);
  assert.equal(cleared[0]?.id, 'sensor-abnormal:door-entry');
  assert.ok(cleared[0]?.message.includes('恢复正常'));
  assert.equal(health(events).filter((e) => e.phase === 'raised').length, 1, 'no second alert once healthy');
  assert.equal(fusion.sensorHealth().find((v) => v.id === 'door-entry')?.state, 'ok');

  // A healthy radar stream at 10 Hz for 20 s raises nothing at all.
  const quiet = createFusion(scene, plan, { mode: 'care' });
  const quietEvents: AnomalyEvent[] = [];
  for (let k = 1; k <= 200; k++) {
    quietEvents.push(...quiet.step([point('radar-living', [1.8, 5.8], { t: k / 10 })], k / 10).anomalies);
  }
  assert.deepEqual(health(quietEvents), []);
});

test('F5-09 never-seen sensors stay quiet, reset and privacy pause forget health, and false turns it off', () => {
  // Default thresholds: a radar that stops at t = 20 goes offline at t = 620; the other placements never reported.
  const fusion = createFusion(scene, plan, { mode: 'care' });
  const events: AnomalyEvent[] = [];
  for (let k = 1; k <= 200; k++) events.push(...fusion.step([point('radar-living', [1.8, 5.8], { t: k / 10 })], k / 10).anomalies);
  for (let t = 22; t <= 624; t += 2) events.push(...fusion.step([], t).anomalies);
  const raised = health(events).filter((e) => e.phase === 'raised');
  assert.deepEqual(raised.map((e) => e.id), ['sensor-offline:radar-living']);
  assert.equal(raised[0]?.t, 620);
  assert.equal(fusion.sensorHealth().find((v) => v.id === 'mat-bathroom')?.state, 'ok');

  // Reset forgets what was seen before: an empty home from then on raises nothing.
  fusion.reset();
  assert.ok(fusion.sensorHealth().every((v) => v.state === 'ok' && v.lastReportAgoS === undefined));
  const afterReset: AnomalyEvent[] = [];
  for (let t = 625; t <= 2000; t += 5) afterReset.push(...fusion.step([], t).anomalies);
  assert.deepEqual(health(afterReset), []);

  // Privacy pause silences and forgets sensor health too, and nothing is raised while paused.
  const privateFusion = createFusion(scene, plan, { mode: 'care', sensorHealth: { offlineAfterS: 5 } });
  const privateEvents: AnomalyEvent[] = [];
  for (let k = 1; k <= 10; k++) privateEvents.push(...privateFusion.step([point('radar-living', [1.8, 5.8], { t: k / 10 })], k / 10).anomalies);
  privateFusion.setMode('privacy');
  for (let k = 11; k <= 300; k++) privateEvents.push(...privateFusion.step([], k / 10).anomalies);
  assert.deepEqual(health(privateEvents), []);
  assert.ok(privateFusion.sensorHealth().every((v) => v.state === 'ok' && v.lastReportAgoS === undefined));
  privateFusion.setMode('care');
  for (let k = 301; k <= 400; k++) privateEvents.push(...privateFusion.step([], k / 10).anomalies);
  assert.deepEqual(health(privateEvents), [], 'the sensor was not seen after leaving privacy, so it cannot be offline');

  // door-entry at 10 frames/s exceeds its nominal 2 Hz by more than the default factor 3 for longer than holdS.
  const flood = (): Detection => ({
    ...point('door-entry', [1.2, 6.6]), techId: 'door-contact', kind: 'event', confidence: 1,
  });
  const on = createFusion(scene, plan, { mode: 'care' });
  const onEvents: AnomalyEvent[] = [];
  for (let k = 1; k <= 70; k++) onEvents.push(...on.step([flood()], k / 10).anomalies);
  const alerts = health(onEvents).filter((e) => e.phase === 'raised');
  assert.deepEqual(alerts.map((e) => e.id), ['sensor-abnormal:door-entry']);
  assert.ok(alerts[0]?.evidence.some((line) => line.includes('标称 2 Hz 的 3 倍')));
  const off = createFusion(scene, plan, { mode: 'care', sensorHealth: false });
  const offEvents: AnomalyEvent[] = [];
  for (let k = 1; k <= 70; k++) offEvents.push(...off.step([flood()], k / 10).anomalies);
  assert.deepEqual(health(offEvents), []);
  assert.deepEqual(off.sensorHealth(), []);
});
