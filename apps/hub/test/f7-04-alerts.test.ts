// F7-04 确认 / 处置闭环：每条告警有终态与处置人；F7-05 去重：同一人被跟成两条轨迹时只推一条。
import assert from 'node:assert/strict';
import test from 'node:test';
import type { AnomalyEvent } from '@hearth/fusion';
import { createAlertLog } from '../src/alerts.ts';

const event = (phase: AnomalyEvent['phase'], extra: Partial<AnomalyEvent> = {}): AnomalyEvent => ({
  id: 'fall:1', type: 'fall', severity: phase === 'raised' ? 'severe' : phase === 'escalated' ? 'critical' : 'info', phase, t: 10,
  trackId: 1, pos: [2, 4], roomId: 'living', residentId: 'r1', message: '李奶奶疑似跌倒', evidence: ['规则：…'], modalities: ['射频'],
  ...extra,
});

test('F7-04 an alert runs from open to acknowledged to closed, keeping who dealt with it and when', () => {
  const log = createAlertLog();
  const [raised] = log.apply([event('raised')]);
  assert.equal(raised?.status, 'open');
  assert.equal(raised?.severity, 'severe');
  assert.equal(log.get('fall:1'), raised);

  const acknowledged = log.acknowledge('fall:1', 12, 'daughter', '已打电话');
  assert.ok(acknowledged);
  assert.equal(acknowledged.status, 'acknowledged');
  assert.equal(acknowledged.acknowledgedBy, 'daughter');
  assert.equal(acknowledged.acknowledgedAt, 12);
  assert.equal(acknowledged.note, '已打电话');

  const [escalated] = log.apply([event('escalated', { t: 70 })]);
  assert.equal(escalated?.severity, 'critical');
  assert.equal(escalated?.status, 'acknowledged', 'escalating does not undo an acknowledgement');
  assert.equal(escalated?.escalatedAt, 70);

  const [cleared] = log.apply([event('cleared', { t: 95 })]);
  assert.equal(cleared?.status, 'closed');
  assert.equal(cleared?.clearedAt, 95);
  assert.equal(cleared?.severity, 'critical', 'the record keeps how bad it was');
  assert.equal(log.acknowledge('fall:1', 96, 'late'), undefined, 'nothing to acknowledge once closed');
});

test('F7-04 stopping the watch closes what is still open, saying so', () => {
  const log = createAlertLog();
  log.apply([event('raised'), event('raised', { id: 'apnea:1', type: 'apnea', severity: 'critical', message: '呼吸暂停' })]);
  const closed = log.endOpen(40, '演练结束');
  assert.equal(closed.length, 2);
  assert.ok(closed.every((r) => r.status === 'closed' && r.clearedAt === 40 && r.message.endsWith('（演练结束）')));
  assert.equal(log.list().filter((r) => r.status !== 'closed').length, 0);
});

test('F7-05 an alert that comes back within the cooldown is the same alert coming back', () => {
  const log = createAlertLog({ cooldownS: 30 });
  log.apply([event('raised', { t: 10 })]);
  log.acknowledge('fall:1', 11, 'daughter');
  log.apply([event('cleared', { t: 20 })]);
  const [again] = log.apply([event('raised', { t: 25 })]);
  assert.equal(again?.status, 'open');
  assert.equal(again?.recurrences, 1);
  assert.equal(again?.acknowledgedBy, undefined, 'it has to be acknowledged anew');
  assert.equal(log.list().filter((r) => r.id === 'fall:1').length, 1);
});

test('F7-05 after the cooldown it is a new alert, and the old one stays in the history', () => {
  const log = createAlertLog({ cooldownS: 30 });
  log.apply([event('raised', { t: 10 })]);
  log.apply([event('cleared', { t: 20 })]);
  const [later] = log.apply([event('raised', { t: 90 })]);
  assert.equal(later?.recurrences, 0);
  assert.equal(later?.raisedAt, 90);
  assert.equal(log.list().filter((r) => r.id === 'fall:1').length, 2);
});

test('F7-05 two falls raised at once a metre apart are one person seen twice: the second is kept but not raised', () => {
  const log = createAlertLog();
  const changed = log.apply([
    event('raised', { id: 'fall:1', t: 31.1, pos: [2.9, 4.3] }),
    event('raised', { id: 'fall:2', t: 31.4, pos: [3.4, 4.6], trackId: 2 }),
  ]);
  assert.equal(changed[0]?.suppressed, false);
  assert.equal(changed[0]?.status, 'open');
  assert.equal(changed[1]?.suppressed, true);
  assert.equal(changed[1]?.status, 'closed');
  assert.deepEqual(log.apply([event('escalated', { id: 'fall:2', t: 60, trackId: 2 })]), [], 'and its escalation is not an alert');
  assert.deepEqual(log.apply([event('cleared', { id: 'fall:2', t: 70, trackId: 2 })]), []);
});

test('F7-05 two falls far apart in the home, or in time, are two alerts', () => {
  const far = createAlertLog();
  const apart = far.apply([event('raised', { id: 'fall:1', t: 31, pos: [1.5, 5.5] }), event('raised', { id: 'fall:2', t: 31.2, pos: [5.5, 2] })]);
  assert.deepEqual(apart.map((r) => r.suppressed), [false, false]);
  const apartInTime = createAlertLog();
  const later = apartInTime.apply([event('raised', { id: 'fall:1', t: 31, pos: [2, 4] }), event('raised', { id: 'fall:2', t: 60, pos: [2.1, 4.1] })]);
  assert.deepEqual(later.map((r) => r.suppressed), [false, false]);
});

test('F7-04 the gravest open alerts are listed first, closed ones last', () => {
  const log = createAlertLog();
  log.apply([
    event('raised', { id: 'immobility:1', type: 'immobility', severity: 'info', t: 5 }),
    event('raised', { id: 'apnea:1', type: 'apnea', severity: 'critical', t: 9 }),
    event('raised', { id: 'fall:2', type: 'fall', severity: 'severe', t: 7, trackId: 2, pos: [5, 1] }),
    event('raised', { id: 'stranger:3', type: 'stranger', severity: 'warning', t: 8, trackId: 3, pos: [5, 6] }),
  ]);
  log.apply([event('cleared', { id: 'immobility:1', type: 'immobility', t: 12 })]);
  assert.deepEqual(log.list().map((r) => r.id), ['apnea:1', 'fall:2', 'stranger:3', 'immobility:1']);
});

test('F7-04 a suppressed twin is released once it clears instead of staying muted forever (WU-275)', () => {
  const log = createAlertLog();
  log.apply([event('raised', { id: 'fall:1', t: 10 })]);
  const [twin] = log.apply([event('raised', { id: 'fall:2', t: 12 })]);
  assert.equal(twin?.suppressed, true, 'a second track for the same person is a suppressed twin');
  assert.deepEqual(log.apply([event('escalated', { id: 'fall:2', t: 15 })]), [], 'an escalation of the muted twin is not an alert (F7-05)');
  log.apply([event('cleared', { id: 'fall:2', t: 20 })]);
  const [again] = log.apply([event('raised', { id: 'fall:2', t: 100_000 })]);
  assert.deepEqual([again?.status, again?.suppressed], ['open', false], 'after clearing, the same anomaly raises again normally');
});
