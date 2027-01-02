// F7-06 富内容告警（WU-279，审计 R1-C-03 / K26）：处置建议随告警入账——新发、复发、升级都带上当时的建议，解除后不再带。
import assert from 'node:assert/strict';
import test from 'node:test';
import type { AnomalyEvent } from '@hearth/fusion';
import { createAlertLog } from '../src/alerts.ts';

const ADVICE = '先出声询问并到跟前查看，不要立即搬动；打不开电话就联系紧急联系人';
const event = (phase: AnomalyEvent['phase'], extra: Partial<AnomalyEvent> & { advice?: string } = {}): AnomalyEvent => ({
  id: 'fall:1', type: 'fall', severity: phase === 'raised' ? 'severe' : phase === 'escalated' ? 'critical' : 'info', phase, t: 10,
  trackId: 1, pos: [2, 4], roomId: 'living', residentId: 'r1', message: '李奶奶疑似跌倒', evidence: ['规则：…'], modalities: ['射频'],
  advice: ADVICE,
  ...extra,
} as AnomalyEvent);
// RED-CAST: AlertRecord has no `advice` before the fix.
const adviceOf = (record: unknown): unknown => (record as { advice?: unknown }).advice;

test('F7-06 an alert record carries the advice of the event that raised it, through escalation and recurrence', () => {
  const log = createAlertLog();
  const [raised] = log.apply([event('raised')]);
  assert.equal(adviceOf(raised), ADVICE);

  const [escalated] = log.apply([event('escalated', { t: 70, advice: '仍无回应：立即拨打急救电话，并让家属到场' })]);
  assert.equal(adviceOf(escalated), '仍无回应：立即拨打急救电话，并让家属到场', '升级时换成更紧急的建议');

  // Cleared: the person is up again, there is nothing left to advise.
  const [cleared] = log.apply([event('cleared', { t: 95, advice: undefined })]);
  assert.equal(adviceOf(cleared), undefined);

  const [again] = log.apply([event('raised', { t: 100, advice: '再次跌倒：立即到场并拨打急救电话' })]);
  assert.equal(again?.recurrences, 1);
  assert.equal(adviceOf(again), '再次跌倒：立即到场并拨打急救电话');
});
